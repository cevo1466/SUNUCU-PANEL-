import fsSync from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { z } from "zod";
import { withAccountLock } from "./databases.js";
import { domainRootPath, isNginxDeployed, isPublishPaused } from "./domain.js";
import { ensureIsolatedForPhp, isWorse, probe, probeUntilSettled, releaseSharedPool, usesSharedPhp } from "./isolation.js";
import { applyNginxConfig } from "./nginx-apply.js";
import { renderVhostConfig } from "./nginxTemplate.js";
import { runRoot } from "./root.js";
import { discoverPhpVersions, readRuntime, type RuntimeType } from "./runtime.js";
import { DEFAULT_PHP, isIsolated, setSitePhp, sitePhpVersion, siteUserCtl } from "./site-user.js";
import { listDirectory } from "./site-files.js";
import { parseWebSettings, phpLines, redirectLoop, webSettingsSchema, type WebSettings } from "./web-settings.js";

export class WebHostingError extends Error {
  constructor(
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}

/** Resmî destek tarihleri — https://www.php.net/supported-versions.php (2026-12-29'da bakıldı). */
export const PHP_SUPPORT: Record<string, { bugfix: string; security: string }> = {
  "8.3": { bugfix: "2025-12-31", security: "2027-12-31" },
  "8.4": { bugfix: "2026-12-31", security: "2028-12-31" },
  "8.5": { bugfix: "2027-12-31", security: "2029-12-31" },
};

export interface PhpVersionInfo {
  id: string;
  name: string;
  full: string;
  enabled: boolean;
  sites: string[];
  builtin: string[];
  extensions: Array<{ name: string; installed: boolean; enabled: boolean; locked: boolean; needs: string[]; needed_by: string[] }>;
}
export const phpStatus = async () => JSON.parse(await runRoot(["php-ctl.py", "status"])) as { default: string; versions: PhpVersionInfo[] };

interface Site {
  id: number;
  user_id: number;
  domain_name: string;
  directory_path: string;
  runtime_type: RuntimeType;
  php_version: string | null;
  proxy_port: number | null;
  previous_runtime: unknown;
  web_settings: unknown;
}
export async function readSite(pg: Pool, id: number): Promise<Site> {
  const { rows } = await pg.query<Site>(
    "SELECT id, user_id, domain_name, directory_path, runtime_type, php_version, proxy_port, previous_runtime, web_settings FROM domains WHERE id = $1",
    [id],
  );
  if (!rows[0]) throw new WebHostingError("Domain bulunamadı.", 404);
  return rows[0];
}

export interface PhpLimits {
  /** Paketin varsayılan sürümü; site kendi seçimini yapmadıysa bu gelir. */
  version: string | null;
  memory_mb: number | null;
  workers: number | null;
}
export async function phpLimits(pg: Pool, userId: number): Promise<PhpLimits> {
  const { rows } = await pg.query<PhpLimits>(
    `SELECT p.php_version AS version, p.php_memory_mb AS memory_mb, p.php_workers AS workers
       FROM users u JOIN hosting_plans p ON p.id = u.plan_id WHERE u.id = $1`,
    [userId],
  );
  return rows[0] ?? { version: null, memory_mb: null, workers: null };
}

/** Yeni PHP sitesinin sürümü: paketin varsayılanı kuruluysa o, yoksa panelin varsayılanı. */
export async function defaultPhp(pg: Pool, userId: number): Promise<string> {
  const [{ version }, installed] = await Promise.all([phpLimits(pg, userId), discoverPhpVersions()]);
  return version && installed.includes(version) ? version : DEFAULT_PHP;
}

export interface SiteChange {
  runtime?: { runtime_type: Exclude<RuntimeType, "app">; php_version: string | null; proxy_port: number | null };
  web?: Partial<z.input<typeof webSettingsSchema>>;
  /** Domain klasörüne göre site klasörü. */
  document_root?: string;
}
export interface SiteChangeResult {
  applied: boolean;
  /** Site henüz yayında değil: ayar kaydedildi, ilk yayında uygulanır. */
  pending: boolean;
  before: number | null;
  after: number | null;
  warning: string | null;
}

/**
 * Site ayarını tek işlemde değiştirir: dener, yayına alır, siteyi önce ve sonra
 * ölçer. Site kötüleşirse PHP, Apache, Nginx ve kayıt birlikte eski hâline döner.
 */
export function changeSite(pg: Pool, id: number, change: SiteChange, options: { admin: boolean }): Promise<SiteChangeResult> {
  return withAccountLock(`site:${id}`, () => apply(pg, id, change, options));
}

async function apply(pg: Pool, id: number, change: SiteChange, { admin }: { admin: boolean }): Promise<SiteChangeResult> {
  const site = await readSite(pg, id);
  const name = site.domain_name;
  if (isPublishPaused(name)) throw new WebHostingError("Yayın durdurulmuş. Önce yayını devam ettirin.");
  const parsed = webSettingsSchema.safeParse({ ...parseWebSettings(site.web_settings), ...change.web });
  if (!parsed.success) throw new WebHostingError(parsed.error.issues.map((issue) => issue.message).join(" "), 400);
  const web = parsed.data;
  if (site.runtime_type === "app" && !change.runtime && (change.document_root || change.web?.engine || change.web?.php)) {
    throw new WebHostingError("Bu alan adını şu an bir uygulama sunuyor. PHP, Apache ve klasör ayarı uygulama ayrıldıktan sonra değiştirilir.");
  }
  const next = change.runtime ?? { runtime_type: site.runtime_type, php_version: site.php_version, proxy_port: site.proxy_port };
  const php = next.runtime_type === "php";
  if (web.engine === "apache" && !php && change.web?.engine === "apache") throw new WebHostingError("Apache yalnız PHP sitelerinde kullanılır.", 400);

  const { rows: aliases } = await pg.query<{ name: string }>("SELECT name FROM domain_aliases WHERE domain_id = $1 AND kind = 'alias'", [id]);
  const loop = redirectLoop(web.redirects, [name, `www.${name}`, ...aliases.map((alias) => alias.name)]);
  if (loop) throw new WebHostingError(`Bu yönlendirmeler birbirini döndürüyor: ${loop}`, 400);
  if (web.error_pages && Object.values(web.error_pages).some((page) => page.endsWith(".php")) && !php) {
    throw new WebHostingError("PHP hata sayfası yalnız PHP sitesinde kullanılır.", 400);
  }

  const limits = await phpLimits(pg, site.user_id);
  if (!admin && php) {
    if (limits.memory_mb && (web.php.memory_mb ?? 128) > limits.memory_mb) throw new WebHostingError(`Paketiniz PHP'ye en çok ${limits.memory_mb} MB bellek veriyor.`);
    if (limits.workers && (web.php.workers ?? 4) > limits.workers) throw new WebHostingError(`Paketiniz aynı anda en çok ${limits.workers} PHP işlemine izin veriyor.`);
  }

  let directory = site.directory_path;
  if (change.document_root !== undefined) {
    directory = path.join(domainRootPath(name), change.document_root);
    // Klasör sitenin kendi kullanıcısıyla aranır; dışarı çıkan bağ kabul edilmez.
    const found = await listDirectory(name, change.document_root).then(() => true, () => false);
    if (!found) throw new WebHostingError(`Klasör bulunamadı: ${change.document_root}. Önce dosya yöneticisinde açın.`, 400);
  }

  const wantedVersion = php ? (next.php_version ?? sitePhpVersion(name)) : null;
  const installed = php ? await discoverPhpVersions() : [];
  const changedVersion = php && (change.runtime !== undefined || change.web?.php !== undefined);
  if (changedVersion && !installed.includes(wantedVersion!)) {
    throw new WebHostingError(`PHP ${wantedVersion} bu sunucuda kurulu değil. Kurulu sürümler: ${installed.join(", ") || "yok"}.`, 400);
  }

  const live = isNginxDeployed(name);
  const before = live ? await probe(name) : null;
  if (php && !isIsolated(name)) {
    await ensureIsolatedForPhp(pg, id, name);
    if (!isIsolated(name) && (wantedVersion !== DEFAULT_PHP || phpLines(web.php).length || web.engine === "apache")) {
      throw new WebHostingError("Bu site hâlâ ortak PHP kullanıcısıyla çalışıyor. PHP sürümü ve ayarları için önce Site güvenliği bölümünden siteyi kendi kullanıcısına geçirin.");
    }
  }

  const undo: Array<() => Promise<unknown>> = [];
  const cleanup: Array<() => Promise<unknown>> = [];
  let switchedPhp = false;
  const save = (values: { directory: string; runtime: { runtime_type: string; php_version: string | null; proxy_port: number | null }; web: unknown; previous: unknown }) =>
    pg.query(
      `UPDATE domains SET directory_path = $2, runtime_type = $3, php_version = $4, proxy_port = $5, web_settings = $6, previous_runtime = $7 WHERE id = $1`,
      [id, values.directory, values.runtime.runtime_type, values.runtime.php_version, values.runtime.proxy_port, JSON.stringify(values.web), values.previous === null ? null : JSON.stringify(values.previous)],
    );
  const publish = async () => {
    await renderVhostConfig(name, (await readSite(pg, id)).directory_path, await readRuntime(pg, id));
    const result = await applyNginxConfig(name);
    if (!result.applied) throw new WebHostingError(`Nginx ayarı uygulanamadı: ${(result.error ?? "").split("\n").filter((line) => /emerg|HATA/.test(line)).join(" ") || result.error}`, 500);
  };
  try {
    if (changedVersion && isIsolated(name)) {
      const lines = phpLines(web.php);
      if (wantedVersion !== sitePhpVersion(name) || JSON.stringify(lines) !== JSON.stringify(phpLines(parseWebSettings(site.web_settings).php))) {
        await setSitePhp(name, wantedVersion!, lines);
        switchedPhp = true;
        // Kayıt önce döner (Nginx dosyası soketi oradan okur), yeni sürümün havuzu en son kapanır.
        undo.push(() => siteUserCtl("php-undo", name));
        cleanup.push(() => siteUserCtl("php-finish", name));
      }
    }
    if (php && web.engine === "apache") {
      await siteUserCtl("engine", name, path.relative(domainRootPath(name), directory));
      const old = parseWebSettings(site.web_settings);
      cleanup.push(() => siteUserCtl("engine", name, ...(old.engine === "apache" && site.runtime_type === "php" ? [path.relative(domainRootPath(name), site.directory_path)] : [])));
    }
    const runtime = php ? { ...next, php_version: wantedVersion } : next;
    await save({ directory, runtime, web, previous: change.runtime ? null : site.previous_runtime });
    undo.push(async () => {
      await save({ directory: site.directory_path, runtime: site, web: site.web_settings, previous: site.previous_runtime });
      if (live) await publish();
    });
    let after: number | null = null;
    let warning: string | null = null;
    if (live) {
      const shared = usesSharedPhp(name);
      await publish();
      after = await probeUntilSettled(name, before);
      // Tür değişince dosyalar ya da uygulama henüz hazır olmayabilir: 403/404/502 geri alma nedeni değil, uyarıdır.
      const newType = change.runtime !== undefined && change.runtime.runtime_type !== site.runtime_type;
      if (isWorse(before, after) && newType) warning = `Site yeni ayarla ${after ?? "yanıtsız"} veriyor. Dosyalarını veya uygulamasını hazırlayın ya da eski türe dönün.`;
      else if (isWorse(before, after)) throw new WebHostingError(`Site bu ayarla ${after ?? "yanıtsız"} verdi (önce ${before ?? "yanıtsız"}).`);
      if (shared && !usesSharedPhp(name)) await releaseSharedPool();
    }
    if (change.runtime) await pg.query("UPDATE apps SET domain_id = NULL WHERE domain_id = $1", [id]);
    // Artık hiçbir ziyaretçi eski sürüme veya Apache'ye gitmiyor.
    if (switchedPhp) await siteUserCtl("php-finish", name);
    if (isIsolated(name) && !(php && web.engine === "apache")) await siteUserCtl("engine", name);
    return { applied: live, pending: !live, before, after, warning };
  } catch (error) {
    const failed: string[] = [];
    const reverted = undo.length > 0;
    for (const step of [...undo, ...cleanup]) await step().catch((cause: Error) => failed.push(cause.message));
    const reason = (error as Error).message;
    if (failed.length) throw new WebHostingError(`${reason} Geri alma da tamamlanamadı: ${failed.join("; ")}`, 500);
    if (error instanceof WebHostingError) throw new WebHostingError(reverted ? `Değişiklik geri alındı. ${reason}` : reason, error.status);
    throw new WebHostingError(reverted ? `Değişiklik geri alındı. ${reason}` : reason);
  }
}

/** Ad Nginx'te başka bir dosyada geçiyor mu (panelin kendi adresi, webmail, başka site)? */
export function nameInUse(name: string, ownDomain: string): string | null {
  const dir = "/etc/nginx/conf.d";
  const wanted = new Set([name, `www.${name}`]);
  for (const file of fsSync.readdirSync(dir)) {
    if (!/\.conf(\.paused)?$/.test(file) || file.startsWith(`${ownDomain}.conf`)) continue;
    try {
      for (const match of fsSync.readFileSync(path.join(dir, file), "utf8").matchAll(/^\s*server_name\s+([^;#]+);/gm)) {
        if (match[1].split(/\s+/).some((item) => wanted.has(item.toLowerCase()))) return file.replace(/\.conf(\.paused)?$/, "");
      }
    } catch {
      /* okunamayan dosya atlanır */
    }
  }
  return null;
}

/** Bu ad, başka bir hesabın alan adının altında mı? Olsaydı o müşterinin adını taşıyan site yayınlanabilirdi. */
export async function foreignParent(pg: Pool, name: string, userId: number): Promise<string | null> {
  const labels = name.split(".");
  const parents = labels.map((_, index) => labels.slice(index).join(".")).slice(1, -1);
  const { rows } = await pg.query<{ domain_name: string }>(
    `SELECT domain_name FROM domains WHERE lower(domain_name) = ANY($1) AND user_id <> $2
     UNION SELECT a.name FROM domain_aliases a JOIN domains d ON d.id = a.domain_id WHERE a.name = ANY($1) AND d.user_id <> $2 LIMIT 1`,
    [parents, userId],
  );
  return rows[0]?.domain_name ?? null;
}
