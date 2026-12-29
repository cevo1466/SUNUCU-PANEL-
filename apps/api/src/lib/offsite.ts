import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Pool } from "pg";
import {
  BackupCryptError,
  decryptBackup,
  encryptBackup,
  newRecoveryKey,
  parseRecoveryKey,
  recoveryKeyId,
} from "./backup-crypt.js";
import { BackupError } from "./backup-snapshot.js";
import { assertScope, BACKUP_ROOT, chainNames, freeBytes, isIncremental, localTarget, withChains, type StoredBackup } from "./backup-storage.js";
import { S3Error, s3Client, type S3Config } from "./s3.js";
import { secretBox } from "./secret-box.js";

/**
 * Şifreli dış yedek deposu.
 *
 * Yerel yedeğin yerine geçmez, onu izler: arşiv önce yerelde tamamlanır, sonra
 * şifrelenip gönderilir. Geri yükleme de aynı yoldan döner; dış kopya önce
 * yerele iner, ardından bilinen geri yükleme akışı çalışır.
 */
const execFileAsync = promisify(execFile);
const box = secretBox("panel-secret.key");
const KEY_FILE = "studio-panel-anahtar-kimligi";
const PROBE_FILE = "studio-panel-deneme";
const ARCHIVE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.(?:tar\.gz|inc\.tgz)$/;

type Db = Pick<Pool, "query">;

export interface OffsiteInput {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key: string;
  /** Boşsa kayıtlı olan kullanılır. */
  secret_key?: string;
  keep: number;
  /** Başka bir panelin yazdığı depoya bağlanırken gerekir. */
  recovery_key?: string;
}

interface OffsiteRow {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key: string;
  secret_key_enc: string;
  recovery_key_enc: string;
  keep: number;
}

export interface OffsiteArchive {
  domain_name: string;
  name: string;
  size_bytes: number;
  created_at: string;
  local: boolean;
}

async function readRow(pg: Db): Promise<OffsiteRow | null> {
  const { rows } = await pg.query("SELECT * FROM backup_offsite WHERE id = 1");
  return (rows[0] as OffsiteRow | undefined) ?? null;
}

function connect(row: OffsiteRow) {
  const config: S3Config = {
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    accessKey: row.access_key,
    secretKey: box.decrypt(row.secret_key_enc),
  };
  const master = parseRecoveryKey(box.decrypt(row.recovery_key_enc));
  if (!master) throw new BackupError("Kayıtlı kurtarma anahtarı okunamadı; dış depoyu yeniden bağlayın.", 500);
  return { client: s3Client(config), master, prefix: row.prefix, keep: row.keep };
}

async function requireOffsite(pg: Db) {
  const row = await readRow(pg);
  if (!row) throw new BackupError("Dış depo bağlı değil.", 409);
  return connect(row);
}

/** Kullanıcıya gösterilebilir hata; beklenmeyenler olduğu gibi geçer. */
function readable(err: unknown): unknown {
  if (err instanceof S3Error) return new BackupError(err.message, 502);
  if (err instanceof BackupCryptError) return new BackupError(err.message, 422);
  return err;
}

const archiveDate = (name: string) =>
  new Date(name.replace(/^(.{10})T(\d{2})-(\d{2})-(\d{2})Z.*$/, "$1T$2:$3:$4Z"));

export async function offsiteStatus(pg: Db) {
  const row = await readRow(pg);
  if (!row) return { connected: false as const };
  const { rows } = await pg.query(
    `SELECT domain_name, offsite_status, offsite_at, offsite_error FROM backup_runs
      WHERE offsite_status IN ('ok','failed') ORDER BY offsite_at DESC LIMIT 1`,
  );
  const last = rows[0] as
    | { domain_name: string; offsite_status: "ok" | "failed"; offsite_at: Date; offsite_error: string | null }
    | undefined;
  return {
    connected: true as const,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    prefix: row.prefix.replace(/\/$/, ""),
    access_key: row.access_key,
    keep: row.keep,
    sending: queued > 0,
    last: last
      ? { domain_name: last.domain_name, ok: last.offsite_status === "ok", at: last.offsite_at, error: last.offsite_error }
      : null,
  };
}

/**
 * Depoyu bağlar. Kaydetmeden önce gerçekten yazar, okur, çözer ve siler.
 *
 * @returns Yeni üretildiyse kurtarma anahtarı; yoksa null.
 */
export async function connectOffsite(pg: Db, input: OffsiteInput): Promise<{ recovery_key: string | null }> {
  const saved = await readRow(pg);
  const secretKey = input.secret_key || (saved && box.decrypt(saved.secret_key_enc));
  if (!secretKey) throw new BackupError("Gizli anahtar gerekli.", 400);
  const prefix = input.prefix.replace(/^\/+|\/+$/g, "");
  const known = input.recovery_key || (saved && box.decrypt(saved.recovery_key_enc));
  const recoveryKey = known || newRecoveryKey();
  if (!parseRecoveryKey(recoveryKey)) throw new BackupError("Kurtarma anahtarı eksik veya hatalı yazılmış.", 400);
  const row: OffsiteRow = {
    endpoint: input.endpoint.replace(/\/+$/, ""),
    region: input.region,
    bucket: input.bucket,
    prefix: prefix ? `${prefix}/` : "",
    access_key: input.access_key,
    secret_key_enc: box.encrypt(secretKey),
    recovery_key_enc: box.encrypt(recoveryKey),
    keep: input.keep,
  };
  const { client, master } = connect(row);
  try {
    const keyId = await client.get(row.prefix + KEY_FILE).then(readAll, (err: unknown) => {
      if (err instanceof S3Error && err.status === 404 && err.code !== "NoSuchBucket") return null;
      throw err;
    });
    if (keyId && keyId.toString().trim() !== recoveryKeyId(master)) {
      throw new BackupError(
        input.recovery_key
          ? "Kurtarma anahtarı bu depodaki yedeklere ait değil."
          : "Bu depoda başka bir anahtarla şifrelenmiş yedekler var. O yedeklerin kurtarma anahtarını yazın ya da başka bir klasör adı seçin.",
        409,
      );
    }
    const probe = crypto.randomBytes(1024);
    await client.upload(row.prefix + PROBE_FILE, encryptBackup(Readable.from([probe]), master, PROBE_FILE));
    const back = await readAll(decryptBackup(await client.get(row.prefix + PROBE_FILE), master, PROBE_FILE));
    if (!back.equals(probe)) throw new BackupError("Depoya yazılan deneme dosyası farklı geri geldi.", 502);
    await client.list(row.prefix);
    await client.remove(row.prefix + PROBE_FILE);
    if (!keyId) await client.put(row.prefix + KEY_FILE, Buffer.from(recoveryKeyId(master)));
  } catch (err) {
    throw readable(err);
  }
  await pg.query(
    `INSERT INTO backup_offsite (id, endpoint, region, bucket, prefix, access_key, secret_key_enc, recovery_key_enc, keep)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET endpoint = $1, region = $2, bucket = $3, prefix = $4, access_key = $5,
       secret_key_enc = $6, recovery_key_enc = $7, keep = $8`,
    [row.endpoint, row.region, row.bucket, row.prefix, row.access_key, row.secret_key_enc, row.recovery_key_enc, row.keep],
  );
  return { recovery_key: known ? null : recoveryKey };
}

/** Bağlantıyı keser; depodaki yedeklere dokunmaz. */
export async function disconnectOffsite(pg: Db): Promise<void> {
  await pg.query("DELETE FROM backup_offsite");
}

export async function offsiteRecoveryKey(pg: Db): Promise<string> {
  const row = await readRow(pg);
  if (!row) throw new BackupError("Dış depo bağlı değil.", 409);
  return box.decrypt(row.recovery_key_enc);
}

async function readAll(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts);
}

function mark(pg: Db, scope: string, name: string, status: "running" | "ok" | "failed", error: string | null = null) {
  return pg.query(
    `UPDATE backup_runs SET offsite_status = $1, offsite_error = $2, offsite_at = NOW()
      WHERE domain_name = $3 AND archive_name = $4`,
    [status, error, scope, name],
  );
}

/**
 * Yerelde olup depoda olmayan sürümleri gönderir, sınırı aşan eski dış
 * kopyaları siler. Yarım kalan bir gönderim bir sonraki turda tamamlanır.
 *
 * @returns Gönderilen arşiv adları; depo bağlı değilse null.
 */
export async function syncOffsite(pg: Db, scope: string): Promise<string[] | null> {
  assertScope(scope);
  const row = await readRow(pg);
  if (!row) return null;
  const { client, master, prefix, keep } = connect(row);
  const folder = `${prefix}${scope}/`;
  let sending: string | null = null;
  try {
    const local = new Map((await localTarget.list(scope)).map((backup) => [backup.name, backup]));
    const remote = new Set(
      (await client.list(folder))
        .map((object) => object.key.slice(folder.length).replace(/\.enc$/, ""))
        .filter((name) => ARCHIVE.test(name)),
    );
    const known = [...new Set([...local.keys(), ...remote])].filter((name) => ARCHIVE.test(name)).sort();
    // Artımlı sürümün dayandığı tam yedek de depoda kalır; önce o gönderilir.
    const kept = [...withChains(known, known.slice(-keep))].sort();
    const sent: string[] = [];
    for (const name of kept) {
      const backup = local.get(name);
      if (!backup) continue;
      if (!remote.has(name)) {
        sending = name;
        await mark(pg, scope, name, "running");
        await client.upload(
          `${folder}${name}.enc`,
          encryptBackup(fsSync.createReadStream(backup.absolutePath), master, `${scope}/${name}`),
          backup.sizeBytes,
        );
        await mark(pg, scope, name, "ok");
        sent.push(name);
      } else {
        await pg.query(
          `UPDATE backup_runs SET offsite_status = 'ok', offsite_error = NULL, offsite_at = COALESCE(offsite_at, NOW())
            WHERE domain_name = $1 AND archive_name = $2 AND offsite_status IS DISTINCT FROM 'ok'`,
          [scope, name],
        );
      }
    }
    sending = null;
    for (const name of remote) if (!kept.includes(name)) await client.remove(`${folder}${name}.enc`);
    return sent;
  } catch (err) {
    const shown = readable(err) as Error;
    // Depoya hiç ulaşılamadıysa hata en yeni yedekte görünür.
    const name = sending ?? (await localTarget.list(scope))[0]?.name;
    if (name) await mark(pg, scope, name, "failed", shown.message);
    throw shown;
  }
}

let queue: Promise<unknown> = Promise.resolve();
let queued = 0;

/** İsteği bekletmeden, sırayla gönderir. Sonuç backup_runs'a yazılır. */
export function queueOffsiteSync(pg: Db, scopes: string[], log: { error: (err: unknown, msg: string) => void }): void {
  queued += 1;
  queue = queue.then(async () => {
    try {
      for (const scope of scopes) {
        await syncOffsite(pg, scope).catch((err: unknown) => log.error(err, `dış yedek gönderilemedi: ${scope}`));
      }
    } finally {
      queued -= 1;
    }
  });
}

export async function listOffsite(pg: Db): Promise<OffsiteArchive[]> {
  const { client, prefix } = await requireOffsite(pg);
  const objects = await client.list(prefix).catch((err: unknown) => {
    throw readable(err);
  });
  const found: OffsiteArchive[] = [];
  const local = new Map<string, Set<string>>();
  for (const object of objects) {
    const [scope, file, extra] = object.key.slice(prefix.length).split("/");
    const name = file?.replace(/\.enc$/, "");
    if (extra !== undefined || !name || name === file || !ARCHIVE.test(name)) continue;
    try {
      assertScope(scope);
    } catch {
      continue; // depoda bize ait olmayan dosyalar da olabilir
    }
    if (!local.has(scope)) local.set(scope, new Set((await localTarget.list(scope)).map((backup) => backup.name)));
    found.push({
      domain_name: scope,
      name,
      size_bytes: object.size,
      created_at: archiveDate(name).toISOString(),
      local: local.get(scope)!.has(name),
    });
  }
  return found.sort((a, b) => a.domain_name.localeCompare(b.domain_name) || b.name.localeCompare(a.name));
}

/** Dış kopyayı indirip çözer ve yerel yedeklerin arasına koyar. Artımlı sürümde zincirin eksik halkaları da iner. */
export async function fetchOffsite(pg: Db, scope: string, name: string): Promise<StoredBackup> {
  assertScope(scope);
  if (!ARCHIVE.test(name)) throw new BackupError("Yedek adı geçersiz.", 400);
  if (isIncremental(name)) {
    const names = [...(await localTarget.list(scope)).map((backup) => backup.name), ...(await listOffsite(pg)).filter((archive) => archive.domain_name === scope).map((archive) => archive.name)];
    const chain = chainNames(names, name);
    if (!chain) throw new BackupError("Bu artımlı yedeğin dayandığı tam yedek dış depoda yok.", 422);
    for (const link of chain.slice(0, -1)) await fetchOne(pg, scope, link);
  }
  return fetchOne(pg, scope, name);
}

async function fetchOne(pg: Db, scope: string, name: string): Promise<StoredBackup> {
  const existing = await localTarget.resolve(scope, name);
  if (existing) return existing;
  const { client, master, prefix } = await requireOffsite(pg);
  const key = `${prefix}${scope}/${name}.enc`;
  const tmpDir = path.join(BACKUP_ROOT, ".fetch");
  const tmp = path.join(tmpDir, `${crypto.randomBytes(8).toString("hex")}.tmp`);
  try {
    const object = (await client.list(key)).find((candidate) => candidate.key === key);
    if (!object) throw new BackupError("Yedek dış depoda bulunamadı.", 404);
    const free = freeBytes();
    if (free !== null && free < object.size * 1.1) throw new BackupError("Sunucuda bu yedek için yeterli boş alan yok.", 507);
    await fs.mkdir(tmpDir, { recursive: true, mode: 0o700 });
    await pipeline(
      decryptBackup(await client.get(key), master, `${scope}/${name}`),
      fsSync.createWriteStream(tmp, { mode: 0o600 }),
    );
    const { stdout } = await execFileAsync("bsdtar", ["-xOf", tmp, "_studio-panel/manifest.json"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const manifest = JSON.parse(stdout) as { kind?: string };
    const created = archiveDate(name);
    await fs.utimes(tmp, created, created);
    const stored = await localTarget.put(scope, tmp, manifest, name);
    await pg.query(
      `INSERT INTO backup_runs (domain_name, kind, archive_name, size_bytes, manifest, status, finished_at, offsite_status, offsite_at)
       SELECT $1::varchar, $2, $3::varchar, $4, $5, 'ok', NOW(), 'ok', NOW()
        WHERE NOT EXISTS (SELECT 1 FROM backup_runs WHERE domain_name = $1 AND archive_name = $3)`,
      [scope, manifest.kind ?? "domain", name, stored.sizeBytes, JSON.stringify(manifest)],
    );
    return stored;
  } catch (err) {
    throw readable(err);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/** En yeni dış kopyayı indirip çözer (diske yazmadan) ve yerel arşivle karşılaştırır. */
export async function verifyOffsite(pg: Db, scope: string): Promise<{ name: string; compared: boolean } | null> {
  assertScope(scope);
  const row = await readRow(pg);
  if (!row) return null;
  const { client, master, prefix } = connect(row);
  const newest = (await listOffsite(pg)).find((archive) => archive.domain_name === scope);
  if (!newest) {
    if (!(await localTarget.list(scope)).length) return null; // henüz hiç yedeklenmemiş
    throw new BackupError("Dış depoda bu yedeğin kopyası yok.", 404);
  }
  const { name } = newest;
  try {
    const digest = async (source: AsyncIterable<Buffer>) => {
      const hash = crypto.createHash("sha256");
      for await (const part of source) hash.update(part);
      return hash.digest("hex");
    };
    const remote = await digest(decryptBackup(await client.get(`${prefix}${scope}/${name}.enc`), master, `${scope}/${name}`));
    const local = await localTarget.resolve(scope, name);
    if (local && (await digest(fsSync.createReadStream(local.absolutePath))) !== remote) {
      throw new BackupError("Dış kopya yerel yedekten farklı.", 422);
    }
    return { name, compared: Boolean(local) };
  } catch (err) {
    const shown = readable(err) as Error;
    await mark(pg, scope, name, "failed", shown.message);
    throw shown;
  }
}
