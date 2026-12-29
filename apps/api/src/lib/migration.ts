import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";
import { env } from "../env.js";
import { readBackupRecords, restoreSettings, type SettingsPart } from "./backup-settings.js";
import { BACKUP_ROOT, freeBytes, removeTree } from "./backup-storage.js";
import { getCloudflareClient } from "./cloudflare.js";
import { sha512Crypt } from "./crypt.js";
import { createDatabase, dropDatabase, quoteIdent, withMysql, type PanelDatabaseRow } from "./databases.js";
import { withPostgresAdmin } from "./db-client.js";
import { importSqlDump } from "./db-import.js";
import { dkimPrivateKeyPath, generateDkimKeyPair } from "./dkim.js";
import { deleteDomain } from "./domain-delete.js";
import { createDomainDirectory, domainRootPath, GENERATED_DIR } from "./domain.js";
import { applyDomainLocalDns, provisionDefaultDns, pushDomainDnsToCloudflare } from "./dnsProvision.js";
import { ensureIsolatedForPhp, probeUntilSettled } from "./isolation.js";
import { setMailRouting } from "./mail-routing.js";
import { checkChoices, defaultChoices, publicPlan, readPlan, writePackage, type Choices, type Conflict, type SourceDatabase, type SourceDomain, type SourcePlan } from "./migration-plan.js";
import { rootArgs, runRoot } from "./root.js";
import { anyIsolated, siteUserCtl } from "./site-user.js";

/**
 * Taşıma Merkezi: yüklenen yedek açılır, okunur, eşlenir ve adım adım kurulur.
 *
 * Kaynağa yazılmaz. Panelde önceden var olan siteye dokunulmaz; iş yalnız kendi açtıklarını değiştirir ve geri alır.
 * Kesime kadar DNS yayınlanmaz, posta bu sunucuya teslim edilmez, zamanlanmış görevler kapalı durur.
 */
export class MigrationError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}
const ROOT = path.join(BACKUP_ROOT, ".tasima");
export const INBOX = path.join(ROOT, "gelen");
export const workOf = (id: number) => path.join(ROOT, `is-${id}`);
const READER = path.join(path.dirname(path.dirname(GENERATED_DIR)), "ops", "scripts", "migrate-read.py");
/** Sunucu dolmasın diye açma işine verilmeyen pay. */
const RESERVE = 1024 ** 3;
const KEEP_DAYS = 14;
export const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,190}\.(tar|tgz|tar\.gz|tar\.bz2|tar\.xz|tar\.zst|tzst|zip|sql|sql\.gz)$/i;

type State = "waiting" | "running" | "ok" | "partial" | "failed" | "skipped";
interface Step {
  key: string;
  domain: string;
  label: string;
  state: State;
  text?: string;
  notes?: string[];
  seconds?: number;
}
interface Created {
  domains: Array<{ id: number; name: string; cut_at?: string }>;
  databases: Array<{ engine: "mysql" | "postgres"; source: string; name: string; user: string }>;
}
export interface MigrationRow {
  id: number;
  kind: string | null;
  files: Array<{ name: string; bytes: number; sha256?: string }>;
  options: { domain?: string };
  status: "analyzing" | "ready" | "queued" | "running" | "paused" | "ok" | "partial" | "failed" | "reverted" | "closed";
  cancel: boolean;
  progress: { text: string; percent?: number } | null;
  plan: ReturnType<typeof publicPlan> | null;
  choices: Choices | null;
  steps: Step[];
  created: Created;
  error: string | null;
  actor: string;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}
const COLUMNS = "id::int, kind, files, options, status, cancel, progress, plan, choices, steps, created, error, actor, created_at, started_at, finished_at";
export async function readMigration(pg: Pool, id: number): Promise<MigrationRow> {
  const { rows } = await pg.query<MigrationRow>(`SELECT ${COLUMNS} FROM migrations_in WHERE id = $1`, [id]);
  if (!rows[0]) throw new MigrationError("Taşıma işi bulunamadı.", 404);
  return rows[0];
}
export const listMigrations = async (pg: Pool) =>
  (await pg.query("SELECT id::int, kind, files, status, progress, error, actor, created_at, finished_at, jsonb_array_length(COALESCE(plan->'domains', '[]')) AS domains, created FROM migrations_in ORDER BY id DESC LIMIT 100")).rows;

// --- Gelen dosyalar --------------------------------------------------------------------------------------

export async function inboxFiles() {
  await fs.mkdir(INBOX, { recursive: true, mode: 0o700 });
  const files = [];
  for (const name of (await fs.readdir(INBOX)).sort()) {
    const info = FILE_NAME.test(name) ? await fs.lstat(path.join(INBOX, name)) : null;
    if (info?.isFile()) files.push({ name, bytes: info.size, modified_at: info.mtime });
  }
  return { folder: INBOX, files, free_bytes: freeBytes() };
}
const inboxPath = (name: string): string => {
  if (!FILE_NAME.test(name)) throw new MigrationError("Dosya adı harf, rakam, nokta ve tireden oluşmalı; .tar.gz, .tgz, .tar.zst, .zip veya .sql ile bitmeli.", 400);
  return path.join(INBOX, name);
};
const writing = new Set<string>();

/** Parça parça yükleme: bağlantı koparsa istemci kaldığı bayttan sürdürür. */
export async function receiveChunk(name: string, offset: number, body: NodeJS.ReadableStream): Promise<{ bytes: number }> {
  const file = inboxPath(name);
  if (writing.has(name)) throw new MigrationError("Bu dosyanın başka bir parçası yazılıyor.");
  writing.add(name);
  try {
    await fs.mkdir(INBOX, { recursive: true, mode: 0o700 });
    const have = await fs.lstat(file).then((info) => (info.isFile() ? info.size : -1), () => 0);
    if (offset === 0 && have > 0) await fs.rm(file);
    else if (have !== offset) throw Object.assign(new MigrationError(`Yükleme ${have}. bayttan sürmeli.`), { have });
    if ((freeBytes() ?? Infinity) < RESERVE) throw new MigrationError("Sunucuda boş yer kalmadı; yükleme durduruldu.", 507);
    await pipeline(body, fsSync.createWriteStream(file, { flags: "a", mode: 0o600 }));
    return { bytes: (await fs.stat(file)).size };
  } finally {
    writing.delete(name);
  }
}
export async function removeInboxFile(pg: Pool, name: string): Promise<void> {
  const file = inboxPath(name);
  const { rows } = await pg.query("SELECT 1 FROM migrations_in WHERE status = 'analyzing' AND files @> $1::jsonb", [JSON.stringify([{ name }])]);
  if (rows.length) throw new MigrationError("Bu dosya şu an okunuyor.");
  await fs.rm(file, { force: true });
}

async function sha256(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(fsSync.createReadStream(file, { highWaterMark: 1 << 20 }), hash);
  return hash.digest("hex");
}

// --- Okuyucu ---------------------------------------------------------------------------------------------

const running = new Map<number, ChildProcess[]>();
function track(id: number, child: ChildProcess): void {
  running.set(id, [...(running.get(id) ?? []), child]);
  child.once("close", () => running.set(id, (running.get(id) ?? []).filter((one) => one !== child)));
}

/** migrate-read.py çalıştırır; ilerleme satırlarını bildirir, son satırı döner. */
function reader(id: number, args: string[], onProgress: (event: Record<string, number>) => void = () => {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn("nice", ["-n", "10", "python3", READER, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    track(id, child);
    let last: Record<string, unknown> = {}, err = "";
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        last = JSON.parse(line);
        if (!last.done) onProgress(last as Record<string, number>);
      } catch {
        /* beklenmeyen satır */
      }
    });
    child.stderr.setEncoding("utf8").on("data", (part: string) => (err = (err + part).slice(-8000)));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0 && last.done) resolve(last);
      else reject(new MigrationError(signal ? "Durduruldu." : (/^HATA: (.+)$/m.exec(err)?.[1] ?? `Yedek okunamadı: ${err.trim().split("\n").pop() ?? code}`), 422));
    });
  });
}

const progress = (pg: Pool, id: number, text: string, percent?: number) => pg.query("UPDATE migrations_in SET progress = $2 WHERE id = $1", [id, JSON.stringify({ text, percent })]).catch(() => {});

async function readArchives(pg: Pool, id: number, files: MigrationRow["files"], options: MigrationRow["options"], expected?: string, work = workOf(id)): Promise<{ plan: SourcePlan; files: MigrationRow["files"] }> {
  await fs.mkdir(work, { recursive: true, mode: 0o700 });
  const checked = [];
  for (const file of files) {
    await progress(pg, id, `${file.name} özeti hesaplanıyor`);
    checked.push({ ...file, sha256: await sha256(inboxPath(file.name)) });
  }
  if (expected && !checked.some((file) => file.sha256 === expected.toLowerCase())) throw new MigrationError("Dosyanın SHA-256 özeti yazdığınızla aynı değil; dosya eksik ya da değişmiş.", 422);
  const total = checked.reduce((sum, file) => sum + file.bytes, 0);
  const free = freeBytes() ?? total * 20;
  if (free - RESERVE < total) throw new MigrationError(`Arşivi açmak için en az ${Math.ceil((total + RESERVE) / 1048576)} MB boş yer gerekiyor, sunucuda ${Math.floor(free / 1048576)} MB var.`, 507);
  await reader(id, ["unpack", work, String(Math.floor(free - RESERVE)), ...checked.map((file) => inboxPath(file.name))], (event) => void progress(pg, id, `Arşiv açılıyor: ${event.files} dosya, ${Math.round(event.bytes / 1048576)} MB`));
  await progress(pg, id, "İçerik okunuyor");
  await reader(id, ["analyze", work, JSON.stringify(options)]);
  return { plan: await readPlan(work), files: checked };
}

export async function startAnalysis(pg: Pool, input: { files: string[]; domain?: string; sha256?: string; actor: string; ownerId: number }): Promise<number> {
  const files = [];
  for (const name of new Set(input.files)) {
    const info = await fs.lstat(inboxPath(name)).catch(() => null);
    if (!info?.isFile()) throw new MigrationError(`${name} yüklenmemiş.`, 404);
    files.push({ name, bytes: info.size });
  }
  const options = input.domain ? { domain: input.domain } : {};
  const { rows } = await pg.query<{ id: number }>("INSERT INTO migrations_in (files, options, actor) VALUES ($1, $2, $3) RETURNING id::int", [JSON.stringify(files), JSON.stringify(options), input.actor]);
  const id = rows[0].id;
  void (async () => {
    try {
      const read = await readArchives(pg, id, files, options, input.sha256);
      const choices = await defaultChoices(pg, read.plan, input.ownerId);
      await pg.query("UPDATE migrations_in SET status = 'ready', kind = $2, files = $3, plan = $4, choices = $5, progress = NULL WHERE id = $1", [id, read.plan.kind, JSON.stringify(read.files), JSON.stringify(publicPlan(read.plan)), JSON.stringify(choices)]);
    } catch (err) {
      await removeTree(workOf(id)).catch(() => {});
      await pg.query("UPDATE migrations_in SET status = 'failed', error = $2, progress = NULL, finished_at = NOW() WHERE id = $1", [id, (err as Error).message]).catch(() => {});
    }
  })();
  return id;
}

// --- Eşleme ve başlatma ------------------------------------------------------------------------------------

export async function review(pg: Pool, row: MigrationRow, choices: Choices): Promise<{ conflicts: Conflict[]; needed_bytes: number; free_bytes: number | null }> {
  const plan = await planOf(row);
  const free = freeBytes();
  return { ...(await checkChoices(pg, plan, choices, new Set(row.created.domains.map((domain) => domain.name)), free)), free_bytes: free };
}
const planOf = (row: MigrationRow) =>
  readPlan(workOf(row.id)).catch(() => {
    throw new MigrationError("Bu işin çalışma dosyaları silinmiş; yedeği yeniden okutun.", 410);
  });

export async function saveChoices(pg: Pool, row: MigrationRow, choices: Choices) {
  if (!["ready", "paused", "partial", "failed"].includes(row.status)) throw new MigrationError("Bu iş sürerken eşleme değiştirilemez.");
  if (row.created.domains.length) throw new MigrationError("Siteler açıldıktan sonra eşleme değişmez. Önce geri alın ya da yeni bir taşıma başlatın.");
  await pg.query("UPDATE migrations_in SET choices = $2 WHERE id = $1", [row.id, JSON.stringify(choices)]);
  return review(pg, row, choices);
}

function buildSteps(plan: SourcePlan, choices: Choices, delta: boolean): Step[] {
  const steps: Step[] = [];
  const add = (domain: string, key: string, label: string) => steps.push({ key: `${delta ? "fark:" : ""}${domain}/${key}`, domain, label, state: "waiting" });
  const order = choices.domains.filter((choice) => choice.take).sort((a, b) => Number(plan.domains.find((one) => one.name === a.name)?.parent != null) - Number(plan.domains.find((one) => one.name === b.name)?.parent != null));
  for (const choice of order) {
    const source = plan.domains.find((domain) => domain.name === choice.name);
    if (!source) continue;
    const name = choice.name, has = (part: (typeof choice.parts)[number]) => choice.parts.includes(part);
    if (!delta) add(name, "open", "Site açılıyor");
    if (has("files") && source.maps.length) add(name, "files", delta ? "Değişen dosyalar" : "Dosyalar");
    for (const database of choices.databases) if (has("databases") && database.take && database.domain === name) add(name, `db:${database.engine}:${database.name}`, `Veritabanı: ${database.name}`);
    if (has("mail") && source.mailboxes.length) add(name, "mail", delta ? "Yeni iletiler" : "E-posta iletileri");
    add(name, "settings", delta ? "Yeni hesaplar" : "Hesaplar, DNS taslağı, PHP ve SSL");
    add(name, "check", "Deneme isteği");
  }
  return steps;
}

export async function enqueue(pg: Pool, row: MigrationRow, log: FastifyBaseLogger): Promise<void> {
  if (!["ready", "paused", "partial", "failed"].includes(row.status)) throw new MigrationError(row.status === "queued" || row.status === "running" ? "Bu iş zaten sürüyor." : "Bu iş başlatılamaz.");
  if (!row.choices || !row.plan) throw new MigrationError("Yedek okunamadığı için başlatılacak bir şey yok.");
  const plan = await planOf(row);
  let steps = row.steps;
  if (!steps.length) {
    const { conflicts } = await review(pg, row, row.choices);
    const block = conflicts.find((conflict) => conflict.level === "block");
    if (block) throw new MigrationError(`${block.domain ? `${block.domain}: ` : ""}${block.text}`);
    steps = buildSteps(plan, row.choices, false);
  } else steps = steps.map((step) => (step.state === "ok" || step.state === "partial" ? step : { ...step, state: "waiting", text: undefined, notes: undefined }));
  const { rowCount } = await pg.query("UPDATE migrations_in SET status = 'queued', cancel = FALSE, error = NULL, finished_at = NULL, steps = $2 WHERE id = $1 AND status = $3", [row.id, JSON.stringify(steps), row.status]);
  if (!rowCount) throw new MigrationError("İşin durumu değişti; sayfayı yenileyin.");
  void pump(pg, log);
}

export async function stop(pg: Pool, row: MigrationRow): Promise<void> {
  if (row.status === "queued") {
    await pg.query("UPDATE migrations_in SET status = 'paused' WHERE id = $1 AND status = 'queued'", [row.id]);
    return;
  }
  if (row.status !== "running") throw new MigrationError("Bu iş şu an çalışmıyor.");
  await pg.query("UPDATE migrations_in SET cancel = TRUE WHERE id = $1", [row.id]);
  for (const child of running.get(row.id) ?? []) child.kill("SIGTERM");
}

/** Yeni alınmış yedekten yalnız değişeni alır; kesilmiş (DNS'i dönmüş) sitenin dosya ve veritabanına dokunmaz. */
export async function startDelta(pg: Pool, row: MigrationRow, names: string[], log: FastifyBaseLogger): Promise<void> {
  if (!["ok", "partial"].includes(row.status) || !row.choices) throw new MigrationError("Son fark, tamamlanmış bir taşımada alınır.");
  const files = [];
  for (const name of new Set(names)) {
    const info = await fs.lstat(inboxPath(name)).catch(() => null);
    if (!info?.isFile()) throw new MigrationError(`${name} yüklenmemiş.`, 404);
    files.push({ name, bytes: info.size });
  }
  const before = await planOf(row);
  const { rowCount } = await pg.query("UPDATE migrations_in SET status = 'analyzing', cancel = FALSE, error = NULL WHERE id = $1 AND status = $2", [row.id, row.status]);
  if (!rowCount) throw new MigrationError("İşin durumu değişti; sayfayı yenileyin.");
  void (async () => {
    // Yeni yedek ayrı klasörde okunur; reddedilirse işin elindeki plan ve dosyalar olduğu gibi kalır.
    const fresh = `${workOf(row.id)}.yeni`;
    try {
      await removeTree(fresh);
      const read = await readArchives(pg, row.id, files, row.options, undefined, fresh);
      if (read.plan.kind !== before.kind || read.plan.account !== before.account) throw new MigrationError("Yeni yedek aynı kaynağa ait değil; son fark için aynı hesabın yeni yedeğini seçin.", 422);
      await removeTree(workOf(row.id));
      await fs.rename(fresh, workOf(row.id));
      const known = new Set(row.choices!.domains.map((domain) => domain.name));
      const added = read.plan.domains.filter((domain) => !known.has(domain.name)).map((domain) => domain.name);
      const cut = new Set(row.created.domains.filter((domain) => domain.cut_at).map((domain) => domain.name));
      const steps = buildSteps(read.plan, row.choices!, true).filter((step) => {
        const target = row.choices!.domains.find((domain) => domain.name === step.domain)!.target;
        return row.created.domains.some((domain) => domain.name === target) && !(cut.has(target) && /\/(files|db:.*)$/.test(step.key));
      });
      const note: Step[] = [
        ...(added.length ? [{ key: "fark:yeni", domain: "", label: "Kaynakta yeni açılan siteler", state: "partial" as const, text: `${added.join(", ")} bu işe dahil değil; ayrı bir taşıma başlatın.` }] : []),
        ...(cut.size ? [{ key: "fark:kesik", domain: "", label: "Kesilmiş siteler", state: "ok" as const, text: `${[...cut].join(", ")} artık bu sunucudan yayınlanıyor; yeni veri ezilmesin diye dosya ve veritabanı farkı alınmadı, yalnız iletiler alınır.` }] : []),
      ];
      await pg.query("UPDATE migrations_in SET status = 'queued', files = $2, plan = $3, steps = $4, progress = NULL WHERE id = $1", [row.id, JSON.stringify([...row.files, ...read.files]), JSON.stringify(publicPlan(read.plan)), JSON.stringify([...note, ...steps])]);
      void pump(pg, log);
    } catch (err) {
      await removeTree(fresh).catch(() => {});
      await pg.query("UPDATE migrations_in SET status = 'partial', error = $2, progress = NULL WHERE id = $1", [row.id, `Son fark alınamadı, taşınan siteler olduğu gibi duruyor: ${(err as Error).message}`]).catch(() => {});
    }
  })();
}

// --- Kuyruk ------------------------------------------------------------------------------------------------

let busy = false;
/** Aynı anda tek taşıma: disk ve veritabanı yükü canlı siteleri yavaşlatmasın. */
async function pump(pg: Pool, log: FastifyBaseLogger): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const { rows } = await pg.query<{ id: number }>("UPDATE migrations_in SET status = 'running', started_at = COALESCE(started_at, NOW()) WHERE id = (SELECT id FROM migrations_in WHERE status = 'queued' ORDER BY id LIMIT 1) RETURNING id::int");
      if (!rows[0]) return;
      await runMigration(pg, rows[0].id, log).catch((err: Error) => {
        log.error({ err }, "taşıma işi durdu");
        return pg.query("UPDATE migrations_in SET status = 'failed', error = $2, progress = NULL, finished_at = NOW() WHERE id = $1", [rows[0].id, err.message]);
      });
    }
  } finally {
    busy = false;
  }
}

/** Panel yeniden başladı: yarım kalan iş "duraklatıldı" görünür, bekleyenler sürer, eski çalışma dosyaları silinir. */
export async function resumeMigrations(pg: Pool, log: FastifyBaseLogger): Promise<void> {
  await pg.query("UPDATE migrations_in SET status = 'paused', progress = NULL, error = 'Panel yeniden başladı. Tamamlanan adımlar geçerlidir; Sürdür düğmesi kalanı yapar.', steps = (SELECT COALESCE(jsonb_agg(CASE WHEN s->>'state' = 'running' THEN s || '{\"state\":\"waiting\"}' ELSE s END ORDER BY n), '[]') FROM jsonb_array_elements(steps) WITH ORDINALITY x(s, n)) WHERE status = 'running'");
  await pg.query("UPDATE migrations_in SET status = 'failed', progress = NULL, error = 'Panel yeniden başladı; yedeği yeniden okutun.', finished_at = NOW() WHERE status = 'analyzing' AND steps = '[]'");
  await pg.query("UPDATE migrations_in SET status = 'partial', progress = NULL, error = 'Panel yeniden başladı; son fark alınmadı, yeniden deneyin.' WHERE status = 'analyzing'");
  const tidy = async () => {
    const { rows } = await pg.query<{ id: number }>("SELECT id::int FROM migrations_in WHERE status IN ('ok', 'partial', 'failed', 'reverted', 'ready', 'paused') AND COALESCE(finished_at, created_at) < NOW() - make_interval(days => $1)", [KEEP_DAYS]);
    for (const { id } of rows) await close(pg, await readMigration(pg, id), false);
  };
  setInterval(() => void tidy().catch((err) => log.error({ err }, "eski taşıma dosyaları silinemedi")), 6 * 60 * 60_000).unref();
  void tidy().catch(() => {}).then(() => pump(pg, log));
}

interface Context {
  pg: Pool;
  log: FastifyBaseLogger;
  row: MigrationRow;
  plan: SourcePlan;
  choices: Choices;
  work: string;
  delta: boolean;
}
type Outcome = { text: string; notes?: string[]; partial?: boolean };

async function runMigration(pg: Pool, id: number, log: FastifyBaseLogger): Promise<void> {
  const row = await readMigration(pg, id), plan = await planOf(row), choices = row.choices!, { steps, created } = row;
  const context: Context = { pg, log, row, plan, choices, work: workOf(id), delta: steps.some((step) => step.key.startsWith("fark:")) };
  const save = async () => (await pg.query<{ cancel: boolean }>("UPDATE migrations_in SET steps = $2, created = $3, progress = $4 WHERE id = $1 RETURNING cancel", [
    id, JSON.stringify(steps), JSON.stringify(created), JSON.stringify({ text: steps.find((step) => step.state === "running")?.label ?? "", percent: Math.round((steps.filter((step) => !["waiting", "running"].includes(step.state)).length / Math.max(1, steps.length)) * 100) }),
  ])).rows[0]?.cancel ?? true;
  let cancelled = false;
  const dead = new Set<string>();
  for (const step of steps) {
    if (step.state !== "waiting") continue;
    if (dead.has(step.domain)) {
      Object.assign(step, { state: "skipped", text: "Site açılamadığı için yapılmadı." });
      continue;
    }
    step.state = "running";
    if (await save()) {
      step.state = "waiting";
      cancelled = true;
      break;
    }
    const began = Date.now();
    try {
      const done = await runStep(context, step);
      Object.assign(step, { state: done.partial ? "partial" : "ok", text: done.text, notes: done.notes?.length ? [...new Set(done.notes)].slice(0, 60) : undefined });
    } catch (err) {
      const { cancel } = await readMigration(pg, id);
      if (cancel) {
        step.state = "waiting";
        cancelled = true;
        break;
      }
      Object.assign(step, { state: "failed", text: (err as Error).message });
      if (step.key.endsWith("/open")) dead.add(step.domain);
    }
    step.seconds = Math.round((Date.now() - began) / 1000);
  }
  if (!cancelled && choices.revert_on_error && !context.delta) {
    for (const name of new Set(steps.filter((step) => step.state === "failed").map((step) => step.domain))) {
      const target = choices.domains.find((choice) => choice.name === name)!.target;
      const text = await undo(context, [target]).then((left) => (left.length ? `Geri alınamadı: ${left.join("; ")}` : "Bu siteden geriye bir şey bırakılmadı."), (err: Error) => `Geri alınamadı: ${err.message}`);
      steps.push({ key: `${name}/undo`, domain: name, label: "Yarım kalan site geri alındı", state: text.startsWith("Bu") ? "ok" : "failed", text });
    }
  }
  const failed = steps.some((step) => step.state === "failed" || step.state === "skipped"), some = steps.some((step) => step.state === "ok" || step.state === "partial");
  const status = cancelled ? "paused" : !failed && steps.every((step) => step.state === "ok") ? "ok" : some ? "partial" : "failed";
  await pg.query("UPDATE migrations_in SET status = $2::text, steps = $3, created = $4, progress = NULL, cancel = FALSE, finished_at = CASE WHEN $2::text = 'paused' THEN NULL ELSE NOW() END WHERE id = $1", [id, status, JSON.stringify(steps), JSON.stringify(created)]);
}

// --- Adımlar -----------------------------------------------------------------------------------------------

async function runStep(context: Context, step: Step): Promise<Outcome> {
  const { plan, choices, row } = context;
  const index = plan.domains.findIndex((domain) => domain.name === step.domain), source = plan.domains[index], choice = choices.domains.find((one) => one.name === step.domain)!;
  const key = step.key.replace(/^fark:/, "").slice(step.domain.length + 1);
  if (!source) return { text: "Yeni yedekte bu site yok; taşınan hâli olduğu gibi duruyor.", partial: true };
  if (key === "open") return openSite(context, source, choice);
  const made = row.created.domains.find((domain) => domain.name === choice.target);
  const site = made && (await context.pg.query<{ id: number; domain_name: string; directory_path: string }>("SELECT id, domain_name, directory_path FROM domains WHERE id = $1 AND domain_name = $2", [made.id, made.name])).rows[0];
  if (!site) throw new MigrationError("Site panelden silinmiş; bu adım yapılmadı.");
  if (key === "files") return moveFiles(context, index, site.domain_name);
  if (key.startsWith("db:")) {
    const [, engine, name] = /^db:(\w+):(.*)$/.exec(key)!;
    return moveDatabase(context, engine as "mysql", name, source, site);
  }
  if (key === "mail") return moveMail(context, index, site.domain_name);
  if (key === "settings") return moveSettings(context, source, choice, site);
  const status = await probeUntilSettled(site.domain_name, 200);
  if (status !== null && status < 400) return { text: `Site bu sunucuda ${status} yanıtı verdi.` };
  return { text: `Site bu sunucuda ${status ?? "yanıtsız"} verdi. Önizlemede bakın, nedenini Teşhis et düğmesi bulur.`, partial: true };
}

async function openSite({ pg, row, choices }: Context, source: SourceDomain, choice: Choices["domains"][number]): Promise<Outcome> {
  const target = choice.target, owner = choice.owner_id ?? choices.owner_id;
  if (row.created.domains.some((domain) => domain.name === target)) return { text: "Site zaten açılmıştı." };
  const directory = await createDomainDirectory(target);
  const parent = source.parent && target === source.name ? (await pg.query<{ id: number }>("SELECT id FROM domains WHERE domain_name = $1 AND user_id = $2 AND parent_id IS NULL", [source.parent, owner])).rows[0]?.id : null;
  const { rows } = await pg.query<{ id: number }>(
    "INSERT INTO domains (user_id, domain_name, directory_path, dns_provider, parent_id, mail_routing) VALUES ($1, $2, $3, 'none', $4, 'external') ON CONFLICT DO NOTHING RETURNING id",
    [owner, target, directory, parent ?? null],
  );
  if (!rows[0]) throw new MigrationError(`${target} bu arada panelde açılmış; var olan siteye dokunulmadı.`);
  row.created.domains.push({ id: rows[0].id, name: target });
  if (anyIsolated()) await siteUserCtl("gate", target);
  // PHP sitesi kendi kullanıcısını dosyalardan önce alır; dosyalar doğrudan o kullanıcıyla yazılır.
  if (choice.php) await ensureIsolatedForPhp(pg, rows[0].id, target);
  return { text: `${target} açıldı.` };
}

async function moveFiles({ pg, row, work, plan }: Context, index: number, domain: string): Promise<Outcome> {
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  const source = spawn("nice", ["-n", "10", "python3", READER, "files", work, String(index)], { stdio: ["ignore", "pipe", "pipe"] });
  const sink = spawn("sudo", rootArgs("site-files.py", "import", domain), { stdio: ["pipe", "pipe", "pipe"] });
  track(row.id, source);
  let refused = "", out = "";
  source.stderr.setEncoding("utf8").on("data", (part: string) => (refused = (refused + part).slice(-65_536)));
  sink.stdout.setEncoding("utf8").on("data", (part: string) => (out += part));
  const ended = (child: ChildProcess) =>
    new Promise<void>((resolve, reject) => {
      let err = "";
      child.stderr!.setEncoding("utf8").on("data", (part: string) => (err = (err + part).slice(-4096)));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new MigrationError(/^HATA: (.+)$/m.exec(err)?.[1] ?? "Dosyalar yazılamadı."))));
    });
  sink.stdin.write(`${JSON.stringify({ dest: "", conflict: "replace", stamp, fast: true })}\n`);
  await Promise.all([ended(source), ended(sink), pipeline(source.stdout, sink.stdin)]);
  const result = JSON.parse(out) as { written: number; skipped: number; kept_old: number; kept_in: string | null; failed: string[] };

  // Yazılanın kaynakla aynı olduğu özetlerle doğrulanır.
  await progress(pg, row.id, `${domain} dosyaları doğrulanıyor`);
  const wanted = new Map<string, string>();
  for await (const line of createInterface({ input: fsSync.createReadStream(path.join(work, `ozet-${index}.jsonl`)) })) {
    const entry = JSON.parse(line) as { p: string; h: string };
    wanted.set(entry.p, entry.h);
  }
  const tops = [...new Set([...wanted.keys()].map((name) => name.split("/")[0]))].filter((name) => name !== "mail");
  let same = 0;
  const different: string[] = [];
  if (tops.length) {
    for (const line of (await runRoot(["site-files.py", "index", domain], { paths: tops }, 3_600_000)).split("\n")) {
      if (!line) continue;
      const entry = JSON.parse(line) as { p: string; t: string; h?: string };
      const hash = wanted.get(entry.p);
      if (entry.t !== "f" || hash === undefined) continue;
      if (entry.h === hash) same += 1;
      else different.push(entry.p);
      wanted.delete(entry.p);
    }
  }
  const missing = [...wanted.keys()].slice(0, 20);
  const links = refused.split("\n").filter((line) => line.startsWith("BAĞ "));
  const size = plan.domains[index].files.bytes;
  return {
    text: `${same} dosya taşındı ve özetleri kaynakla aynı (${Math.round(size / 1048576)} MB${result.skipped ? `; ${result.skipped} dosya değişmemişti` : ""}).`,
    notes: [
      ...result.failed.slice(0, 20).map((text) => `Yazılamadı: ${text}`),
      ...different.slice(0, 20).map((name) => `İçeriği farklı: ${name}`),
      ...missing.map((name) => `Eksik: ${name}`),
      ...(links.length ? [`${links.length} bağ site klasörünün dışını gösterdiği için alınmadı: ${links.slice(0, 5).map((line) => line.slice(4)).join(", ")}`] : []),
      ...(result.kept_in ? [`Bu sunucuda değişmiş ${result.kept_old} dosyanın önceki hâli ${result.kept_in}/ klasöründe.`] : []),
    ],
    partial: result.failed.length > 0 || different.length > 0 || missing.length > 0,
  };
}

async function moveDatabase({ pg, row, work, plan, choices, delta }: Context, engine: "mysql" | "postgres", name: string, source: SourceDomain, site: { id: number; domain_name: string; directory_path: string }): Promise<Outcome> {
  const index = plan.databases.findIndex((database) => database.engine === engine && database.name === name), database: SourceDatabase | undefined = plan.databases[index];
  const choice = choices.databases.find((one) => one.engine === engine && one.name === name)!;
  if (!database?.file) throw new MigrationError("Bu veritabanının dökümü yedekte yok.");
  const notes: string[] = [], sql = path.join(work, "dokum.sql");
  const { dropped, collations } = (await reader(row.id, ["sql", work, String(index), sql])) as { dropped: number; collations: number };
  if (dropped) notes.push("Dökümdeki veritabanı seçme satırları atlandı.");
  if (collations) notes.push("MySQL 8'e özgü utf8mb4_0900 sıralaması utf8mb4_unicode_ci yapıldı.");
  const find = async () => (await pg.query<PanelDatabaseRow>("SELECT * FROM panel_databases WHERE domain_id = $1 AND engine = $2 AND db_name = $3", [site.id, engine, choice.as])).rows[0];
  // Yalnız PostgreSQL'in md5 özeti kullanıcı adını içerir; ötekiler başka adla da aynı parolayı doğrular.
  const keep = database.hash !== null && (choice.user === database.user || !database.hash.startsWith("md5"));
  let record = await find(), password: string | undefined;
  const mine = row.created.databases.some((one) => one.engine === engine && one.name === choice.as);
  if (record && !mine) throw new MigrationError(`${choice.as} bu işten önce açılmış; dokunulmadı.`);
  try {
    if (!record) {
      const made = await createDatabase(pg, { domainId: site.id, engine, dbName: choice.as, dbUser: choice.user, passwordHash: keep ? database.hash! : undefined });
      if (!keep) password = made.password;
      row.created.databases.push({ engine, source: name, name: choice.as, user: choice.user });
      record = (await find())!;
    } else await emptyDatabase(engine, choice.as, choice.user);
    const result = await importSqlDump(record, sql);
    notes.push(...result.warnings);
  } catch (err) {
    // İlk denemede yarım kalan veritabanı bırakılmaz; yeniden denemede baştan açılır.
    if (record && !delta) {
      await dropDatabase(pg, record).catch(() => {});
      row.created.databases = row.created.databases.filter((one) => !(one.engine === engine && one.name === choice.as));
    }
    throw err;
  } finally {
    await fs.rm(sql, { force: true });
  }
  // Ayar dosyası da her aktarımda kaynaktan geldiği için ad farkı her seferinde düzeltilir.
  if (choice.as !== name || choice.user !== database.user || password) {
    if (delta && !password && !keep) password = await freshPassword(pg, record);
    const root = path.relative(domainRootPath(site.domain_name), (await pg.query<{ directory_path: string }>("SELECT directory_path FROM domains WHERE id = $1", [site.id])).rows[0].directory_path);
    const roots = [...new Set([source.document_root || root, root])];
    const changed: string[] = [];
    for (const folder of roots) changed.push(...(JSON.parse(await runRoot(["site-files.py", "database", site.domain_name], { root: folder, from: { name, user: database.user }, to: { name: choice.as, user: choice.user, password } })) as { changed: string[] }).changed);
    notes.push(changed.length ? `${[...new Set(changed)].join(", ")} yeni veritabanı bilgisine göre düzeltildi.` : `Site ayar dosyasına şunları yazın: veritabanı ${choice.as}, kullanıcı ${choice.user}. Parolayı Veritabanları ekranından belirleyin.`);
    if (!changed.length) return { text: `${choice.as} yüklendi (${Math.round(database.bytes / 1024)} KB döküm).`, notes, partial: true };
  }
  return { text: `${choice.as} yüklendi (${Math.round(database.bytes / 1024)} KB döküm).`, notes };
}

async function freshPassword(pg: Pool, record: PanelDatabaseRow): Promise<string> {
  const { resetDatabasePassword } = await import("./databases.js");
  return (await resetDatabasePassword(pg, record)).password;
}

/** Yalnız bu işin açtığı ve henüz yayına geçmemiş veritabanında çağrılır. */
async function emptyDatabase(engine: "mysql" | "postgres", name: string, user: string): Promise<void> {
  const ident = (value: string) => quoteIdent(value, engine);
  if (engine === "mysql") {
    await withMysql(async (connection) => {
      await connection.query(`DROP DATABASE IF EXISTS ${ident(name)}`);
      await connection.query(`CREATE DATABASE ${ident(name)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    });
  } else {
    await withPostgresAdmin(name, async (client) => {
      const { rows } = await client.query<{ nspname: string }>("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'");
      for (const { nspname } of rows) await client.query(`DROP SCHEMA "${nspname.replaceAll('"', '""')}" CASCADE`);
      await client.query(`CREATE SCHEMA public AUTHORIZATION ${ident(user)}`);
    });
  }
}

async function moveMail({ row, work, plan }: Context, index: number, domain: string): Promise<Outcome> {
  const done = (await reader(row.id, ["mail", work, String(index), domainRootPath(domain)])) as { messages: number; already: number; bytes: number };
  const without = plan.domains[index].mailboxes.filter((box) => !box.path).map((box) => box.local);
  return {
    text: `${done.messages} ileti taşındı (${Math.round(done.bytes / 1048576)} MB)${done.already ? `; ${done.already} ileti zaten buradaydı` : ""}.`,
    notes: without.length ? [`Şu kutuların iletileri yedekte yok, E-posta ekranındaki IMAP taşıma ile alın: ${without.join(", ")}`] : [],
    partial: without.length > 0,
  };
}

/** Bu sunucunun imza anahtarı; varsa korunur. */
async function dkimRecord(domain: string): Promise<string> {
  try {
    const key = crypto.createPublicKey(await fs.readFile(dkimPrivateKeyPath(domain), "utf8"));
    return `v=DKIM1; k=rsa; p=${key.export({ type: "spki", format: "der" }).toString("base64")}`;
  } catch {
    return (await generateDkimKeyPair(domain)).dnsTxtValue;
  }
}

async function moveSettings({ pg, work, delta, row }: Context, source: SourceDomain, choice: Choices["domains"][number], site: { id: number; domain_name: string; directory_path: string }): Promise<Outcome> {
  const names = async (sql: string, values: unknown[]) => new Set((await pg.query<{ name: string }>(sql, values)).rows.map((one) => one.name));
  const [mail, ftp, moved] = await Promise.all([
    names("SELECT local_part AS name FROM mail_accounts WHERE domain_id = $1", [site.id]),
    names("SELECT username AS name FROM ftp_accounts WHERE domain_id <> $1", [site.id]),
    names("SELECT username AS name FROM ftp_accounts WHERE domain_id = $1", [site.id]),
  ]);
  const meta = path.join(work, "paket");
  const same = choice.target === source.name;
  // Son farkta yalnız yeni posta hesabı açılır; taslak, FTP ve görev notları yinelenmez.
  const notes = await writePackage(meta, work, source, delta ? { ...choice, parts: choice.parts.filter((part) => part === "mail") } : choice, {
    // Son farkta ve yeniden denemede bu panelde sonradan değişmiş parola ve kurallar ezilmez.
    mail, ftp, moved, dkim: source.parent ? "" : await dkimRecord(choice.target), serverIp: env.SERVER_PUBLIC_IP, unknownHash: () => sha512Crypt(crypto.randomBytes(18).toString("base64url")),
  });
  try {
    const records = await readBackupRecords(meta);
    const hasDns = await fs.access(path.join(meta, "dns-records.json")).then(() => true, () => false);
    const first = !delta && !(await pg.query("SELECT 1 FROM dns_records WHERE domain_id = $1 LIMIT 1", [site.id])).rowCount;
    if (first && !hasDns && !source.parent && choice.parts.includes("dns")) notes.push(...(await provisionDefaultDns(pg, site.id, site.domain_name)).warnings, ...(same ? ["Kaynağın DNS kayıtları yedekte yok; panelin önerdiği kayıtlar taslağa yazıldı."] : []));
    const parts: SettingsPart[] = delta ? ["mail"] : ["mail", ...(first && hasDns && !source.parent ? (["dns"] as const) : []), "site", "redis", "ftp", "cron", "ssl"];
    const result = await restoreSettings(pg, site, meta, records, true, new Set(parts));
    // Kaynaktan gelemeyen parola yöneticinin işidir; adım tamam sayılırsa gözden kaçar.
    const waiting = notes.some((note) => /yeni parola/.test(note));
    if (delta) return { text: records.mail_accounts.length ? `${records.mail_accounts.length} yeni posta hesabı açıldı.` : "Yeni hesap yok.", notes, partial: result.failed.length > 0 || waiting };
    if (records.cron_jobs?.length) notes.push(`${records.cron_jobs.length} zamanlanmış görev kapalı duruyor; iki sunucuda birden çalışmasın diye kesimde açılır.`);
    if (records.domain.ssl_status && !source.package) notes.push("Kaynaktaki sertifika geçiş boyunca kullanılır ve kendiliğinden yenilenmez. Kesimden sonra SSL ekranından yeni sertifika alın.");
    if (choice.parts.includes("dns") && !source.parent) notes.push("DNS kayıtları taslak olarak panele yazıldı, hiçbir yerde yayınlanmadı.");
    return {
      text: result.restored.length ? `${result.restored.join(", ")} kuruldu.` : "Kurulacak ayar yoktu.",
      notes: [...notes, ...result.notes, ...result.failed.map((one) => `${one.name}: ${one.error}`)],
      partial: result.failed.length > 0 || waiting,
    };
  } finally {
    await removeTree(meta).catch(() => {});
    void row;
  }
}

// --- Geri alma, kapatma, kesim ---------------------------------------------------------------------------------

/** Yalnız bu işin açtığı siteler; kimliği de adı da tutmalı. */
async function undo({ pg, log, row }: Pick<Context, "pg" | "log" | "row">, targets: string[]): Promise<string[]> {
  const left: string[] = [];
  // Alt alan adı üst adından önce silinir.
  for (const domain of [...row.created.domains].reverse().filter((one) => targets.includes(one.name))) {
    const { rows } = await pg.query<{ id: number; domain_name: string }>("SELECT id, domain_name FROM domains WHERE id = $1 AND domain_name = $2", [domain.id, domain.name]);
    if (rows[0]) {
      const result = await deleteDomain(pg, rows[0], log);
      if (result.code !== 200 && result.code !== 404) {
        left.push(`${domain.name}: ${result.error}`);
        continue;
      }
    }
    row.created.domains = row.created.domains.filter((one) => one !== domain);
  }
  return left;
}

export async function revert(pg: Pool, row: MigrationRow, log: FastifyBaseLogger): Promise<void> {
  if (!["ok", "partial", "failed", "paused"].includes(row.status)) throw new MigrationError("Önce işi durdurun.");
  const cut = row.created.domains.filter((domain) => domain.cut_at);
  if (cut.length) throw new MigrationError(`${cut.map((domain) => domain.name).join(", ")} artık bu sunucudan yayınlanıyor ve yeni veri alıyor. Geri alma bu veriyi silerdi; bu siteleri gerekirse kendi sayfasından silin.`);
  const left = await undo({ pg, log, row }, row.created.domains.map((domain) => domain.name));
  row.created.databases = [];
  await pg.query("UPDATE migrations_in SET status = $2, steps = '[]', created = $3, error = $4, finished_at = NOW() WHERE id = $1", [row.id, left.length ? "partial" : "reverted", JSON.stringify(row.created), left.length ? `Geri alınamayanlar: ${left.join("; ")}` : null]);
  if (left.length) throw new MigrationError(`Geri alınamayanlar: ${left.join("; ")}`, 500);
}

/** Parola özetlerini ve sertifikaları da taşıyan çalışma dosyalarını siler; taşınan siteler kalır. */
export async function close(pg: Pool, row: MigrationRow, archives: boolean): Promise<void> {
  if (["analyzing", "queued", "running"].includes(row.status)) throw new MigrationError("Önce işi durdurun.");
  await removeTree(workOf(row.id));
  await removeTree(`${workOf(row.id)}.yeni`);
  if (archives) for (const file of row.files) await removeInboxFile(pg, file.name).catch(() => {});
  await pg.query("UPDATE migrations_in SET status = 'closed', finished_at = COALESCE(finished_at, NOW()) WHERE id = $1", [row.id]);
}

export interface CutoverResult {
  applied: string[];
  problems: string[];
  /** Alan adı firmasında veya dış DNS'te yapılacaklar. */
  todo: string[];
}

/** Ziyaretçi ve posta trafiğini bu sunucuya çeviren ayrı işlem. Kaynak silinmez, adresleri eski hâline döndürmek yeterlidir. */
export async function cutover(pg: Pool, row: MigrationRow, name: string, provider: "local" | "cloudflare" | "none", log: FastifyBaseLogger): Promise<CutoverResult> {
  const made = row.created.domains.find((domain) => domain.name === name);
  if (!made || !["ok", "partial", "closed"].includes(row.status)) throw new MigrationError("Kesim, bu işin taşıdığı ve tamamlanan sitede yapılır.");
  const { rows } = await pg.query<{ id: number; domain_name: string; parent_id: number | null }>("SELECT id, domain_name, parent_id FROM domains WHERE id = $1 AND domain_name = $2", [made.id, made.name]);
  if (!rows[0]) throw new MigrationError("Site panelden silinmiş.", 404);
  const domain = rows[0], result: CutoverResult = { applied: [], problems: [], todo: [] };
  const { rows: records } = await pg.query<{ record_type: string; name: string; content: string }>("SELECT record_type, name, content FROM dns_records WHERE domain_id = $1", [domain.id]);
  if (domain.parent_id === null) {
    if (provider === "cloudflare") {
      const pushed = await pushDomainDnsToCloudflare(pg, getCloudflareClient(), domain.id, name);
      if (pushed.status !== "ok") throw new MigrationError(pushed.status === "not_configured" ? "Cloudflare bağlı değil; önce DNS ekranından bağlayın ya da başka bir yol seçin." : "Bu alan adı bağlı Cloudflare hesabında yok.");
      await pg.query("UPDATE domains SET dns_provider = 'cloudflare' WHERE id = $1", [domain.id]);
      const failed = pushed.results.filter((one) => !one.ok);
      result.applied.push(`${pushed.results.length - failed.length} DNS kaydı Cloudflare'e yazıldı.`);
      result.problems.push(...failed.map((one) => one.error ?? "Bir kayıt yazılamadı."));
      result.todo.push("Cloudflare'de eski sunucuyu gösteren @ ve www kayıtları kaldıysa DNS ekranından bu sunucuya çevirin.");
    } else if (provider === "local") {
      await pg.query("UPDATE domains SET dns_provider = 'local' WHERE id = $1", [domain.id]);
      const applied = await applyDomainLocalDns(pg, domain.id, name);
      if (!applied.applied) {
        await pg.query("UPDATE domains SET dns_provider = 'none' WHERE id = $1", [domain.id]);
        throw new MigrationError(`DNS sunucusuna uygulanamadı: ${applied.apply_error}`, 500);
      }
      result.applied.push("DNS bölgesi bu sunucuda yayınlandı.");
      result.todo.push(`Alan adı firmasında ad sunucularını bu sunucuya çevirin. Adları DNS ekranındaki NS bölümünde yazar.`);
    } else {
      const wanted = records.filter((record) => (record.record_type === "A" && record.content === env.SERVER_PUBLIC_IP) || record.record_type === "MX" || (record.record_type === "TXT" && /^v=spf1|DKIM1/.test(record.content)));
      result.todo.push("DNS sağlayıcınızda şu kayıtları yazın:", ...wanted.map((record) => `${record.record_type} ${record.name} → ${record.content}`));
    }
  }
  // MX'i başka bir hizmeti (Google, Microsoft) gösteren alanın postası orada kalır.
  const mx = records.filter((record) => record.record_type === "MX"), here = (host: string) => host.replace(/\.$/, "").toLowerCase().endsWith(name);
  const boxes = (await pg.query("SELECT 1 FROM mail_accounts WHERE domain_id = $1 LIMIT 1", [domain.id])).rowCount ?? 0;
  if (boxes && (!mx.length || mx.some((record) => record.content === "@" || here(record.content)))) {
    const routed = await setMailRouting(pg, domain.id, "local");
    if (routed.applied) result.applied.push("Alan adının postası bu sunucudaki kutulara teslim edilir.");
    else result.problems.push(`Posta servisi yenilenemedi: ${routed.error}`);
  } else if (boxes) result.todo.push("MX kaydı başka bir posta hizmetini gösteriyor; posta orada kalır.");
  const { rowCount: jobs } = await pg.query("UPDATE cron_jobs SET enabled = TRUE WHERE domain_id = $1 AND enabled = FALSE AND name LIKE 'Taşınan görev %'", [domain.id]);
  if (jobs) {
    result.applied.push(`${jobs} zamanlanmış görev açıldı.`);
    result.todo.push("Eski sunucudaki zamanlanmış görevleri kapatın; iki yerde birden çalışmasın.");
  }
  result.todo.push("Eski sunucuyu DNS yayılana kadar (en çok 48 saat) açık tutun. Bu sırada oraya düşen iletileri son fark ya da IMAP taşıma ile alın.");
  made.cut_at = new Date().toISOString();
  await pg.query("UPDATE migrations_in SET created = $2 WHERE id = $1", [row.id, JSON.stringify(row.created)]);
  log.info({ domain: name, provider }, "taşıma kesimi yapıldı");
  return result;
}
