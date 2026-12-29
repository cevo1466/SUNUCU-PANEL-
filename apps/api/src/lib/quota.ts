import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { accountRuntimes, AppsAgentError } from "./apps-agent.js";
import { databaseSizes } from "./database-sizes.js";
import { isNginxDeployed, isPublishPaused } from "./domain.js";
import { rootArgs } from "./root.js";
import { type AgentTarget, callTargetAgent } from "./servers.js";
import { formatAlertCard, sendTelegramMessage } from "./telegram.js";
import { syncDomain } from "./node-publishing.js";
import { applySiteLimits } from "./site-limits.js";
import { entitlementRound } from "./entitlements.js";
import { subscriptionRound } from "./subscriptions.js";

const execFileAsync = promisify(execFile);

/**
 * Disk ve trafik kotası.
 *
 * İki ayrı şey vardır ve arayüz ikisini ayırır:
 *  - ÖLÇÜLEN: panel düzenli ölçer, uyarır ve kendi yüklemelerini durdurur.
 *  - UYGULANAN: dosya sistemi proje kotasını destekliyorsa sınırı çekirdek
 *    uygular; FTP, PHP ve gelen posta da o sınırda "yer yok" hatası alır.
 * Panel bağlama seçeneklerini değiştirmez (bkz. docs/QUOTA_MANAGEMENT.md).
 */

const TICK_MS = 5 * 60_000;
/** Dizinleri gezmek diski yorar; arada çekirdek sayacı ve veritabanı boyutu yeter. */
const MEASURE_EVERY_MS = 6 * 3_600_000;
const HISTORY_DAYS = 400;
/** ops/scripts/quota-ctl.py içindeki PROJECT_MIN ile aynı taban. */
const PROJECT_BASE = 100_000;
const MB = 1024 * 1024;

export class QuotaError extends Error {}

async function ctl<T>(command: "status" | "measure" | "apply" | "traffic", input?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn("sudo", rootArgs("quota-ctl.py", command), { timeout: 15 * 60_000 });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => (out += part));
    child.stderr.setEncoding("utf8").on("data", (part: string) => (err += part));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      try {
        if (code !== 0) throw new Error();
        resolve(JSON.parse(out) as T);
      } catch {
        reject(new QuotaError(/^HATA: (.+)$/m.exec(err)?.[1] ?? "Kota bilgisi okunamadı."));
      }
    });
    child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}

export interface QuotaStatus {
  fs: string;
  device: string;
  project: "off" | "accounting" | "enforced";
  user: "off" | "accounting" | "enforced";
  reason: "fs_unsupported" | "device_missing" | "tools_missing" | "not_enabled" | null;
  same_fs: boolean;
}

let statusCache: { at: number; value: Promise<QuotaStatus> } | null = null;
export function quotaStatus(): Promise<QuotaStatus> {
  if (!statusCache || Date.now() - statusCache.at > 10 * 60_000) {
    const value = ctl<QuotaStatus>("status");
    statusCache = { at: Date.now(), value };
    value.catch(() => (statusCache = null));
  }
  return statusCache.value;
}

// --- Seviyeler ---------------------------------------------------------------

export type Level = "ok" | "warning" | "critical" | "full";
const LEVELS: Array<[Level, number]> = [["full", 100], ["critical", 90], ["warning", 80]];
export function levelOf(used: number, limit: number | null | undefined): Level {
  if (!limit) return "ok";
  return LEVELS.find(([, percent]) => (used / limit) * 100 >= percent)?.[0] ?? "ok";
}
const RANK: Record<Level, number> = { ok: 0, warning: 1, critical: 2, full: 3 };

/** Sınırda gidip gelen değer her turda yeni uyarı üretmesin: 3 puan inmeden seviye düşmez. */
export function nextLevel(previous: Level, used: number, limit: number | null | undefined): Level {
  const now = levelOf(used, limit);
  return limit && RANK[now] < RANK[previous] && RANK[levelOf(used + limit * 0.03, limit)] >= RANK[previous] ? previous : now;
}

// --- Hesaplar ------------------------------------------------------------------

/** Pakette sayılan bölümler. Günlük ve yedekleri panel tutar, müşterinin sınırına girmez. */
export const COUNTED_PARTS = ["web", "mail", "mysql", "postgres", "apps", "volumes"] as const;
/** `ftp` site dosyalarının içindedir; bilgi için ayrıca gösterilir. */
export const PARTS = [...COUNTED_PARTS, "ftp", "logs", "backups"] as const;
export type Parts = Record<(typeof PARTS)[number], number | null>;

export function countedTotal(parts: Pick<Parts, (typeof COUNTED_PARTS)[number]>): { bytes: number; complete: boolean } {
  let bytes = 0;
  let complete = true;
  for (const key of COUNTED_PARTS) {
    if (parts[key] === null) complete = false;
    else bytes += parts[key];
  }
  return { bytes, complete };
}

interface Account {
  id: number;
  username: string;
  role: string;
  reseller_id: number | null;
  plan: { name: string; disk_mb: number | null; max_inodes: number | null; traffic_gb: number | null; traffic_policy: "warn" | "pause" } | null;
  domains: string[];
  levels: Partial<Record<"disk" | "inodes" | "traffic", Level>>;
}

async function accounts(pg: Pool): Promise<Account[]> {
  const { rows } = await pg.query<Account>(
    `SELECT u.id, u.username, u.role, u.reseller_id, u.quota_levels AS levels,
            (SELECT to_jsonb(p) FROM account_plan(u.id) p) AS plan,
            (SELECT COALESCE(json_agg(d.domain_name), '[]') FROM domains d WHERE d.user_id = u.id) AS domains
       FROM users u`,
  );
  return rows;
}

/** Bayinin sınırı kendisini ve müşterilerini birlikte kapsar. */
export function groupOf<T extends { id: number; reseller_id: number | null }>(all: T[], account: T): T[] {
  return all.filter((item) => item.id === account.id || item.reseller_id === account.id);
}

export interface FileLimit {
  id: number;
  kb: number;
  inodes: number;
}

/**
 * Çekirdek yalnız dosyaları görür. Veritabanı ve uygulama alanı aynı sınırdan
 * düşülür; kalan, dosyaların sınırı olur. Hiçbir şey silinmez: kullanım sınırın
 * üstündeyse yalnız yeni yazma durur.
 */
export function fileLimits(
  all: Array<Pick<Account, "id" | "role" | "reseller_id" | "plan">>,
  files: Map<number, { bytes: number; inodes: number }>,
  other: Map<number, number>,
): FileLimit[] {
  const result: FileLimit[] = [];
  const used = (id: number) => files.get(id) ?? { bytes: 0, inodes: 0 };
  for (const account of all) {
    if (account.role === "admin") continue;
    const bytes: number[] = [];
    const inodes: number[] = [];
    if (account.plan?.disk_mb) bytes.push(account.plan.disk_mb * MB - (other.get(account.id) ?? 0));
    if (account.plan?.max_inodes) inodes.push(account.plan.max_inodes);
    const owner = account.role === "reseller" ? account : all.find((item) => item.id === account.reseller_id);
    if (owner?.plan && (owner.plan.disk_mb || owner.plan.max_inodes)) {
      const group = groupOf(all, owner);
      const total = group.reduce((sum, item) => sum + used(item.id).bytes + (other.get(item.id) ?? 0), 0);
      const count = group.reduce((sum, item) => sum + used(item.id).inodes, 0);
      if (owner.plan.disk_mb) bytes.push(used(account.id).bytes + Math.max(0, owner.plan.disk_mb * MB - total));
      if (owner.plan.max_inodes) inodes.push(used(account.id).inodes + Math.max(0, owner.plan.max_inodes - count));
    }
    if (!bytes.length && !inodes.length) continue;
    result.push({
      id: account.id,
      // 0 çekirdekte "sınırsız" demektir; dolu hesap en az 1 alır.
      kb: bytes.length ? Math.max(1, Math.floor(Math.min(...bytes) / 1024)) : 0,
      inodes: inodes.length ? Math.max(1, Math.min(...inodes)) : 0,
    });
  }
  return result;
}

// --- Ölçüm -------------------------------------------------------------------

type Measured = Record<string, { web: number; mail: number; ftp: number; inodes: number; logs: number | null; backups: number }>;
type AgentDisk = Record<string, { images: number; volumes: number; backups: number }>;

/** Ajan başına uygulamaların diski; ulaşılamayan sunucu null döner. */
async function appsDisk(pg: Pool): Promise<Map<number, { images: number; volumes: number; backups: number } | null>> {
  const { rows } = await pg.query<{ id: number; name: string; agent_target: AgentTarget; user_id: number | null }>(
    "SELECT a.id, a.name, a.agent_target, COALESCE(a.user_id, d.user_id) AS user_id FROM apps a LEFT JOIN domains d ON d.id = a.domain_id",
  );
  const result = new Map<number, { images: number; volumes: number; backups: number } | null>();
  for (const target of new Set(rows.map((row) => row.agent_target))) {
    const disk = await callTargetAgent<AgentDisk>(pg, target, "GET", "/disk", undefined, 60_000).catch((err: unknown) => {
      if (err instanceof AppsAgentError || err instanceof Error) return null;
      throw err;
    });
    for (const row of rows.filter((item) => item.agent_target === target && item.user_id !== null)) {
      const current = result.has(row.user_id!) ? result.get(row.user_id!)! : { images: 0, volumes: 0, backups: 0 };
      const own = disk && (disk[row.name] ?? { images: 0, volumes: 0, backups: 0 });
      result.set(
        row.user_id!,
        current && own
          ? { images: current.images + own.images, volumes: current.volumes + own.volumes, backups: current.backups + own.backups }
          : null,
      );
    }
  }
  return result;
}

/** Hesapların (null = hepsi) bütün bölümlerini ölçer ve günün satırına yazar. */
export async function measureAccounts(pg: Pool, onlyIds: number[] | null = null): Promise<void> {
  const { rows: owners } = await pg.query<{ user_id: number }>("SELECT DISTINCT user_id FROM apps WHERE user_id IS NOT NULL");
  const measurable = new Set(owners.map((row) => row.user_id));
  const list = (await accounts(pg)).filter((account) => (account.domains.length || measurable.has(account.id)) && (!onlyIds || onlyIds.includes(account.id)));
  if (!list.length) return;
  const [{ rows: homes }, { rows: dbs }, sizes, apps] = await Promise.all([
    pg.query<{ domain_name: string; homes: string[] }>(
      "SELECT d.domain_name, json_agg(f.home_dir) AS homes FROM ftp_accounts f JOIN domains d ON d.id = f.domain_id GROUP BY 1",
    ),
    pg.query<{ user_id: number; engine: "postgres" | "mysql"; db_name: string }>(
      "SELECT d.user_id, x.engine, x.db_name FROM panel_databases x JOIN domains d ON d.id = x.domain_id",
    ),
    databaseSizes(pg),
    appsDisk(pg),
  ]);
  const ftp = Object.fromEntries(homes.map((row) => [row.domain_name, row.homes]));
  for (const account of list) {
    const measured = await ctl<Measured>("measure", {
      domains: account.domains,
      ftp: Object.fromEntries(account.domains.filter((name) => ftp[name]).map((name) => [name, ftp[name]])),
    }).catch(() => null);
    const sum = (key: keyof Measured[string]) =>
      measured &&
      Object.values(measured).reduce<number | null>((total, row) => (total === null || row[key] === null ? null : total + row[key]), 0);
    const database = (engine: "postgres" | "mysql") =>
      sizes[engine] &&
      dbs
        .filter((row) => row.user_id === account.id && row.engine === engine)
        // Boş MariaDB veritabanının tablosu yoktur, listede de görünmez.
        .reduce((total, row) => total + (sizes[engine]!.get(row.db_name) ?? 0), 0);
    const app = apps.has(account.id) ? apps.get(account.id)! : { images: 0, volumes: 0, backups: 0 };
    const backups = sum("backups");
    const values = [
      sum("web"), sum("mail"), sum("ftp"), database("mysql"), database("postgres"), app?.images ?? null, app?.volumes ?? null,
      sum("logs"), backups === null || !app ? backups : backups + app.backups, sum("inodes"),
    ];
    const columns = ["web", "mail", "ftp", "mysql", "postgres", "apps", "volumes", "logs", "backups", "inodes"];
    await pg.query(
      `INSERT INTO account_usage (user_id, ${columns.join(", ")}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")})
       ON CONFLICT (user_id, day) DO UPDATE SET measured_at = NOW(), ${columns.map((name) => `${name} = EXCLUDED.${name}`).join(", ")}`,
      [account.id, ...values],
    );
  }
}

// --- Trafik --------------------------------------------------------------------

type TrafficAnswer = Record<string, { months: Record<string, { bytes: number; requests: number }>; inode: string | null; offset: number }>;
let trafficRun: Promise<void> | null = null;
let trafficAt = 0;

/** Günlüklerin son okunan yerinden sonrasını sayar; dönen günlük kaybolmaz, satır iki kez sayılmaz. */
export function collectTraffic(pg: Pool): Promise<void> {
  if (trafficRun) return trafficRun;
  if (Date.now() - trafficAt < 20_000) return Promise.resolve();
  trafficRun = readTraffic(pg)
    .then(() => {
      trafficAt = Date.now();
    })
    .finally(() => {
      trafficRun = null;
    });
  return trafficRun;
}

async function readTraffic(pg: Pool): Promise<void> {
  const { rows } = await pg.query<{ domain_name: string; user_id: number; inode: string | null; position: string | null }>(
    "SELECT d.domain_name, d.user_id, c.inode, c.position FROM domains d LEFT JOIN domain_traffic_cursor c USING (domain_name)",
  );
  if (!rows.length) return;
  const answer = await ctl<TrafficAnswer>(
    "traffic",
    Object.fromEntries(rows.map((row) => [row.domain_name, row.inode ? { inode: row.inode, offset: Number(row.position) } : null])),
  );
  const client = await pg.connect();
  try {
    // Sayı ve okuma yeri birlikte yazılır: yarıda kalan tur baştan sayılır.
    await client.query("BEGIN");
    for (const row of rows) {
      const item = answer[row.domain_name];
      if (!item) continue;
      for (const [month, value] of Object.entries(item.months)) {
        await client.query(
          `INSERT INTO domain_traffic (user_id, domain_name, month, bytes, requests) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (user_id, month, domain_name)
           DO UPDATE SET bytes = domain_traffic.bytes + EXCLUDED.bytes, requests = domain_traffic.requests + EXCLUDED.requests`,
          [row.user_id, row.domain_name, month, value.bytes, value.requests],
        );
      }
      await client.query(
        `INSERT INTO domain_traffic_cursor (domain_name, inode, position) VALUES ($1, $2, $3)
         ON CONFLICT (domain_name) DO UPDATE SET inode = EXCLUDED.inode, position = EXCLUDED.position`,
        [row.domain_name, item.inode, item.offset],
      );
    }
    await client.query("DELETE FROM domain_traffic_cursor c WHERE NOT EXISTS (SELECT 1 FROM domains d WHERE d.domain_name = c.domain_name)");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Nginx günlüğündeki ay adıyla aynı saat dilimi: konteynerin saati. */
export function currentMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

async function monthTraffic(pg: Pool): Promise<Map<number, number>> {
  const { rows } = await pg.query<{ user_id: number; bytes: string }>(
    "SELECT user_id, SUM(bytes) AS bytes FROM domain_traffic WHERE month = $1 GROUP BY user_id",
    [currentMonth()],
  );
  return new Map(rows.map((row) => [row.user_id, Number(row.bytes)]));
}

// --- Uygulama ------------------------------------------------------------------

type KernelUsage = Record<string, { bytes: number; inodes: number }>;
interface ApplyState {
  at: string | null;
  error: string | null;
  usage: Map<number, { bytes: number; inodes: number }>;
}
const applied: ApplyState = { at: null, error: null, usage: new Map() };
/** Yalnız çekirdeğin sayacı olan hesaplar; ölçüm beklemeden günceldir. */
export const kernelUsage = (userId: number) => applied.usage.get(userId) ?? null;
export const applyState = () => ({ at: applied.at, error: applied.error });

interface Latest {
  parts: Parts;
  inodes: number | null;
  measured_at: string;
}
async function latestUsage(pg: Pool, ids: number[] | null = null): Promise<Map<number, Latest>> {
  const { rows } = await pg.query<Record<string, string | null> & { user_id: number; measured_at: string }>(
    `SELECT DISTINCT ON (user_id) * FROM account_usage WHERE $1::int[] IS NULL OR user_id = ANY($1) ORDER BY user_id, day DESC`,
    [ids],
  );
  const number = (value: string | null) => (value === null ? null : Number(value));
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        parts: Object.fromEntries(PARTS.map((key) => [key, number(row[key])])) as Parts,
        inodes: number(row.inodes),
        measured_at: row.measured_at,
      },
    ]),
  );
}

let fullDay = "";
async function applyLimits(pg: Pool, all: Account[], latest: Map<number, Latest>): Promise<void> {
  if ((await quotaStatus()).project !== "enforced") {
    applied.at = null;
    applied.error = null;
    applied.usage = new Map();
    return;
  }
  const other = new Map(
    [...latest].map(([id, { parts }]) => [id, (parts.mysql ?? 0) + (parts.postgres ?? 0) + (parts.apps ?? 0) + (parts.volumes ?? 0)]),
  );
  const files = new Map(
    all.map((account) => {
      const measured = latest.get(account.id);
      return [
        account.id,
        applied.usage.get(account.id) ?? { bytes: (measured?.parts.web ?? 0) + (measured?.parts.mail ?? 0), inodes: measured?.inodes ?? 0 },
      ];
    }),
  );
  const limits = fileLimits(all, files, other);
  const limited = new Set(limits.map((limit) => limit.id));
  const today = new Date().toISOString().slice(0, 10);
  try {
    const answer = await ctl<{ usage: KernelUsage; errors: string[] }>("apply", {
      // Başka yerden taşınan dosya eski projesinde kalabilir; günde bir kez hepsi denetlenir.
      full: fullDay !== today,
      projects: limits.map(({ id, kb, inodes }) => ({
        id: PROJECT_BASE + id, kb, inodes, domains: all.find((account) => account.id === id)!.domains,
      })),
      release: all.filter((account) => !limited.has(account.id)).flatMap((account) => account.domains),
    });
    fullDay = today;
    applied.at = new Date().toISOString();
    applied.error = answer.errors[0] ?? null;
    applied.usage = new Map(Object.entries(answer.usage).map(([project, usage]) => [Number(project) - PROJECT_BASE, usage]));
  } catch (err) {
    applied.error = (err as Error).message;
  }
}

// --- Ayrı uygulama ortamı ------------------------------------------------------

/** apps-accounts.sh açar; status.json'ı sunucudaki root yazar (ops/scripts/apps-quota.py). */
const ACCOUNTS_DIR = "/var/lib/panel-state/apps-accounts";
/**
 * Ortamın klasöründe uygulamanın verisinden başka ortak imaj katmanları, derleme
 * önbelleği (2 GB) ve süren derleme (3 GB) da durur. Çekirdek sınırı bu payı
 * paketin üstüne ekler; paketin kendi sınırını agent ölçerek uygular.
 */
const BUILD_AREA_MB = 5 * 1024;

export interface RuntimeDisk {
  /** off: dosya sistemi desteklemiyor, yalnız ölçülür. null: henüz denetlenmedi. */
  quota: "enforced" | "off" | "error" | null;
  limit_mb: number | null;
  bytes: number | null;
  error: string | null;
}
export async function runtimeDisks(): Promise<Map<number, RuntimeDisk>> {
  try {
    const { accounts: rows } = JSON.parse(await fs.readFile(`${ACCOUNTS_DIR}/status.json`, "utf8")) as { accounts: Record<string, RuntimeDisk> };
    return new Map(Object.entries(rows).map(([id, row]) => [Number(id), row]));
  } catch {
    return new Map();
  }
}

/** Paketten dosya, posta ve veritabanından kalan yer, uygulama ortamının sınırıdır. */
export function runtimeLimitMb(diskMb: number, parts: Parts | undefined): number {
  const other = parts ? (parts.web ?? 0) + (parts.mail ?? 0) + (parts.mysql ?? 0) + (parts.postgres ?? 0) : 0;
  return Math.max(0, diskMb - Math.ceil(other / MB)) + BUILD_AREA_MB;
}

async function writeRuntimeLimits(all: Account[], latest: Map<number, Latest>): Promise<void> {
  const open = new Set(accountRuntimes());
  if (!open.size) return;
  const limits = Object.fromEntries(
    all.filter((account) => open.has(account.id) && account.plan?.disk_mb).map((account) => [account.id, runtimeLimitMb(account.plan!.disk_mb!, latest.get(account.id)?.parts)]),
  );
  const target = `${ACCOUNTS_DIR}/wanted/limits.json`;
  await fs.writeFile(`${target}.new`, JSON.stringify(limits), { mode: 0o640 });
  await fs.rename(`${target}.new`, target);
}

// --- Uyarı ve trafik politikası ----------------------------------------------

const SUBJECT = { disk: "Disk", inodes: "Dosya sayısı", traffic: "Aylık trafik" } as const;

interface GroupUsage {
  bytes: number;
  inodes: number;
  traffic: number;
}
function usageOfGroup(group: Array<{ id: number }>, latest: Map<number, Latest>, traffic: Map<number, number>): GroupUsage {
  const total = { bytes: 0, inodes: 0, traffic: 0 };
  for (const { id } of group) {
    const measured = latest.get(id);
    const kernel = applied.usage.get(id);
    if (measured) {
      const { web, mail, ...rest } = measured.parts;
      total.bytes += kernel
        ? kernel.bytes + (rest.mysql ?? 0) + (rest.postgres ?? 0) + (rest.apps ?? 0) + (rest.volumes ?? 0)
        : countedTotal(measured.parts).bytes;
    } else total.bytes += kernel?.bytes ?? 0;
    total.inodes += kernel?.inodes ?? measured?.inodes ?? 0;
    total.traffic += traffic.get(id) ?? 0;
  }
  return total;
}

async function setPublished(pg: Pool, domain: string, action: "pause" | "resume"): Promise<void> {
  await execFileAsync("sudo", rootArgs("pause-vhost.sh", domain, action), { timeout: 20_000 });
  await syncDomain(pg, domain);
}

async function evaluate(pg: Pool, all: Account[], onError: (err: unknown) => void): Promise<void> {
  const [latest, traffic] = [await latestUsage(pg), await monthTraffic(pg)];
  const overTraffic = new Set<number>();
  for (const account of all) {
    if (!account.plan || account.role === "admin") continue;
    const group = groupOf(all, account);
    const usage = usageOfGroup(group, latest, traffic);
    const { disk_mb, max_inodes, traffic_gb, traffic_policy } = account.plan;
    const checks = {
      disk: [usage.bytes, disk_mb && disk_mb * MB],
      inodes: [usage.inodes, max_inodes],
      traffic: [usage.traffic, traffic_gb && traffic_gb * 1024 * MB],
    } as const;
    const levels: Account["levels"] = {};
    for (const key of ["disk", "inodes", "traffic"] as const) {
      const [used, limit] = checks[key];
      const before = account.levels[key] ?? "ok";
      const now = nextLevel(before, used, limit);
      if (now !== "ok") levels[key] = now;
      if (RANK[now] > RANK[before] && now !== "ok") {
        await sendTelegramMessage(
          formatAlertCard("critical", `${SUBJECT[key]} kotası`, [
            ["Hesap", account.username],
            ["Paket", account.plan.name],
            ["Kullanım", `%${Math.floor((used / limit!) * 100)}`],
          ]),
        ).catch(onError);
      }
    }
    if (JSON.stringify(levels) !== JSON.stringify(account.levels)) {
      await pg.query("UPDATE users SET quota_levels = $2 WHERE id = $1", [account.id, levels]);
    }
    if (traffic_policy === "pause" && traffic_gb && usage.traffic >= traffic_gb * 1024 * MB) for (const item of group) overTraffic.add(item.id);
  }
  const { rows } = await pg.query<{ id: number; domain_name: string; user_id: number; traffic_paused: boolean; suspended: boolean }>(
    "SELECT id, domain_name, user_id, traffic_paused, COALESCE(account_suspended(user_id, 'web') = 'closed', FALSE) AS suspended FROM domains",
  );
  for (const row of rows) {
    try {
      if (overTraffic.has(row.user_id)) {
        // Kullanıcının kendi durdurduğu yayın işaretlenmez, sonra kendiliğinden açılmaz.
        if (row.traffic_paused || isPublishPaused(row.domain_name) || !isNginxDeployed(row.domain_name)) continue;
        await setPublished(pg, row.domain_name, "pause");
        await pg.query("UPDATE domains SET traffic_paused = TRUE WHERE id = $1", [row.id]);
      } else if (row.traffic_paused) {
        // Askıdaki hesabın sitesi açılmaz; durdurma sebebi askıya devredilir ve askı kalkınca açılır.
        const paused = isPublishPaused(row.domain_name);
        if (paused && !row.suspended) await setPublished(pg, row.domain_name, "resume");
        await pg.query("UPDATE domains SET traffic_paused = FALSE, suspend_paused = suspend_paused OR $2 WHERE id = $1", [row.id, paused && row.suspended]);
      }
    } catch (err) {
      onError(err);
    }
  }
}

// --- Tur --------------------------------------------------------------------

let running: Promise<void> | null = null;
let again = false;
let measuredAt = 0;
let timer: NodeJS.Timeout | null = null;
let soon: NodeJS.Timeout | null = null;
let context: { pg: Pool; onError: (err: unknown) => void } | null = null;

async function round(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  await collectTraffic(pg).catch(onError);
  if (Date.now() - measuredAt > MEASURE_EVERY_MS) {
    await measureAccounts(pg).then(() => (measuredAt = Date.now())).catch(onError);
    await pg.query("DELETE FROM account_usage WHERE day < CURRENT_DATE - $1::int", [HISTORY_DAYS]).catch(onError);
  }
  const all = await accounts(pg);
  const latest = await latestUsage(pg);
  await applyLimits(pg, all, latest).catch(onError);
  await writeRuntimeLimits(all, latest).catch(onError);
  await evaluate(pg, all, onError);
  await subscriptionRound(pg, onError).catch(onError);
  await applySiteLimits(pg).catch(onError);
  await entitlementRound(pg).catch(onError);
}

/** Aynı anda tek tur çalışır; çalışırken gelen istek bir tur daha ekler. */
export async function runQuotaRound(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await round(pg, onError).catch(onError);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Paket, hesap veya domain değişince sınırlar bir sonraki turu beklemeden uygulanır. */
export function quotaChanged(): void {
  if (!context || soon) return;
  soon = setTimeout(() => {
    soon = null;
    if (context) void runQuotaRound(context.pg, context.onError);
  }, 1_000);
  soon.unref();
}

export function startQuotaMonitor(pg: Pool, onError: (err: unknown) => void): void {
  if (timer) return;
  context = { pg, onError };
  timer = setInterval(() => void runQuotaRound(pg, onError), TICK_MS);
  timer.unref();
  // Açılışta servisler otursun; dizin gezmek siteleri yavaşlatmasın.
  setTimeout(() => void runQuotaRound(pg, onError), 30_000).unref();
}

// --- Okuma --------------------------------------------------------------------

export interface AccountUsage {
  parts: Parts | null;
  disk: { bytes: number; complete: boolean; limit: number | null; level: Level; enforced: boolean };
  inodes: { used: number | null; limit: number | null; level: Level; enforced: boolean };
  traffic: { bytes: number; limit: number | null; level: Level; policy: "warn" | "pause"; paused: boolean };
  /** Bayide müşterileri dahil toplam; diğer hesaplarda null. */
  group: { bytes: number; inodes: number; traffic: number; customers: number } | null;
  measured_at: string | null;
  history: Array<{ day: string; bytes: number }>;
  months: Array<{ month: string; bytes: number; requests: number }>;
}

export interface AccountRow { id: number; bytes: number; disk_limit: number | null; disk_level: Level; inodes: number; traffic: number; traffic_limit: number | null; traffic_level: Level; paused: boolean }
/** Bütün hesapların son ölçümü, tek sorgu turunda; rapor ekranı içindir ve yeni ölçüm başlatmaz. */
export async function accountsReport(pg: Pool): Promise<Map<number, AccountRow>> {
  const all = await accounts(pg);
  const [latest, traffic, paused] = await Promise.all([latestUsage(pg), monthTraffic(pg), pg.query<{ user_id: number }>("SELECT DISTINCT user_id FROM domains WHERE traffic_paused")]);
  const stopped = new Set(paused.rows.map((row) => row.user_id));
  return new Map(
    all.filter((account) => account.role !== "admin").map((account) => {
      const usage = usageOfGroup(groupOf(all, account), latest, traffic);
      const disk_limit = account.plan?.disk_mb ? account.plan.disk_mb * MB : null;
      const traffic_limit = account.plan?.traffic_gb ? account.plan.traffic_gb * 1024 * MB : null;
      return [account.id, {
        id: account.id, bytes: usage.bytes, disk_limit, disk_level: levelOf(usage.bytes, disk_limit), inodes: usage.inodes,
        traffic: usage.traffic, traffic_limit, traffic_level: levelOf(usage.traffic, traffic_limit), paused: stopped.has(account.id),
      }];
    }),
  );
}

export async function accountUsage(pg: Pool, userId: number): Promise<AccountUsage | null> {
  const all = await accounts(pg);
  const account = all.find((item) => item.id === userId);
  if (!account) return null;
  const group = groupOf(all, account);
  const [latest, traffic, status, history, months, paused] = await Promise.all([
    latestUsage(pg, group.map((item) => item.id)),
    monthTraffic(pg),
    quotaStatus().catch(() => null),
    pg.query<{ day: string; bytes: string }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, ${COUNTED_PARTS.map((key) => `COALESCE(${key}, 0)`).join(" + ")} AS bytes
         FROM account_usage WHERE user_id = $1 AND day > CURRENT_DATE - 90 ORDER BY day`,
      [userId],
    ),
    pg.query<{ month: string; bytes: string; requests: string }>(
      "SELECT month, SUM(bytes) AS bytes, SUM(requests) AS requests FROM domain_traffic WHERE user_id = $1 GROUP BY month ORDER BY month DESC LIMIT 12",
      [userId],
    ),
    pg.query("SELECT 1 FROM domains WHERE user_id = $1 AND traffic_paused LIMIT 1", [userId]),
  ]);
  const plan = account.role === "admin" ? null : account.plan;
  const usage = usageOfGroup(group, latest, traffic);
  const own = latest.get(userId);
  const enforced = status?.project === "enforced" && applied.at !== null && !applied.error;
  const diskLimit = plan?.disk_mb ? plan.disk_mb * MB : null;
  const trafficLimit = plan?.traffic_gb ? plan.traffic_gb * 1024 * MB : null;
  return {
    parts: own?.parts ?? null,
    disk: {
      bytes: usage.bytes,
      complete: group.every((item) => !item.domains.length || (latest.has(item.id) && countedTotal(latest.get(item.id)!.parts).complete)),
      limit: diskLimit,
      level: levelOf(usage.bytes, diskLimit),
      enforced: Boolean(diskLimit) && enforced,
    },
    inodes: {
      used: own || applied.usage.has(userId) ? usage.inodes : null,
      limit: plan?.max_inodes ?? null,
      level: levelOf(usage.inodes, plan?.max_inodes),
      enforced: Boolean(plan?.max_inodes) && enforced,
    },
    traffic: {
      bytes: usage.traffic,
      limit: trafficLimit,
      level: levelOf(usage.traffic, trafficLimit),
      policy: plan?.traffic_policy ?? "warn",
      paused: Boolean(paused.rowCount),
    },
    group: account.role === "reseller" ? { ...usage, customers: group.length - 1 } : null,
    measured_at: own?.measured_at ?? null,
    history: history.rows.map((row) => ({ day: row.day, bytes: Number(row.bytes) })),
    months: months.rows.map((row) => ({ month: row.month, bytes: Number(row.bytes), requests: Number(row.requests) })),
  };
}
