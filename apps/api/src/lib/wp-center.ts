import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { Pool } from "pg";
import { z } from "zod";
import { AppError } from "./apps.js";
import { generateDbPassword, quoteIdent, quoteLiteral, withMysql } from "./databases.js";
import { isPublishPaused } from "./domain.js";
import { createEntry, deleteEntries, listDirectory } from "./site-files.js";
import { ensureIsolatedForPhp } from "./isolation.js";
import { decodePng, visualDifference } from "./png.js";
import { republish } from "./publishing.js";
import { runRoot } from "./root.js";
import { isIsolated } from "./site-user.js";
import { comparePages, liveFetcher, localFetcher, probePages, type PageProblem } from "./wp-pages.js";

/**
 * WordPress merkezi. Bütün komutlar sitenin kendi kullanıcısıyla çalışır
 * (ops/scripts/wp-ctl.py). Güncelleme önce yayında olmayan bir kopyada denenir;
 * kopyası bozulan sürüm canlıya geçmez.
 */
export interface WordPressSite {
  id: number;
  domain_id: number;
  domain_name: string;
  ssl_status: boolean;
  path: string;
  unsupported: string | null;
  inventory: Partial<Inventory>;
  error: string | null;
  checked_at: string | null;
  auto_update: AutoUpdate;
  staging_of: number | null;
  clone_marks: { at: string; tables: Marks } | null;
}
export interface Inventory {
  version: string;
  php: string;
  url: string;
  title: string;
  public: boolean;
  multisite: boolean;
  plugins: Array<{ file: string; slug: string; name: string; version: string; active: boolean; update: string | null; package: boolean; requires_php: string | null }>;
  themes: Array<{ slug: string; name: string; version: string; active: boolean; parent: boolean; update: string | null; package: boolean }>;
  core_update: string | null;
  admins: Array<{ id: number; login: string; name: string }>;
  db_bytes: number;
  prefix: string;
  db_upgrade: boolean;
  late_cron: number;
  debug: boolean;
  debug_display: boolean;
  file_mods: boolean;
  maintenance: boolean;
  woocommerce: boolean;
  orders_in_posts: boolean;
  refreshed: boolean | null;
  last_checked: number;
}
type Marks = Record<string, { rows: number; sum: string | number | null; next: number | null }>;
export const autoUpdateSchema = z.object({
  core: z.enum(["off", "minor", "all"]).default("off"),
  plugins: z.boolean().default(false),
  themes: z.boolean().default(false),
  exclude: z.array(z.string().max(200)).max(200).default([]),
});
export type AutoUpdate = z.infer<typeof autoUpdateSchema>;
export const updateSchema = z.object({
  core: z.boolean().default(false),
  plugins: z.array(z.string().regex(/^[\w.-]+(?:\/[\w.-]+)?\.php$/).max(200)).max(200).default([]),
  themes: z.array(z.string().regex(/^[\w.-]+$/).max(200)).max(100).default([]),
});
export type UpdateRequest = z.infer<typeof updateSchema>;

const UNSUPPORTED: Record<string, string> = {
  multisite: "Çoklu site (multisite) kurulumu: sürümleri görünür, güncelleme ve kopyalama kendi ağ yöneticisinden yapılır.",
  composer: "Composer ile kurulmuş (Bedrock vb.): sürümler composer.json dosyasından yönetilir.",
  not_isolated: "Site kendi kullanıcısıyla çalışmıyor. PHP sürümünü kaydedince yönetilebilir hâle gelir.",
  unconfigured: "Dosyaları var ama kurulumu tamamlanmamış (wp-config.php yok).",
};
export const unsupportedReason = (code: string | null) => (code ? (UNSUPPORTED[code] ?? code) : null);

const SELECT = `SELECT w.id, w.domain_id, d.domain_name, d.ssl_status, w.path, w.unsupported, w.inventory, w.error, w.checked_at, w.auto_update, w.staging_of, w.clone_marks
                  FROM wordpress_sites w JOIN domains d ON d.id = w.domain_id`;
const shape = (row: WordPressSite): WordPressSite => ({ ...row, auto_update: autoUpdateSchema.parse(row.auto_update ?? {}) });
export async function wordpressSites(pg: Pool, where: string, params: unknown[]): Promise<WordPressSite[]> {
  return (await pg.query<WordPressSite>(`${SELECT} WHERE ${where} ORDER BY d.domain_name, w.path`, params)).rows.map(shape);
}

// --- komutlar ---

const ctl = async <T = unknown>(command: string, domain: string, input: unknown = {}, timeout = 120_000): Promise<T> => JSON.parse(await runRoot(["wp-ctl.py", command, domain], input, timeout)) as T;
interface Output {
  code: number;
  stdout: string;
  stderr: string;
}
interface Place {
  name: string;
  path: string;
}
const place = (site: WordPressSite): Place => ({ name: site.domain_name, path: site.path });
const tail = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "").trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(-400);

async function wp(at: Place, args: string[], options: { stdin?: string; timeout?: number; network?: boolean; data?: unknown } = {}): Promise<string> {
  const timeout = options.timeout ?? 300;
  const out = await ctl<Output>("run", at.name, { path: at.path, args, ...options, timeout }, (timeout + 30) * 1000);
  if (out.code !== 0) throw new AppError(502, `WordPress komutu başarısız: ${tail(out.stderr) || tail(out.stdout) || `çıkış ${out.code}`}`);
  return out.stdout;
}
/** Betiğin çıktısı işaretten sonradır; eklentilerin bastığı uyarılar öne karışabilir. */
async function script<T>(at: Place, name: string, args: string[] = [], options: { flags?: string[]; network?: boolean; timeout?: number; data?: unknown } = {}): Promise<T> {
  const out = await wp(at, ["eval-file", name, ...args, ...(options.flags ?? [])], options);
  const at_ = out.lastIndexOf("@@SP@@");
  if (at_ === -1) throw new AppError(502, `WordPress beklenen yanıtı vermedi: ${tail(out)}`);
  return JSON.parse(out.slice(at_ + 6)) as T;
}

// --- keşif ve envanter ---

interface Found {
  path: string;
  version: string | null;
  configured: boolean;
  multisite: boolean;
  composer: boolean;
}

export async function discover(pg: Pool, domain: { id: number; domain_name: string }): Promise<WordPressSite[]> {
  if (!isIsolated(domain.domain_name)) return wordpressSites(pg, "w.domain_id = $1", [domain.id]);
  const { sites } = await ctl<{ sites: Found[] }>("find", domain.domain_name);
  for (const found of sites) {
    const unsupported = !found.configured ? "unconfigured" : found.multisite ? "multisite" : found.composer ? "composer" : null;
    await pg.query(
      `INSERT INTO wordpress_sites (domain_id, path, unsupported, inventory) VALUES ($1, $2, $3, $4)
       ON CONFLICT (domain_id, path) DO UPDATE SET unsupported = EXCLUDED.unsupported, inventory = wordpress_sites.inventory || EXCLUDED.inventory`,
      [domain.id, found.path, unsupported, JSON.stringify({ version: found.version })],
    );
  }
  // Klasörü silinen kurulum listeden düşer; işi süren kayda dokunulmaz.
  await pg.query("DELETE FROM wordpress_sites w WHERE w.domain_id = $1 AND NOT (w.path = ANY($2)) AND NOT EXISTS (SELECT 1 FROM wordpress_jobs j WHERE j.site_id = w.id AND j.state = 'running')", [domain.id, sites.map((site) => site.path)]);
  return wordpressSites(pg, "w.domain_id = $1", [domain.id]);
}

export async function refresh(pg: Pool, site: WordPressSite, remote = false): Promise<WordPressSite> {
  let inventory: Partial<Inventory> = site.inventory;
  let error: string | null = null;
  try {
    inventory = await script<Inventory>(place(site), "inventory", remote ? ["refresh"] : [], { network: remote, timeout: 120 });
  } catch (err) {
    error = (err as Error).message;
    // Bir eklenti siteyi düşürmüşse envanter eklentiler olmadan yine okunur; hata ayrıca gösterilir.
    inventory = await script<Inventory>(place(site), "inventory", [], { flags: ["--skip-plugins", "--skip-themes"], timeout: 120 }).catch(() => site.inventory);
  }
  const { rows } = await pg.query<{ id: number }>("UPDATE wordpress_sites SET inventory = $2, error = $3, checked_at = NOW() WHERE id = $1 RETURNING id", [site.id, JSON.stringify(inventory), error]);
  if (!rows[0]) throw new AppError(404, "WordPress kurulumu bulunamadı.");
  return (await wordpressSites(pg, "w.id = $1", [site.id]))[0];
}

/** Envanterden çıkan sağlık bulguları. Bakılmamış site "sağlıklı" sayılmaz. */
export function healthOf(site: WordPressSite): Array<{ level: "err" | "warn" | "unknown"; message: string }> {
  const info = site.inventory;
  if (site.unsupported) return [];
  if (!site.checked_at) return [{ level: "unknown", message: "Henüz denetlenmedi." }];
  const out: ReturnType<typeof healthOf> = [];
  if (site.error) out.push({ level: "err", message: site.error });
  if (info.maintenance) out.push({ level: "warn", message: "Bakım kipi açık; ziyaretçiler siteyi göremez." });
  if (info.debug_display) out.push({ level: "err", message: "Hata ayıklama açık: PHP hataları ziyaretçiye gösteriliyor." });
  if (info.db_upgrade) out.push({ level: "warn", message: "Veritabanı WordPress sürümünün gerisinde; yönetim sayfasına girince yükseltilir." });
  if (info.public === false && site.staging_of === null) out.push({ level: "warn", message: "Site arama motorlarına kapalı." });
  if ((info.late_cron ?? 0) > 5) out.push({ level: "warn", message: `${info.late_cron} zamanlanmış iş gecikmiş (wp-cron çalışmıyor olabilir).` });
  if (info.admins?.some((admin) => admin.login.toLowerCase() === "admin")) out.push({ level: "warn", message: '"admin" adlı yönetici var; parola denemelerinin ilk hedefidir.' });
  if (!info.last_checked || info.last_checked < Date.now() / 1000 - 3 * 86_400) out.push({ level: "unknown", message: "Güncelleme bilgisi 3 günden eski." });
  return out;
}

// --- işler ---

export interface JobStep {
  name: string;
  state: "running" | "done" | "failed" | "skipped";
  detail?: string;
  at: string;
}
export interface JobRow {
  id: string;
  site_id: number;
  kind: string;
  state: "running" | "done" | "failed" | "review" | "rolled_back";
  input: Record<string, unknown>;
  steps: JobStep[];
  result: Record<string, unknown>;
  revertible: boolean;
  created_at: string;
  finished_at: string | null;
}
export const JOB_COLUMNS = "id, site_id, kind, state, input, steps, result, revertible, created_at, finished_at";

class Job {
  steps: JobStep[] = [];
  result: Record<string, unknown> = {};
  constructor(
    private pg: Pool,
    readonly id: string,
  ) {}
  private save = () => this.pg.query("UPDATE wordpress_jobs SET steps = $2, result = $3 WHERE id = $1", [this.id, JSON.stringify(this.steps), JSON.stringify(this.result)]);
  async step<T>(name: string, work: () => Promise<T>, describe?: (value: T) => string): Promise<T> {
    const step: JobStep = { name, state: "running", at: new Date().toISOString() };
    this.steps.push(step);
    await this.save();
    try {
      const value = await work();
      step.state = "done";
      if (describe) step.detail = describe(value);
      return value;
    } catch (err) {
      step.state = "failed";
      step.detail = (err as Error).message;
      throw err;
    } finally {
      await this.save();
    }
  }
}
type Outcome = "done" | "review" | "rolled_back";

/** İşi başlatır ve numarasını hemen döner; adımlar veritabanından izlenir. */
export async function startJob(pg: Pool, site: WordPressSite, kind: string, input: unknown, userId: number | null, work: (job: Job) => Promise<Outcome>, onError: (err: unknown) => void): Promise<string> {
  if (site.unsupported) throw new AppError(409, unsupportedReason(site.unsupported)!);
  const id = crypto.randomBytes(12).toString("hex");
  try {
    await pg.query("INSERT INTO wordpress_jobs (id, site_id, kind, input, created_by) VALUES ($1, $2, $3, $4, $5)", [id, site.id, kind, JSON.stringify(input), userId]);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new AppError(409, "Bu sitede başka bir WordPress işi sürüyor.");
    throw err;
  }
  const job = new Job(pg, id);
  const finish = (state: string) => pg.query("UPDATE wordpress_jobs SET state = $2, result = $3, finished_at = NOW() WHERE id = $1", [id, state, JSON.stringify(job.result)]);
  void work(job)
    .then(finish)
    .catch(async (err: unknown) => {
      job.result.error = err instanceof Error ? err.message : "Beklenmeyen hata";
      if (!(err instanceof AppError)) onError(err);
      await finish("failed");
    })
    .then(() => refresh(pg, site))
    .catch(onError);
  return id;
}

export async function dropTestDatabase(name: string): Promise<void> {
  if (!/^sptest_[0-9a-f]{16}$/.test(name)) return;
  await withMysql(async (db) => {
    await db.query(`DROP DATABASE IF EXISTS ${quoteIdent(name, "mysql")}`);
    await db.query(`DROP USER IF EXISTS ${quoteIdent(name, "mysql")}@'localhost'`);
  });
}

/** Panel iş sırasında yeniden başladıysa: iş yarıda kaldı diye işaretlenir, deneme kopyası kaldırılır, yarım kalan canlı değişiklik geri alınır. */
export async function recoverJobs(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  const { rows } = await pg.query<JobRow>(`SELECT ${JOB_COLUMNS} FROM wordpress_jobs WHERE state = 'running'`);
  for (const job of rows) {
    const [site] = await wordpressSites(pg, "w.id = $1", [job.site_id]);
    await ctl("test-close", `test:${job.id}`).catch(onError);
    await dropTestDatabase(`sptest_${job.id.slice(0, 16)}`).catch(onError);
    const applying = job.steps.some((step) => step.name === LIVE_STEP && step.state === "running");
    let note = "Panel yeniden başladığı için iş yarıda kaldı. Canlı siteye dokunulmamıştı.";
    if (site && applying) {
      note = await ctl("restore", site.domain_name, { path: site.path, id: job.id }).then(
        () => "Panel yeniden başladığı için güncelleme yarıda kaldı; site eski sürümüne döndürüldü.",
        (err: Error) => `Güncelleme yarıda kaldı ve geri dönüş yapılamadı: ${err.message}`,
      );
      await wp(place(site), ["maintenance-mode", "deactivate", "--skip-plugins", "--skip-themes"]).catch(() => undefined);
    }
    await pg.query("UPDATE wordpress_jobs SET state = 'failed', finished_at = NOW(), result = result || $2 WHERE id = $1", [job.id, JSON.stringify({ error: note })]);
  }
}

// --- güvenli güncelleme ---

const LIVE_STEP = "Canlı siteye geçiş";
const CORE_FILES = ["wp-admin", "wp-includes", "index.php", "license.txt", "readme.html", "wp-activate.php", "wp-blog-header.php", "wp-comments-post.php", "wp-config-sample.php", "wp-cron.php", "wp-links-opml.php", "wp-load.php", "wp-login.php", "wp-mail.php", "wp-settings.php", "wp-signup.php", "wp-trackback.php", "xmlrpc.php"];
const pluginPath = (file: string) => `wp-content/plugins/${file.includes("/") ? file.split("/")[0] : file}`;
export const touchedPaths = (request: UpdateRequest) => [...(request.core ? CORE_FILES : []), ...request.plugins.map(pluginPath), ...request.themes.map((slug) => `wp-content/themes/${slug}`)];

/** Yayında olmayan, dışarı bağlanamayan kopyayı kurar; `use` bitince her durumda kaldırır. */
async function withTestCopy<T>(site: WordPressSite, job: Job, dump: string, use: (test: Place, url: string) => Promise<T>): Promise<T> {
  const database = `sptest_${job.id.slice(0, 16)}`, password = generateDbPassword(), test: Place = { name: `test:${job.id}`, path: "public" };
  try {
    await ctl("test-open", site.domain_name, { path: site.path, id: job.id }, 1_800_000);
    await withMysql(async (db) => {
      await db.query(`CREATE DATABASE ${quoteIdent(database, "mysql")} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await db.query(`CREATE USER ${quoteIdent(database, "mysql")}@'localhost' IDENTIFIED BY ${quoteLiteral(password)}`);
      await db.query(`GRANT ALL PRIVILEGES ON ${quoteIdent(database, "mysql")}.* TO ${quoteIdent(database, "mysql")}@'localhost'`);
    });
    const { url } = await ctl<{ url: string }>("test-serve", test.name);
    await pointConfig(test, { name: database, user: database, password }, url);
    await ctl("load", test.name, { path: "public", from: site.domain_name, file: dump }, 1_800_000);
    await replaceUrls(test, site.inventory.url ?? `http://${site.domain_name}`, url);
    return await use(test, url);
  } finally {
    await ctl("test-close", test.name).catch(() => undefined);
    await dropTestDatabase(database).catch(() => undefined);
  }
}

const writeConfig = (at: Place, db: { name: string; user: string; password: string }, url: string, text: Record<string, string> = {}, raw: Record<string, string> = {}) =>
  script<true>(at, "config", [], { flags: ["--skip-wordpress"], data: { text: { DB_NAME: db.name, DB_USER: db.user, DB_PASSWORD: db.password, DB_HOST: "127.0.0.1", WP_HOME: url, WP_SITEURL: url, ...text }, raw } });

/** Kopyanın ayarını kendi veritabanına ve adresine çevirir; canlının anahtarlarıyla açılan oturumlar kopyada geçmez. */
async function pointConfig(at: Place, db: { name: string; user: string; password: string }, url: string): Promise<void> {
  await writeConfig(at, db, url, { WP_ENVIRONMENT_TYPE: "staging" }, { DISABLE_WP_CRON: "true", WP_DEBUG_DISPLAY: "false" });
  await ctl("guard", at.name, { path: at.path });
}

/** Serileştirilmiş veriyi bozmadan adresi değiştirir: http, https, protokolsüz ve JSON içinde kaçışlı yazımlar. */
export async function replaceUrls(at: Place, from: string, to: string): Promise<number> {
  const strip = (url: string) => url.replace(/^https?:/, "").replace(/\/+$/, "");
  const [old, next] = [strip(from), strip(to)];
  if (old === next && from.startsWith("https:") === to.startsWith("https:")) return 0;
  const scheme = /^https?:/.exec(to)![0];
  const escaped = (text: string) => text.replaceAll("/", "\\/");
  const pairs: Array<[string, string]> = [
    [`https:${old}`, `${scheme}${next}`], [`http:${old}`, `${scheme}${next}`], [old, next],
    [escaped(`https:${old}`), escaped(`${scheme}${next}`)], [escaped(`http:${old}`), escaped(`${scheme}${next}`)], [escaped(old), escaped(next)],
    [encodeURIComponent(`https:${old}`), encodeURIComponent(`${scheme}${next}`)], [encodeURIComponent(`http:${old}`), encodeURIComponent(`${scheme}${next}`)],
  ];
  let total = 0;
  for (const [a, b] of pairs) {
    if (a === b) continue;
    // guid değişmez: RSS okuyucular yazıyı yeni sanmasın (WordPress belgesi böyle ister).
    const out = await wp(at, ["search-replace", a, b, "--all-tables-with-prefix", "--precise", "--recurse-objects", "--skip-columns=guid", "--format=count", "--skip-plugins", "--skip-themes"], { timeout: 1800 });
    total += Number(out.trim().split("\n").pop()) || 0;
  }
  return total;
}

/** Sayfaların görüntüsü; tarayıcı kurulu değilse nedeni sonuca yazılır, "sorun yok" sayılmaz. */
async function shots(test: Place, job: Job, url: string, pages: Record<string, string>, stage: "once" | "sonra"): Promise<Map<string, Buffer> | null> {
  const wanted = Object.fromEntries(Object.entries(pages).filter(([name]) => !["rest", "login"].includes(name)).slice(0, 6));
  const out = await ctl<{ folder: string; files: string[] } | { unavailable: string }>("shots", test.name, { url, pages: wanted, stage }, 300_000);
  if ("unavailable" in out) {
    job.result.visual = out.unavailable;
    return null;
  }
  const found = new Map<string, Buffer>();
  for (const name of out.files) found.set(name, await fs.readFile(`${out.folder}/${name}.png`));
  return found;
}

/** Aynı anda iki deneme kopyası; toplu güncelleme sunucuyu ve diski doldurmasın. */
let copies = 0;
const waiting: Array<() => void> = [];
async function turn<T>(work: () => Promise<T>): Promise<T> {
  if (copies >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  else copies++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else copies--;
  }
}

export const safeUpdate = (pg: Pool, site: WordPressSite, request: UpdateRequest, job: Job, accepted = false): Promise<Outcome> => turn(() => updateNow(pg, site, request, job, accepted));

async function updateNow(pg: Pool, site: WordPressSite, request: UpdateRequest, job: Job, accepted: boolean): Promise<Outcome> {
  const live = place(site);
  if (isPublishPaused(site.domain_name)) throw new AppError(409, "Alan adının yayını durdurulmuş; güncellemenin sonucu ölçülemez.");
  const info = (await job.step("Sürümler denetleniyor", () => refresh(pg, site, true), (now) => (now.inventory.refreshed ? "wordpress.org yanıtladı" : "wordpress.org yanıtlamadı; bilinen son bilgi kullanıldı"))).inventory as Inventory;
  if (info.file_mods === false) throw new AppError(409, "Site dosya değişikliğine kapalı (DISALLOW_FILE_MODS). wp-config.php içinden açmadan güncellenemez.");
  const plugins = info.plugins.filter((plugin) => request.plugins.includes(plugin.file) && plugin.update);
  const themes = info.themes.filter((theme) => request.themes.includes(theme.slug) && theme.update);
  const blocked = [...plugins, ...themes].filter((item) => !item.package);
  if (blocked.length) throw new AppError(409, `Şu bileşenlerin güncelleme paketi yok (lisans gerekebilir): ${blocked.map((item) => item.name).join(", ")}`);
  const target: UpdateRequest = { core: request.core && Boolean(info.core_update), plugins: plugins.map((plugin) => plugin.file), themes: themes.map((theme) => theme.slug) };
  const paths = touchedPaths(target);
  if (!paths.length) {
    job.result.note = "Güncellenecek bir şey yok.";
    return "done";
  }
  job.result.planned = [
    ...(target.core ? [{ name: "WordPress", from: info.version, to: info.core_update }] : []),
    ...[...plugins, ...themes].map((item) => ({ name: item.name, from: item.version, to: item.update })),
  ];

  const dump = `${job.id}.sql`;
  await job.step("Yedek alınıyor", async () => {
    const [files, database] = await Promise.all([ctl<{ bytes: number }>("keep", site.domain_name, { path: site.path, id: job.id, items: paths }, 1_800_000), ctl<{ bytes: number }>("dump", site.domain_name, { path: site.path, file: dump, tables: null }, 1_800_000)]);
    return files.bytes + database.bytes;
  }, (bytes) => `${(bytes / 1e6).toFixed(1)} MB`);

  const origin = `${site.ssl_status ? "https" : "http"}://${site.domain_name}`;
  const base = new URL(info.url).pathname.replace(/\/$/, "");
  const pages = await script<Record<string, string>>(live, "pages");

  const problems = await withTestCopyStep(job, site, dump, async (test, url) => {
    const fetcher = localFetcher(url);
    const before = await job.step("Kopyanın şimdiki hâli ölçülüyor", () => probePages(fetcher, pages, url), (found) => `${Object.keys(found).length} sayfa`);
    const seen = await shots(test, job, url, pages, "once");
    await job.step("Kopya güncelleniyor", async () => {
      if (target.core) await wp(test, ["core", "update", `--version=${info.core_update}`], { network: true, timeout: 900 });
      if (target.plugins.length) await wp(test, ["plugin", "update", ...plugins.map((plugin) => plugin.slug)], { network: true, timeout: 900 });
      if (target.themes.length) await wp(test, ["theme", "update", ...target.themes], { network: true, timeout: 900 });
      if (target.core) await wp(test, ["core", "update-db"], { timeout: 900 });
    });
    const now = await job.step("Kopya yeni sürümle denetleniyor", async () => {
      const after = await probePages(fetcher, pages, url);
      const found = comparePages(before, after);
      const { lines } = await ctl<{ lines: string[] }>("test-errors", test.name);
      if (lines.length && !found.some((problem) => problem.level === "fail")) found.push({ page: "", level: "review", message: `PHP günlüğünde yeni hata: ${lines.at(-1)!.replace(/^\[[^\]]*\]\s*/, "").slice(0, 200)}` });
      // Güncelleme "başarılı" deyip sürümü değiştirmemiş olabilir.
      const state = await script<Inventory>(test, "inventory");
      for (const plugin of plugins) {
        const current = state.plugins.find((item) => item.file === plugin.file);
        if (!current || current.version === plugin.version) found.push({ page: "", level: "fail", message: `${plugin.name} güncellenemedi (${plugin.version} kaldı).` });
        else if (plugin.active && !current.active) found.push({ page: "", level: "fail", message: `${plugin.name} yeni sürümde etkin kalamadı.` });
      }
      if (seen) {
        const later = await shots(test, job, url, pages, "sonra");
        const differences: Record<string, number> = {};
        for (const [name, image] of seen) {
          const next = later?.get(name);
          if (!next) continue;
          const share = visualDifference(decodePng(image), decodePng(next));
          differences[pages[name]] = Math.round(share * 1000) / 10;
          if (share > 0.35) found.push({ page: pages[name], level: "review", message: `Sayfanın görünümü %${Math.round(share * 100)} değişti.` });
        }
        job.result.visual = differences;
      }
      return found;
    }, (found) => (found.length ? found.map((problem) => `${problem.page ? `${problem.page}: ` : ""}${problem.message}`).join("; ").slice(0, 600) : "sorun yok"));
    job.result.problems = now;
    if (now.some((problem) => problem.level === "fail")) return now;
    if (now.length && !accepted) return now;
    await job.step("Denenen dosyalar hazırlanıyor", () => ctl("copy", test.name, { path: "public", to: site.domain_name, to_path: site.path, only: paths, stage: job.id }, 1_800_000));
    return [];
  });
  if (problems.some((problem) => problem.level === "fail")) {
    await ctl("forget", site.domain_name, { ids: [job.id], path: site.path });
    job.result.error = "Yeni sürüm kopyada sorun çıkardı; canlı site değişmedi.";
    throw new AppError(409, job.result.error as string);
  }
  if (problems.length) {
    await ctl("forget", site.domain_name, { ids: [job.id], path: site.path });
    return "review";
  }

  const visitor = liveFetcher(site.domain_name, site.ssl_status);
  const livePages = Object.fromEntries(Object.entries(pages).map(([name, path]) => [name, base + path]));
  const before = await probePages(visitor, livePages, origin);
  try {
    await job.step(LIVE_STEP, async () => {
      // Yeni dosyalar hazırdır; geçiş yalnız yeniden adlandırmadır, bakım sayfası bir-iki saniye görünür.
      await ctl("swap", site.domain_name, { path: site.path, id: job.id, items: paths }, 600_000);
      if (target.core) await wp(live, ["core", "update-db"], { timeout: 900 });
      await wp(live, ["cache", "flush"]).catch(() => undefined);
    });
    const after = await job.step("Canlı site denetleniyor", () => probePages(visitor, livePages, origin));
    const broken = comparePages(before, after).filter((problem) => problem.level === "fail");
    if (broken.length) throw new AppError(502, broken.map((problem) => `${problem.page}: ${problem.message}`).join("; "));
  } catch (err) {
    await job.step("Eski sürüme dönülüyor", () => revertFiles(site, job.id), () => "Dosyalar geri kondu. Veritabanına dokunulmadı; güncelleme sırasında gelen sipariş ve yorumlar duruyor.");
    job.result.error = `Canlı site yeni sürümle açılmadı: ${(err as Error).message}`;
    await pg.query("UPDATE wordpress_jobs SET revertible = FALSE WHERE id = $1", [job.id]);
    return "rolled_back";
  }
  await pg.query("UPDATE wordpress_jobs SET revertible = TRUE WHERE id = $1", [job.id]);
  await pruneKept(pg, site);
  return "done";
}

async function withTestCopyStep(job: Job, site: WordPressSite, dump: string, use: (test: Place, url: string) => Promise<PageProblem[]>): Promise<PageProblem[]> {
  const opened = Date.now();
  return withTestCopy(site, job, dump, async (test, url) => {
    job.steps.push({ name: "Deneme kopyası açıldı", state: "done", at: new Date().toISOString(), detail: `${Math.round((Date.now() - opened) / 1000)} saniyede; e-posta ve dış bağlantı kapalı` });
    return use(test, url);
  });
}

export async function revertFiles(site: WordPressSite, id: string): Promise<void> {
  await ctl("restore", site.domain_name, { path: site.path, id }, 1_800_000);
  await wp(place(site), ["maintenance-mode", "deactivate", "--skip-plugins", "--skip-themes"]).catch(() => undefined);
  await wp(place(site), ["cache", "flush", "--skip-plugins", "--skip-themes"]).catch(() => undefined);
}

/** Son 5 güncellemenin geri dönüş dosyaları saklanır. */
async function pruneKept(pg: Pool, site: WordPressSite): Promise<void> {
  const { rows } = await pg.query<{ id: string }>("SELECT id FROM wordpress_jobs WHERE site_id = $1 AND revertible ORDER BY created_at DESC OFFSET 5", [site.id]);
  if (!rows.length) return;
  await ctl("forget", site.domain_name, { ids: rows.map((row) => row.id) });
  await pg.query("UPDATE wordpress_jobs SET revertible = FALSE WHERE id = ANY($1)", [rows.map((row) => row.id)]);
}

// --- klon ve staging ---

const STARTER = new Set(["index.html", ".well-known", "favicon.ico", "robots.txt"]);
export async function assertEmpty(domain: string): Promise<void> {
  const root = (await listDirectory(domain, "")).map((entry) => entry.name);
  const extra = root.includes("public") ? (await listDirectory(domain, "public")).filter((entry) => !STARTER.has(entry.name)) : [];
  if (extra.length) throw new AppError(409, `${domain} boş değil (${extra.slice(0, 3).map((entry) => entry.name).join(", ")}). Kopya yalnız boş bir siteye kurulur.`);
}
export async function preparePhp(pg: Pool, domain: { id: number; domain_name: string }, php: string): Promise<void> {
  await ensureIsolatedForPhp(pg, domain.id, domain.domain_name);
  await pg.query("UPDATE domains SET runtime_type = 'php', php_version = $2, proxy_port = NULL WHERE id = $1", [domain.id, php]);
  await republish(pg, domain.id);
}
/** Yarım kalan kopyayı kaldırır. Yalnız boş olduğu doğrulanmış hedefte çağrılır. */
export async function emptyClone(pg: Pool, domainId: number, domain: string): Promise<void> {
  await pg.query("DELETE FROM wordpress_sites WHERE domain_id = $1", [domainId]);
  await ctl("online", domain).catch(() => undefined);
  await deleteEntries(domain, ["public"]);
  await createEntry(domain, "public", true, "");
}

export async function cloneSite(pg: Pool, site: WordPressSite, target: { id: number; domain_name: string; ssl_status: boolean }, staging: boolean, job: Job, database: { name: string; user: string; password: string }): Promise<Outcome> {
  const to: Place = { name: target.domain_name, path: "public" };
  const dump = `${job.id}.sql`;
  const url = `${target.ssl_status ? "https" : "http"}://${target.domain_name}`;
  const from = (await refresh(pg, site)).inventory as Inventory;
  if (staging) await job.step("Kopyanın dışarı bağlantısı ve postası kapatılıyor", () => ctl<{ network_blocked: boolean }>("offline", target.domain_name), (state) => { job.result.network_blocked = state.network_blocked; return state.network_blocked ? "ağ ve posta kapalı" : "posta kapalı; bu sunucu ağ engelini desteklemiyor, yalnız WordPress düzeyinde engellendi"; });
  try {
    const marks = await job.step("Veritabanı alınıyor", async () => {
      const found = await script<{ tables: Marks }>(place(site), "marks", [], { timeout: 900 });
      await ctl("dump", site.domain_name, { path: site.path, file: dump, tables: null }, 1_800_000);
      return found.tables;
    }, (tables) => `${Object.keys(tables).length} tablo`);
    await job.step("Dosyalar kopyalanıyor", () => ctl("copy", site.domain_name, { path: site.path, to: target.domain_name, to_path: "public", clean: true }, 1_800_000));
    await job.step("Kopya kendi veritabanına bağlanıyor", async () => {
      await pointClone(to, database, url, staging);
      await ctl("load", target.domain_name, { path: "public", from: site.domain_name, file: dump }, 1_800_000);
    });
    await job.step("Adresler değiştiriliyor", () => replaceUrls(to, from.url, url), (count) => `${count} yer`);
    if (staging) await wp(to, ["option", "update", "blog_public", "0", "--skip-plugins", "--skip-themes"]);
    await wp(to, ["rewrite", "flush"]).catch(() => undefined);
    const [created] = await discover(pg, target);
    if (created) {
      await pg.query("UPDATE wordpress_sites SET staging_of = $2, clone_marks = $3 WHERE id = $1", [created.id, staging ? site.id : null, JSON.stringify({ at: new Date().toISOString(), tables: marks })]);
      await refresh(pg, created);
      job.result.site_id = created.id;
    }
    job.result.url = url;
    const probe = await job.step("Kopya açılıyor mu?", () => probePages(liveFetcher(target.domain_name, target.ssl_status), { home: "/", login: "/wp-login.php" }, url));
    const bad = Object.values(probe).find((page) => page.fatal || page.status === 0 || page.status >= 400);
    if (bad) throw new AppError(502, `Kopya açılmadı (${bad.path}: ${bad.fatal ?? bad.error ?? bad.status}).`);
    return "done";
  } finally {
    await ctl("forget", site.domain_name, { ids: [job.id], path: site.path }).catch(() => undefined);
  }
}

async function pointClone(at: Place, db: { name: string; user: string; password: string }, url: string, staging: boolean): Promise<void> {
  if (staging) return pointConfig(at, db, url);
  await writeConfig(at, db, url);
}

// --- staging'den canlıya ---

export const pushSchema = z.object({
  files: z.array(z.enum(["themes", "plugins", "uploads", "core"])).max(4).default([]),
  /** Ön eksiz tablo adları. */
  tables: z.array(z.string().regex(/^[A-Za-z0-9_$-]{1,64}$/)).max(500).default([]),
  /** Kopya alındıktan sonra canlıda değişmiş tabloların bilerek ezilmesi. */
  overwrite: z.array(z.string().max(64)).max(500).default([]),
});
export type PushRequest = z.infer<typeof pushSchema>;

/** Sipariş, müşteri, stok ve oturum tabloları kopyadan canlıya hiçbir koşulda yazılmaz. */
const NEVER = /^(users|usermeta|comments|commentmeta|wc_(order|customer|reserved|webhooks|download|product_meta_lookup|admin)|woocommerce_(order|sessions|payment|api|downloadable|log)|edd_(order|customer|transaction|payment)|actionscheduler_|gf_entry|frm_item|e_submissions|wpforms_(entr|payment)|cf7|db7_forms|give_|bookly_|amelia_)/i;
/** Sipariş ve form kayıtlarını da taşıyan tablolar: yalnız canlıda sipariş yoksa. */
const CONTENT = new Set(["posts", "postmeta"]);

export interface PushTable {
  name: string;
  rows: number;
  /** ok: canlıda değişmemiş. changed: canlıda kopyadan sonra değişmiş. protected: hiç yazılamaz. */
  state: "ok" | "changed" | "protected";
  note?: string;
}

export async function pushPlan(staging: WordPressSite, live: WordPressSite): Promise<PushTable[]> {
  if (!staging.clone_marks) throw new AppError(409, "Bu kopyanın ne zaman alındığı bilinmiyor; veritabanı aktarımı yapılamaz.");
  const [here, there] = await Promise.all([script<{ tables: Marks }>(place(staging), "marks", [], { timeout: 900 }), script<{ tables: Marks; orders_in_posts: number }>(place(live), "marks", [], { timeout: 900 })]);
  const origin = staging.clone_marks.tables;
  return Object.entries(here.tables).map(([name, mark]): PushTable => {
    const now = there.tables[name];
    if (NEVER.test(name)) return { name, rows: mark.rows, state: "protected", note: "Müşteri, sipariş veya form kaydı taşır." };
    if (CONTENT.has(name) && there.orders_in_posts > 0) return { name, rows: mark.rows, state: "protected", note: `Canlıda bu tabloda ${there.orders_in_posts} sipariş var.` };
    if (now && origin[name] && String(now.sum) !== String(origin[name].sum)) return { name, rows: mark.rows, state: "changed", note: `Kopya alındıktan sonra canlıda değişti (${origin[name].rows} yerine ${now.rows} kayıt).` };
    return { name, rows: mark.rows, state: "ok" };
  });
}

export async function pushToLive(pg: Pool, staging: WordPressSite, live: WordPressSite, request: PushRequest, job: Job): Promise<Outcome> {
  const prefix = (live.inventory as Inventory).prefix, stagingPrefix = (staging.inventory as Inventory).prefix;
  if (request.tables.length) {
    await job.step("Canlıdaki değişiklikler denetleniyor", async () => {
      const plan = new Map((await pushPlan(staging, live)).map((table) => [table.name, table]));
      for (const name of request.tables) {
        const table = plan.get(name);
        if (!table) throw new AppError(409, `${name} tablosu kopyada yok.`);
        if (table.state === "protected") throw new AppError(409, `${name} tablosu canlıya yazılamaz: ${table.note}`);
        if (table.state === "changed" && !request.overwrite.includes(name)) throw new AppError(409, `${name}: ${table.note} Ezilmesini ayrıca onaylamanız gerekir.`);
      }
      if (prefix !== stagingPrefix) throw new AppError(409, "Kopyanın tablo ön eki canlınınkinden farklı; veritabanı aktarılamaz.");
    });
  }
  const folders = request.files.flatMap((kind) => (kind === "core" ? CORE_FILES : [`wp-content/${kind}`]));
  const tables = request.tables.map((name) => prefix + name);
  await job.step("Canlının yedeği alınıyor", async () => {
    await ctl("keep", live.domain_name, { path: live.path, id: job.id, items: folders }, 1_800_000);
    if (tables.length) await ctl("dump", live.domain_name, { path: live.path, file: `${job.id}.sql`, tables }, 1_800_000);
  });
  const origin = `${live.ssl_status ? "https" : "http"}://${live.domain_name}`;
  const visitor = liveFetcher(live.domain_name, live.ssl_status);
  const base = new URL((live.inventory as Inventory).url).pathname.replace(/\/$/, "");
  // Yazılar bilerek değiştiriliyorsa tek tek yazı adreslerinin kaybolması beklenen sonuçtur; ana sayfa, mağaza ve giriş yine denetlenir.
  const fixed = (name: string) => !request.tables.includes("posts") || !/^(post|page|product)-/.test(name);
  const pages = Object.fromEntries(Object.entries(await script<Record<string, string>>(place(live), "pages")).filter(([name]) => fixed(name)).map(([name, path]) => [name, base + path]));
  const before = await probePages(visitor, pages, origin);
  try {
    if (folders.length) await job.step("Dosyalar hazırlanıyor", () => ctl("copy", staging.domain_name, { path: staging.path, to: live.domain_name, to_path: live.path, only: folders, stage: job.id, skip: ["wp-content/mu-plugins/sp-offline.php"] }, 1_800_000));
    await job.step(LIVE_STEP, async () => {
      if (folders.length) await ctl("swap", live.domain_name, { path: live.path, id: job.id, items: folders }, 600_000);
      if (tables.length) {
        await ctl("dump", staging.domain_name, { path: staging.path, file: `${job.id}-kopya.sql`, tables }, 1_800_000);
        await ctl("load", live.domain_name, { path: live.path, from: staging.domain_name, file: `${job.id}-kopya.sql` }, 1_800_000);
        await replaceUrlsIn(place(live), (staging.inventory as Inventory).url, (live.inventory as Inventory).url, tables);
        // Kopyaya özel ayar canlıya taşınmaz.
        if (request.tables.includes("options")) {
          await wp(place(live), ["option", "update", "blog_public", (live.inventory as Inventory).public ? "1" : "0", "--skip-plugins", "--skip-themes"]);
          await wp(place(live), ["option", "delete", "sp_blocked_mail", "--skip-plugins", "--skip-themes"]).catch(() => undefined);
        }
      }
      await wp(place(live), ["cache", "flush"]).catch(() => undefined);
    });
    const after = await job.step("Canlı site denetleniyor", () => probePages(visitor, pages, origin));
    const broken = comparePages(before, after).filter((problem) => problem.level === "fail");
    if (broken.length) throw new AppError(502, broken.map((problem) => `${problem.page}: ${problem.message}`).join("; "));
  } catch (err) {
    await job.step("Canlı eski hâline döndürülüyor", () => revertPush(live, job.id, tables.length > 0));
    job.result.error = `Aktarım geri alındı: ${(err as Error).message}`;
    return "rolled_back";
  } finally {
    await ctl("forget", staging.domain_name, { ids: [job.id] }).catch(() => undefined);
  }
  await pg.query("UPDATE wordpress_jobs SET revertible = TRUE WHERE id = $1", [job.id]);
  await pruneKept(pg, live);
  return "done";
}

async function revertPush(live: WordPressSite, id: string, database: boolean): Promise<void> {
  await revertFiles(live, id);
  if (database) await ctl("load", live.domain_name, { path: live.path, file: `${id}.sql` }, 1_800_000);
}

async function replaceUrlsIn(at: Place, from: string, to: string, tables: string[]): Promise<void> {
  const strip = (url: string) => url.replace(/^https?:/, "").replace(/\/+$/, "");
  const [old, next] = [strip(from), strip(to)], scheme = /^https?:/.exec(to)![0];
  const escaped = (text: string) => text.replaceAll("/", "\\/");
  for (const [a, b] of [[`https:${old}`, scheme + next], [`http:${old}`, scheme + next], [old, next], [escaped(`https:${old}`), escaped(scheme + next)], [escaped(`http:${old}`), escaped(scheme + next)], [escaped(old), escaped(next)]]) {
    await wp(at, ["search-replace", a, b, ...tables, "--precise", "--recurse-objects", "--skip-columns=guid", "--format=count", "--skip-plugins", "--skip-themes"], { timeout: 1800 });
  }
}

/** Kullanıcının istediği geri dönüş. Veritabanı ancak ayrıca istenirse ve yazılan yeni veri gösterildikten sonra döner. */
export async function revertJob(pg: Pool, site: WordPressSite, previous: JobRow, database: boolean, job: Job): Promise<Outcome> {
  await job.step("Dosyalar eski sürüme döndürülüyor", () => revertFiles(site, previous.id));
  if (database) await job.step("Veritabanı eski hâline döndürülüyor", () => ctl("load", site.domain_name, { path: site.path, file: `${previous.id}.sql` }, 1_800_000));
  else job.result.note = "Veritabanı olduğu gibi bırakıldı; o günden beri gelen sipariş, yorum ve yazılar duruyor.";
  await pg.query("UPDATE wordpress_jobs SET revertible = FALSE WHERE id = $1", [previous.id]);
  await ctl("forget", site.domain_name, { ids: [previous.id] });
  return "done";
}

// --- giriş ve bakım ---

export async function loginLink(site: WordPressSite, adminId: number): Promise<{ url: string; login: string }> {
  if (site.unsupported) throw new AppError(409, unsupportedReason(site.unsupported)!);
  const key = crypto.randomBytes(32).toString("hex"), name = `sp-giris-${crypto.randomBytes(16).toString("hex")}.php`;
  const until = Math.floor(Date.now() / 1000) + 60;
  const { url, login } = await script<{ url: string; login: string }>(place(site), "login", [String(adminId), crypto.createHash("sha256").update(key).digest("hex"), String(until), name]);
  setTimeout(() => void ctl("sweep", site.domain_name, { path: site.path }).catch(() => undefined), 90_000).unref();
  return { url: `${url}?k=${key}`, login };
}

export async function setMaintenance(site: WordPressSite, on: boolean): Promise<void> {
  // "Zaten açık/kapalı" hatası istenen durumun kendisidir.
  await wp(place(site), ["maintenance-mode", on ? "activate" : "deactivate", ...(on ? ["--force"] : []), "--skip-plugins", "--skip-themes"]).catch((err: Error) => {
    if (!/already|zaten/i.test(err.message)) throw err;
  });
}

export async function togglePlugin(site: WordPressSite, slug: string, active: boolean): Promise<void> {
  if (active) {
    await wp(place(site), ["plugin", "activate", slug]);
    return;
  }
  // Siteyi düşüren eklenti WP-CLI'ı da düşürür; o zaman eklenti yüklenmeden kapatılır.
  await wp(place(site), ["plugin", "deactivate", slug]).catch(() => wp(place(site), ["plugin", "deactivate", slug, `--skip-plugins=${slug}`]));
}
export const removePlugin = (site: WordPressSite, slug: string) => wp(place(site), ["plugin", "uninstall", slug, "--deactivate"]);
export const removeTheme = (site: WordPressSite, slug: string) => wp(place(site), ["theme", "delete", slug]);
export const activateTheme = (site: WordPressSite, slug: string) => wp(place(site), ["theme", "activate", slug]);

// --- otomatik güncelleme ---

/** Politikanın bugün izin verdiği güncellemeler. */
export function dueUpdates(site: WordPressSite): UpdateRequest {
  const info = site.inventory as Inventory, policy = site.auto_update;
  const allowed = (key: string) => !policy.exclude.includes(key);
  const branch = (version: string) => version.split(".").slice(0, 2).join(".");
  return {
    core: Boolean(info.core_update) && allowed("core") && (policy.core === "all" || (policy.core === "minor" && branch(info.core_update!) === branch(info.version))),
    plugins: policy.plugins ? (info.plugins ?? []).filter((plugin) => plugin.update && plugin.package && allowed(plugin.file)).map((plugin) => plugin.file) : [],
    themes: policy.themes ? (info.themes ?? []).filter((theme) => theme.update && theme.package && allowed(theme.slug)).map((theme) => theme.slug) : [],
  };
}

export function everyUpdate(site: WordPressSite): UpdateRequest {
  return dueUpdates({ ...site, auto_update: { core: "all", plugins: true, themes: true, exclude: [] } });
}
export const queueUpdate = (pg: Pool, site: WordPressSite, request: UpdateRequest, userId: number | null, onError: (err: unknown) => void) =>
  startJob(pg, site, "update", request, userId, (job) => safeUpdate(pg, site, request, job), onError);
export const browser = (command: "browser-status" | "browser-install" | "browser-remove") => ctl<{ installed: boolean; bytes: number }>(command, "-", {}, 1_260_000);

/** Geri dönüş dosyaları 14 gün saklanır. */
async function pruneOld(pg: Pool): Promise<void> {
  const { rows } = await pg.query<{ id: string; domain_name: string }>("SELECT j.id, d.domain_name FROM wordpress_jobs j JOIN wordpress_sites w ON w.id = j.site_id JOIN domains d ON d.id = w.domain_id WHERE j.revertible AND j.created_at < NOW() - INTERVAL '14 days'");
  for (const row of rows) {
    await ctl("forget", row.domain_name, { ids: [row.id] });
    await pg.query("UPDATE wordpress_jobs SET revertible = FALSE WHERE id = $1", [row.id]);
  }
}

/** Günde bir, sunucunun gece saatinde (02–05), siteler sırayla. */
export async function autoUpdateRound(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  const sites = await wordpressSites(pg, "w.unsupported IS NULL AND (w.auto_update->>'core' IN ('minor', 'all') OR w.auto_update->>'plugins' = 'true' OR w.auto_update->>'themes' = 'true') AND (w.auto_checked_at IS NULL OR w.auto_checked_at < NOW() - INTERVAL '20 hours')", []);
  for (const site of sites) {
    await pg.query("UPDATE wordpress_sites SET auto_checked_at = NOW() WHERE id = $1", [site.id]);
    try {
      const fresh = await refresh(pg, site, true);
      const due = dueUpdates(fresh);
      if (!due.core && !due.plugins.length && !due.themes.length) continue;
      const id = await startJob(pg, fresh, "update", { ...due, automatic: true }, null, (job) => safeUpdate(pg, fresh, due, job), onError);
      for (let i = 0; i < 720; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5_000).unref());
        const { rows } = await pg.query<{ state: string }>("SELECT state FROM wordpress_jobs WHERE id = $1", [id]);
        if (rows[0]?.state !== "running") break;
      }
    } catch (err) {
      onError(err);
    }
  }
}

export function startWordPressCenter(pg: Pool, onError: (err: unknown) => void): void {
  void recoverJobs(pg, onError).catch(onError);
  let busy = false;
  setInterval(() => {
    // Güvenlik duvarı kuralları başka bir araçla silinmişse kopyaların ağ engeli geri konur.
    void ctl("offline-sync", "-").catch(onError);
    void pruneOld(pg).catch(onError);
    const hour = new Date().getHours();
    if (busy || hour < 2 || hour >= 5) return;
    busy = true;
    void autoUpdateRound(pg, onError).catch(onError).finally(() => (busy = false));
  }, 600_000).unref();
}
