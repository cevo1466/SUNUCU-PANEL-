import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import { domainConfPath, isNginxDeployed, isPublishPaused } from "./domain.js";
import { prepareNode } from "./node-publishing.js";
import { ensureIsolatedForPhp, releaseSharedPool } from "./isolation.js";
import { applyNginxConfig } from "./nginx-apply.js";
import { buildVhostConfig, customCertIsLive, httpsIsLive, renderVhostConfig } from "./nginxTemplate.js";
import { discoverPhpVersions, readRuntime, type DomainRuntime, type RuntimeType } from "./runtime.js";
import { isIsolated, phpSocket } from "./site-user.js";
import { parseWebSettings, type AliasRow } from "./web-settings.js";

/**
 * Alan adının uygulamaya geçişi ve geri dönüşü.
 *
 * Uygulama yalnız çalışma tipini, PHP sürümünü ve vekil portunu değiştirir;
 * saklanan ve geri yüklenen de yalnız bunlardır. Site klasörü, SSL ve yalıtım
 * domainin kendi kaydında durur: bağlantı sürerken değiştirildilerse yeni
 * hâlleriyle kalırlar.
 */

const LIVE_CONF_DIR = "/etc/nginx/conf.d";
type Queryable = Pick<Pool | PoolClient, "query">;

export class PublishError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Arayüz bu kodu görünce yöneticiye önceki ayarı sorar. */
    public code?: "previous_unknown",
  ) {
    super(message);
  }
}

/** Uygulama bağlanmadan önceki yayın ayarı. */
export interface PreviousRuntime {
  runtime_type: Exclude<RuntimeType, "app">;
  php_version: string | null;
  proxy_port: number | null;
  /**
   * Yayındaki Nginx dosyası panelin üreteceğinden farklıysa (elle düzenlenmişse)
   * dosyanın kendisi. SSL veya yalıtım bu arada değişmediyse aynen geri konur.
   */
  vhost?: { content: string; https: boolean; custom_cert: boolean; php_socket: string | null } | null;
}
export type RuntimeSelection = Pick<PreviousRuntime, "runtime_type" | "php_version" | "proxy_port">;

interface DomainRow {
  id: number;
  domain_name: string;
  directory_path: string;
  runtime_type: RuntimeType;
  php_version: string | null;
  proxy_port: number | null;
  previous_runtime: PreviousRuntime | null;
  web_settings: unknown;
  aliases: AliasRow[];
}
/** Uygulamaya bağlı olmayan site. */
type SiteRow = DomainRow & RuntimeSelection;
/** Site ayarları ve ek adlar uygulama bağlanıp ayrılınca da domainde kalır. */
const siteExtras = (row: DomainRow) => ({ web: parseWebSettings(row.web_settings), aliases: row.aliases ?? [] });
const ROW = `id, domain_name, directory_path, runtime_type, php_version, proxy_port, previous_runtime, web_settings,
  (SELECT COALESCE(json_agg(json_build_object('name', x.name, 'kind', x.kind) ORDER BY x.name), '[]') FROM domain_aliases x WHERE x.domain_id = domains.id) AS aliases`;
const isSite = (row: DomainRow): row is SiteRow => row.runtime_type !== "app";

export const liveConf = (name: string) => {
  try {
    return fsSync.readFileSync(path.join(LIVE_CONF_DIR, `${name}.conf`), "utf8");
  } catch {
    return null;
  }
};
const servesApp = (conf: string) =>
  /^[^#\n]*(proxy_pass\s+http:\/\/unix:\/var\/www\/vhosts\/_apps\/|proxy_ssl_certificate\s+\/etc\/nginx\/conf\.d\/\.node-)/m.test(conf);

async function lockDomain(db: Queryable, id: number): Promise<DomainRow | null> {
  const { rows } = await db.query<DomainRow>(
    `SELECT ${ROW} FROM domains WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0] ?? null;
}

async function applyRuntime(row: { domain_name: string; directory_path: string }, runtime: DomainRuntime, vhost?: string): Promise<void> {
  await renderVhostConfig(row.domain_name, row.directory_path, runtime);
  if (vhost !== undefined) await fs.writeFile(domainConfPath(row.domain_name), vhost, "utf8");
  const { applied, error } = await applyNginxConfig(row.domain_name);
  if (!applied) throw new PublishError(500, `Alan adının Nginx ayarı uygulanamadı: ${error}`);
  // Yalıtılmamış PHP sitesi uygulamadayken ortak havuzun yetkisi düşmüş olabilir;
  // yetki, yayındaki ayara bakılarak kurulur.
  if (runtime.runtime_type === "php" && !isIsolated(row.domain_name)) await releaseSharedPool();
}

/** Alan adının Nginx ayarını veritabanındaki çalışma tipine göre yeniden yazar. */
export async function republish(db: Queryable, domainId: number): Promise<void> {
  const { rows } = await db.query<{ domain_name: string; directory_path: string }>(
    "SELECT domain_name, directory_path FROM domains WHERE id = $1",
    [domainId],
  );
  if (rows[0]) await applyRuntime(rows[0], await readRuntime(db, domainId));
}

/** Yayındaki dosya panelin bu ayar için üreteceğiyle aynı mı? */
async function rendersAs(row: SiteRow, live: string): Promise<boolean> {
  const { runtime_type, php_version, proxy_port } = row;
  return (await buildVhostConfig(row.domain_name, row.directory_path, { runtime_type, php_version, proxy_port, ...siteExtras(row) })).content === live;
}

/** Uygulamadan önceki ayarı ve varsa elle yapılmış Nginx düzenlemesini okur. */
async function capture(row: SiteRow): Promise<PreviousRuntime> {
  const { runtime_type, php_version, proxy_port, domain_name: name } = row;
  const previous: PreviousRuntime = { runtime_type, php_version, proxy_port };
  const live = liveConf(name);
  // Yarıda kalmış bir geçişte yayındaki dosya zaten uygulamanın olabilir.
  if (live === null || servesApp(live)) return previous;
  if (!(await rendersAs(row, live))) {
    previous.vhost = { content: live, https: httpsIsLive(name), custom_cert: customCertIsLive(name), php_socket: phpSocket(name) };
  }
  return previous;
}

/** Elle düzenlenmiş Nginx dosyası bugünkü SSL ve yalıtım durumuna hâlâ uyuyor mu? */
function vhostStillFits(name: string, vhost: NonNullable<PreviousRuntime["vhost"]>): boolean {
  return vhost.https === httpsIsLive(name) && vhost.custom_cert === customCertIsLive(name) && vhost.php_socket === phpSocket(name);
}

/** Alan adını uygulamaya çevirir; önceki yayın ayarı domain kaydında saklanır. */
async function attach(db: Queryable, domainId: number): Promise<void> {
  const row = await lockDomain(db, domainId);
  if (!row) return;
  if (isPublishPaused(row.domain_name)) throw new PublishError(409, "Alan adının yayını durdurulmuş. Önce yayını devam ettirin.");
  if (isSite(row)) {
    const previous = await capture(row);
    await db.query("UPDATE domains SET runtime_type = 'app', php_version = NULL, proxy_port = NULL, previous_runtime = $2 WHERE id = $1", [
      domainId,
      JSON.stringify(previous),
    ]);
  }
  // Uygulama başka sunucudaysa önce orası siteyi sunmaya hazırlanır.
  await prepareNode(db, domainId);
  await applyRuntime(row, await readRuntime(db, domainId));
}

/** Alan adını uygulamadan ayırır ve önceki yayın ayarını geri yükler. */
async function detach(pg: Pool, db: Queryable, domainId: number, selection?: RuntimeSelection): Promise<void> {
  const row = await lockDomain(db, domainId);
  if (!row || row.runtime_type !== "app") return;
  if (isPublishPaused(row.domain_name)) {
    throw new PublishError(409, "Alan adının yayını durdurulmuş. Uygulamadan ayırmak için önce yayını devam ettirin.");
  }
  // Elle seçim yalnız kayıt yokken geçerlidir: bilinen ayar sessizce ezilmez.
  const target: PreviousRuntime | undefined = row.previous_runtime ?? selection;
  if (!target) {
    throw new PublishError(
      409,
      `${row.domain_name} uygulamaya bağlanmadan önce nasıl yayınlandığı kayıtlı değil. Sitenin nasıl açılacağını seçin.`,
      "previous_unknown",
    );
  }
  const { runtime_type, php_version, proxy_port } = target;
  // Elle PHP seçilen site, panelden PHP'ye geçen her site gibi kendi
  // kullanıcısına alınır. Eski kopyası ortak havuzu kullanıyorsa dokunulmaz.
  if (!row.previous_runtime && runtime_type === "php" && !lastSiteConf(row.domain_name)?.shared_php) {
    await ensureIsolatedForPhp(pg, domainId, row.domain_name);
  }
  await db.query("UPDATE domains SET runtime_type = $2, php_version = $3, proxy_port = $4, previous_runtime = NULL WHERE id = $1", [
    domainId,
    runtime_type,
    php_version,
    proxy_port,
  ]);
  const vhost = target.vhost && vhostStillFits(row.domain_name, target.vhost) ? target.vhost.content : undefined;
  await applyRuntime(row, { runtime_type, php_version, proxy_port, ...siteExtras(row) }, vhost);
}

interface Switch {
  attach(domainId: number): Promise<void>;
  detach(domainId: number, selection?: RuntimeSelection): Promise<void>;
}

/**
 * Yayın değişikliklerini tek veritabanı işlemi içinde yapar. Herhangi bir adım
 * başarısız olursa kayıt geri alınır ve o ana kadar Nginx'e yazılmış alan adları
 * da eski dosyalarıyla yeniden yayınlanır: ikisi hep aynı şeyi söyler.
 */
export async function switchPublishing(pg: Pool, run: (db: PoolClient, change: Switch) => Promise<void>): Promise<void> {
  const client = await pg.connect();
  const before = new Map<number, { name: string; conf: string | null }>();
  const remember = async (id: number) => {
    if (before.has(id)) return;
    const { rows } = await client.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE id = $1", [id]);
    if (rows[0]) before.set(id, { name: rows[0].domain_name, conf: liveConf(rows[0].domain_name) });
  };
  try {
    await client.query("BEGIN");
    await run(client, {
      attach: async (id) => {
        await remember(id);
        await attach(client, id);
      },
      detach: async (id, selection) => {
        await remember(id);
        await detach(pg, client, id, selection);
      },
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const broken: string[] = [];
    for (const [id, { name, conf }] of before) {
      if (liveConf(name) === conf) continue;
      await restoreConf(pg, id, conf ?? undefined).catch((cause: Error) => broken.push(`${name}: ${cause.message}`));
    }
    if (broken.length) {
      throw new PublishError(500, `${(err as Error).message} Eski Nginx ayarı da geri yüklenemedi (${broken.join("; ")}).`);
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function restoreConf(pg: Pool, domainId: number, conf?: string): Promise<void> {
  const { rows } = await pg.query<{ domain_name: string; directory_path: string }>(
    "SELECT domain_name, directory_path FROM domains WHERE id = $1",
    [domainId],
  );
  if (rows[0]) await applyRuntime(rows[0], await readRuntime(pg, domainId), conf);
}

/** Uygulama yayına girince alan adını ona çevirir. O ana kadar site eski içeriğini gösterir. */
export const publishDomain = (pg: Pool, domainId: number): Promise<void> => switchPublishing(pg, (_db, change) => change.attach(domainId));

/**
 * Uygulamadan önce yayında olan Nginx dosyasının deploy-vhost.sh'in bıraktığı
 * kopyası. Önceki ayar kayıtlı değilse öneri olarak gösterilir, kendiliğinden
 * uygulanmaz.
 */
function lastSiteConf(name: string): { conf: string; saved_at: string; shared_php: boolean } | null {
  let copies: Array<{ file: string; at: number }>;
  try {
    copies = fsSync
      .readdirSync(LIVE_CONF_DIR)
      .flatMap((file) => {
        const at = file.startsWith(`${name}.conf.bak.`) ? Number(file.slice(name.length + 10)) : NaN;
        return Number.isInteger(at) ? [{ file, at }] : [];
      })
      .sort((a, b) => b.at - a.at);
  } catch {
    return null;
  }
  for (const { file, at } of copies) {
    try {
      const conf = fsSync.readFileSync(path.join(LIVE_CONF_DIR, file), "utf8");
      if (servesApp(conf)) continue;
      return { conf, saved_at: new Date(at * 1000).toISOString(), shared_php: /^[^#\n]*fastcgi_pass\s+[0-9.]+:9000;/m.test(conf) };
    } catch {
      /* okunamayan kopya atlanır */
    }
  }
  return null;
}

/** Panelin yazdığı Nginx dosyasındaki çalışma tipi. */
export function runtimeOf(conf: string, phpVersion: string | null): RuntimeSelection {
  if (phpVersion && /^[^#\n]*fastcgi_pass\s/m.test(conf)) return { runtime_type: "php", php_version: phpVersion, proxy_port: null };
  const port = /^[^#\n]*proxy_pass\s+http:\/\/[0-9.]+:(\d+)/m.exec(conf);
  if (port) return { runtime_type: "proxy", php_version: null, proxy_port: Number(port[1]) };
  return { runtime_type: "static", php_version: null, proxy_port: null };
}

export interface PublishPreview {
  domain_id: number;
  domain_name: string;
  document_root: string;
  runtime_type: RuntimeType;
  https: boolean;
  isolated: boolean;
  published: boolean;
  paused: boolean;
  /** Yayındaki Nginx dosyası elle değiştirilmiş. Uygulama bağlıyken bu düzenleme etkin olmaz. */
  custom_vhost: boolean;
  /** Uygulama ayrılınca dönülecek ayar; uygulamaya bağlı değilse bugünkü ayar. */
  previous: RuntimeSelection | null;
  /** Uygulamaya bağlı, ama önceki ayar kayıtlı değil: yönetici seçmeli. */
  previous_unknown: boolean;
  suggestion: (RuntimeSelection & { saved_at: string }) | null;
}

/** Bağlamadan veya ayırmadan önce ne olacağını gösterir; hiçbir şeyi değiştirmez. */
export async function publishPreview(pg: Pool, domainId: number): Promise<PublishPreview | null> {
  const { rows } = await pg.query<DomainRow>(
    `SELECT ${ROW} FROM domains WHERE id = $1`,
    [domainId],
  );
  const row = rows[0];
  if (!row) return null;
  const name = row.domain_name;
  const source = isSite(row) ? row : row.previous_runtime;
  const live = liveConf(name);
  const unknown = source === null;
  const copy = unknown ? lastSiteConf(name) : null;
  return {
    domain_id: row.id,
    domain_name: name,
    document_root: row.directory_path,
    runtime_type: row.runtime_type,
    https: httpsIsLive(name),
    isolated: isIsolated(name),
    published: isNginxDeployed(name),
    paused: isPublishPaused(name),
    custom_vhost: isSite(row) ? live !== null && !(await rendersAs(row, live)) : Boolean(row.previous_runtime?.vhost),
    previous: source && { runtime_type: source.runtime_type, php_version: source.php_version, proxy_port: source.proxy_port },
    previous_unknown: unknown,
    suggestion: copy && { ...runtimeOf(copy.conf, (await discoverPhpVersions()).at(-1) ?? null), saved_at: copy.saved_at },
  };
}
