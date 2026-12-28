import crypto from "node:crypto";
import os from "node:os";
import { spawn } from "node:child_process";
import type { Pool, PoolClient } from "pg";
import { rootArgs } from "./root.js";
import { accountPlan } from "./plans.js";
import { withAccountLock } from "./databases.js";
import { secretBox } from "./secret-box.js";
import { isIsolated, siteUserCtl } from "./site-user.js";

const box = secretBox("panel-secret.key");
const MB = 1024 * 1024;
export const REDIS_MIN_MB = 16;
export const REDIS_MAX_MB = 16_384;
/** Paketi sınır koymayan müşterinin tek sitede ayırabileceği bellek. */
const CUSTOMER_MAX_MB = 512;

/**
 * Siteye özel Redis. Süreci, soketi ve yetkileri ops/scripts/redis-ctl.sh kurar;
 * burada yalnız parola, bellek hakkı ve kayıt yönetilir. Parola düz metin olarak
 * hiçbir komut satırına ve root'un dosyasına gitmez, yalnız SHA-256 özeti gider.
 */
export class RedisError extends Error {
  constructor(
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}

export function redisCtl(args: string[], input = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("sudo", rootArgs("redis-ctl.sh", ...args), { stdio: ["pipe", "pipe", "pipe"], timeout: 90_000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) return resolve(out);
      reject(new RedisError(/^HATA: (.+)$/m.exec(err)?.[1] ?? "Redis işlemi tamamlanmadı."));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export const passwordHash = (password: string) => crypto.createHash("sha256").update(password).digest("hex");
/** 192 bit; URL ve kabukta kaçış gerektirmeyen karakterler. */
const newPassword = () => crypto.randomBytes(24).toString("base64url");

type Values = Record<string, string>;
/** `stats` çıktısı: her domain `domain=` satırıyla başlar. */
export function parseStats(output: string): Map<string, Values> {
  const all = new Map<string, Values>();
  let current: Values = {};
  for (const line of output.split("\n")) {
    const at = line.indexOf("=");
    if (at < 1) continue;
    const key = line.slice(0, at);
    const value = line.slice(at + 1).trim();
    if (key === "domain") all.set(value, (current = {}));
    else current[key] = value;
  }
  return all;
}

export interface RedisStats {
  used_bytes: number;
  max_bytes: number;
  keys: number;
  clients: number;
  hits: number;
  misses: number;
  evicted: number;
  uptime_seconds: number;
}
function statsOf(values: Values): RedisStats | null {
  if (values.running !== "1") return null;
  const number = (key: string) => Number(values[key] ?? 0) || 0;
  return {
    used_bytes: number("used_memory"),
    max_bytes: number("maxmemory"),
    keys: number("keys"),
    clients: number("connected_clients"),
    hits: number("keyspace_hits"),
    misses: number("keyspace_misses"),
    evicted: number("evicted_keys"),
    uptime_seconds: number("uptime_in_seconds"),
  };
}

interface SiteRow {
  id: number;
  domain_name: string;
}
interface RedisRow {
  memory_mb: number;
  password_encrypted: string | null;
  rotated_at: string;
}
const readRow = async (pg: Pool | PoolClient, id: number): Promise<RedisRow | null> =>
  (await pg.query<RedisRow>("SELECT memory_mb, password_encrypted, rotated_at FROM domain_redis WHERE domain_id = $1", [id])).rows[0] ?? null;

export interface SiteRedis {
  enabled: boolean;
  /** Redis yalnız kendi kullanıcısıyla çalışan sitede açılır. */
  available: boolean;
  memory_mb: number | null;
  /** Bu sitede ayrılabilecek en çok bellek. */
  max_memory_mb: number;
  socket: string | null;
  /** null = parola yedekten döndü, panel bilmiyor; yenilenebilir. */
  password: string | null;
  rotated_at: string | null;
  stats: RedisStats | null;
  /** Eski ortak Redis açıksa ona bağlanan ayar dosyaları. */
  shared_files: string[];
}

export async function sharedRedis() {
  const values = Object.fromEntries(
    (await redisCtl(["shared", "status"])).split("\n").filter(Boolean).map((line) => line.split("=") as [string, string]),
  );
  return {
    enabled: values.enabled === "1",
    running: values.running === "1",
    keys: Number(values.keys ?? 0),
    used_bytes: Number(values.used_memory ?? 0),
    clients: Number(values.connected_clients ?? 0),
  };
}

export async function setSharedRedis(enabled: boolean) {
  await redisCtl(["shared", enabled ? "on" : "off"]);
  return sharedRedis();
}

/** Eski ortak Redis'in adresini taşıyan dosyalar. Okunamayan site atlanmaz, hata döner. */
export async function sharedRedisFiles(domainName: string): Promise<string[]> {
  return (await siteUserCtl("redis-usage", domainName)).split("\n").filter(Boolean);
}

/** Sahibin paketi ve sunucunun belleği bu siteye en çok ne kadar bırakıyor? */
async function memoryCeiling(pg: Pool, domainId: number, asAdmin: boolean): Promise<number> {
  const { rows } = await pg.query<{ user_id: number; role: string; account_mb: number; server_mb: number }>(
    `SELECT d.user_id, u.role,
            (SELECT COALESCE(SUM(r.memory_mb), 0)::int FROM domain_redis r JOIN domains x ON x.id = r.domain_id
              WHERE x.user_id = d.user_id AND x.id <> d.id) AS account_mb,
            (SELECT COALESCE(SUM(memory_mb), 0)::int FROM domain_redis WHERE domain_id <> d.id) AS server_mb
       FROM domains d JOIN users u ON u.id = d.user_id WHERE d.id = $1`,
    [domainId],
  );
  const row = rows[0];
  // Bütün Redis'ler birlikte sunucu belleğinin yarısını aşamaz.
  let ceiling = Math.min(REDIS_MAX_MB, Math.floor(os.totalmem() / MB / 2) - row.server_mb);
  if (row.role !== "admin" && !asAdmin) {
    const limit = (await accountPlan(pg, row.user_id)).plan?.redis_mb ?? null;
    ceiling = Math.min(ceiling, limit === null ? CUSTOMER_MAX_MB : limit - row.account_mb);
  }
  return Math.max(0, ceiling);
}

export async function readSiteRedis(pg: Pool, site: SiteRow, asAdmin: boolean): Promise<SiteRedis> {
  const [row, output, max, shared] = await Promise.all([
    readRow(pg, site.id),
    redisCtl(["stats", site.domain_name]),
    memoryCeiling(pg, site.id, asAdmin),
    sharedRedis(),
  ]);
  const values = parseStats(output).get(site.domain_name) ?? {};
  let password: string | null = null;
  if (row?.password_encrypted) {
    try {
      password = box.decrypt(row.password_encrypted);
    } catch {
      password = null;
    }
  }
  return {
    enabled: row !== null,
    available: isIsolated(site.domain_name),
    memory_mb: row?.memory_mb ?? null,
    max_memory_mb: max,
    socket: values.socket ?? null,
    password,
    rotated_at: row?.rotated_at ?? null,
    stats: row ? statsOf(values) : null,
    shared_files: shared.enabled ? await sharedRedisFiles(site.domain_name).catch(() => []) : [],
  };
}

function checkMemory(memoryMb: number, ceiling: number): void {
  if (ceiling < REDIS_MIN_MB) throw new RedisError("Bu hesapta Redis için ayrılabilecek bellek kalmadı. Hosting sağlayıcınızla görüşün.");
  if (memoryMb > ceiling) throw new RedisError(`Bu site için en çok ${ceiling} MB Redis belleği ayrılabilir.`);
}

/** Bellek toplamı iki istekle birlikte aşılmasın diye bütün Redis değişiklikleri sırayla yapılır. */
const locked = <T>(run: () => Promise<T>) => withAccountLock("redis", run);

/**
 * @param hash Yedekten dönüş: sitenin dosyalarındaki parola geçerli kalsın diye
 *   yalnız özeti bilinen eski parola kurulur.
 */
export function enableRedis(pg: Pool, site: SiteRow, memoryMb: number, asAdmin: boolean, hash?: string): Promise<void> {
  return locked(async () => {
    if (!isIsolated(site.domain_name)) {
      throw new RedisError("Redis yalnız kendi kullanıcısıyla çalışan PHP sitelerinde açılır. Önce siteyi PHP olarak yayınlayın veya ayırın.");
    }
    if (await readRow(pg, site.id)) throw new RedisError("Bu sitede Redis zaten açık.");
    checkMemory(memoryMb, await memoryCeiling(pg, site.id, asAdmin));
    const password = hash ? null : newPassword();
    const digest = hash ?? passwordHash(password!);
    // Kayıt önce yazılır: süreç açılıp kayıt düşseydi kimsenin görmediği bir Redis kalırdı.
    await pg.query("INSERT INTO domain_redis (domain_id, memory_mb, password_encrypted, password_sha256) VALUES ($1, $2, $3, $4)", [
      site.id,
      memoryMb,
      password && box.encrypt(password),
      digest,
    ]);
    try {
      await redisCtl(["create", site.domain_name, String(memoryMb)], `${digest}\n`);
    } catch (err) {
      await pg.query("DELETE FROM domain_redis WHERE domain_id = $1", [site.id]);
      throw err;
    }
  });
}

async function needRow(pg: Pool, site: SiteRow): Promise<RedisRow> {
  const row = await readRow(pg, site.id);
  if (!row) throw new RedisError("Bu sitede Redis açık değil.", 404);
  return row;
}

export function setRedisMemory(pg: Pool, site: SiteRow, memoryMb: number, asAdmin: boolean): Promise<void> {
  return locked(async () => {
    const row = await needRow(pg, site);
    // Paketi küçülen hesap var olan sınırını indirebilmeli.
    if (memoryMb > row.memory_mb) checkMemory(memoryMb, await memoryCeiling(pg, site.id, asAdmin));
    await redisCtl(["memory", site.domain_name, String(memoryMb)]);
    await pg.query("UPDATE domain_redis SET memory_mb = $2 WHERE domain_id = $1", [site.id, memoryMb]);
  });
}

export function rotateRedisPassword(pg: Pool, site: SiteRow): Promise<void> {
  return locked(async () => {
    await needRow(pg, site);
    const password = newPassword();
    const client = await pg.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE domain_redis SET password_encrypted = $2, password_sha256 = $3, rotated_at = NOW() WHERE domain_id = $1",
        [site.id, box.encrypt(password), passwordHash(password)],
      );
      await redisCtl(["password", site.domain_name], `${passwordHash(password)}\n`);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });
}

export function disableRedis(pg: Pool, site: SiteRow): Promise<void> {
  return locked(async () => {
    await needRow(pg, site);
    await redisCtl(["remove", site.domain_name]);
    await pg.query("DELETE FROM domain_redis WHERE domain_id = $1", [site.id]);
  });
}

export async function hasRedis(pg: Pool, domainId: number): Promise<boolean> {
  return (await readRow(pg, domainId)) !== null;
}
