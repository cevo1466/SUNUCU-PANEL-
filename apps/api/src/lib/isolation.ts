import fsSync from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Pool } from "pg";
import { env } from "../env.js";
import { assertValidDomainName, isNginxDeployed, isPublishPaused } from "./domain.js";
import { applyPureFtpdReload, writePureFtpdPasswd } from "./ftp.js";
import { applyNginxConfig } from "./nginx-apply.js";
import { renderVhostConfig } from "./nginxTemplate.js";
import { readRuntime } from "./runtime.js";
import { isIsolated, SITE_UID_BASE, siteUserCtl } from "./site-user.js";

const LIVE_CONF_DIR = "/etc/nginx/conf.d";
/** routing-net üzerindeki Nginx — bkz. deploy/container-init.sh create_proxy. */
const NGINX_ADDRESS = "172.19.0.2";

export class IsolationError extends Error {
  constructor(
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}

/** Yayındaki (ya da durdurulmuş) vhost hâlâ ortak PHP havuzunu mu kullanıyor? */
export function usesSharedPhp(domainName: string): boolean {
  assertValidDomainName(domainName);
  return [`${domainName}.conf`, `${domainName}.conf.paused`].some((name) => {
    try {
      return /^[^#\n]*fastcgi_pass\s+[0-9.]+:9000;/m.test(
        fsSync.readFileSync(path.join(LIVE_CONF_DIR, name), "utf8"),
      );
    } catch {
      return false;
    }
  });
}

/** Dosya sahipliği değişince FTP hesapları da aynı kullanıcıya geçmeli. */
async function refreshFtp(pg: Pool, domainId: number): Promise<void> {
  await writePureFtpdPasswd(pg, env.VHOSTS_ROOT);
  const { applied, error } = await applyPureFtpdReload();
  if (applied) return;
  // FTP hesabı olmayan siteyi FTP'nin arızası etkilemez.
  const { rowCount } = await pg.query("SELECT 1 FROM ftp_accounts WHERE domain_id = $1 LIMIT 1", [domainId]);
  if (rowCount) throw new IsolationError(`FTP hesapları yenilenemedi: ${error}`, 500);
}

const isolate = (domainId: number, domainName: string) =>
  siteUserCtl("isolate", domainName, String(SITE_UID_BASE + domainId));
const release = (domainName: string) => siteUserCtl("release", domainName);

/**
 * PHP'ye YENİ geçen siteyi kendi kullanıcısına alır. Zaten yayında olan eski
 * PHP sitelerine dokunmaz; onlar yöneticinin onayıyla geçer (setIsolation).
 */
export async function ensureIsolatedForPhp(pg: Pool, domainId: number, domainName: string): Promise<void> {
  if (isIsolated(domainName) || usesSharedPhp(domainName)) return;
  try {
    await isolate(domainId, domainName);
    await refreshFtp(pg, domainId);
  } catch (err) {
    if (isIsolated(domainName)) {
      await release(domainName).catch(() => {});
      await refreshFtp(pg, domainId).catch(() => {});
    }
    throw new IsolationError(`PHP açılamadı: ${(err as Error).message}`);
  }
}

/** Son ortak PHP sitesi de ayrıldıysa ortak havuzun yetkisi düşürülür. */
export async function releaseSharedPool(): Promise<void> {
  await siteUserCtl("refresh");
}

export interface IsolationCheck {
  acl: boolean;
  files: number;
  /** Panel kullanıcısına ait olmayan dosyalar: sahipleri değiştirilmez. */
  foreign: number;
  /** Domain dizininin dışını gösteren sembolik bağlar: artık açılmaz. */
  outside_links: number;
  /** PHP kodunda geçen başka domain yolları: artık okunamaz. */
  other_paths: number;
  /** Nginx'in okuyamadığı, bu yüzden 404/403 veren dosya ve klasörler. */
  unreadable: number;
  /** Kabuk komutu çağıran PHP dosyaları: panelin yetkisiyle çalışmaz. */
  shell_calls: number;
}

export async function checkIsolation(domainName: string): Promise<IsolationCheck> {
  const values = new Map(
    (await siteUserCtl("check", domainName))
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
  const number = (key: string) => Number(values.get(key) ?? 0);
  return {
    acl: values.get("acl") === "1",
    files: number("files"),
    foreign: number("foreign"),
    outside_links: number("outside_links"),
    other_paths: number("other_paths"),
    unreadable: number("unreadable"),
    shell_calls: number("shell_calls"),
  };
}

/**
 * Nginx'in okuyamadığı site dosyalarının iznini açar.
 *
 * Önce Nginx ayarı yenilenir: eski PHP ayarı `/` isteğini yalnız klasör KAPALI
 * olduğu için index.php'ye düşürüyordu, klasör açılınca 403 verirdi.
 */
export async function repairPermissions(
  pg: Pool,
  domain: { id: number; domain_name: string; directory_path: string },
): Promise<IsolationCheck> {
  const { id, domain_name: name } = domain;
  if (isPublishPaused(name)) throw new IsolationError("Yayın durdurulmuş. Önce yayını devam ettirin.");
  if (isNginxDeployed(name)) {
    const runtime = await readRuntime(pg, id);
    await renderVhostConfig(name, domain.directory_path, runtime);
    const result = await applyNginxConfig(name);
    if (!result.applied) throw new IsolationError(`Nginx ayarı uygulanamadı: ${result.error}`, 500);
  }
  await siteUserCtl("repair", name);
  return checkIsolation(name);
}

/** Sitenin ana sayfası şu an hangi kodu veriyor? Ulaşılamazsa null. */
export function probe(domainName: string): Promise<number | null> {
  return new Promise((resolve) => {
    const request = http.get(
      {
        host: NGINX_ADDRESS,
        path: "/",
        timeout: 20_000,
        // Bu başlıkla HTTPS yönlendirmesine takılmadan içeriğe ulaşılır.
        headers: { Host: domainName, "X-Forwarded-Proto": "https", "User-Agent": "StudioPanel-Kontrol" },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? null);
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(null));
  });
}

export function isWorse(before: number | null, after: number | null): boolean {
  const works = (code: number | null) => code !== null && code < 400;
  if (works(after)) return false;
  // Önce de bozuk olan bir site aynı kodu veriyorsa geçiş onu bozmamıştır.
  return works(before) || after !== before;
}

export async function probeUntilSettled(domainName: string, before: number | null): Promise<number | null> {
  let after = await probe(domainName);
  for (let i = 0; i < 4 && isWorse(before, after); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    after = await probe(domainName);
  }
  return after;
}

export interface IsolationResult {
  isolated: boolean;
  before: number | null;
  after: number | null;
}

const running = new Set<string>();

/**
 * Yayındaki siteyi izole eder veya geri alır. Site geçişten sonra daha kötü
 * yanıt verirse değişiklik kendiliğinden geri alınır.
 */
export async function setIsolation(
  pg: Pool,
  domain: { id: number; domain_name: string; directory_path: string },
  enabled: boolean,
): Promise<IsolationResult> {
  const { id, domain_name: name } = domain;
  if (isPublishPaused(name)) throw new IsolationError("Yayın durdurulmuş. Önce yayını devam ettirin.");
  if (running.has(name)) throw new IsolationError("Bu site için bir işlem zaten sürüyor.");
  if (isIsolated(name) === enabled) {
    throw new IsolationError(enabled ? "Site zaten izole." : "Site zaten ortak kullanıcıyla çalışıyor.");
  }
  // Redis'in klasörüne yalnız sitenin kendi kullanıcısı girebilir.
  if (!enabled && (await pg.query("SELECT 1 FROM domain_redis WHERE domain_id = $1", [id])).rowCount) {
    throw new IsolationError("Sitenin kendi Redis'i açık. Önce Redis'i kapatın.");
  }
  if (enabled && !(await checkIsolation(name)).acl) {
    throw new IsolationError("Sunucunun dosya sistemi ACL desteklemiyor; site izole edilemez.");
  }

  running.add(name);
  try {
    const runtime = await readRuntime(pg, id);
    const apply = async (target: boolean) => {
      await (target ? isolate(id, name) : release(name));
      await renderVhostConfig(name, domain.directory_path, runtime);
      const result = await applyNginxConfig(name);
      if (!result.applied) throw new IsolationError(`Nginx ayarı uygulanamadı: ${result.error}`, 500);
      if (target) await releaseSharedPool();
      // En sonda: FTP arızası geri almada sitenin kendisini yarıda bırakmasın.
      await refreshFtp(pg, id);
    };

    const before = await probe(name);
    let failure: string;
    try {
      await apply(enabled);
      const after = await probeUntilSettled(name, before);
      if (!isWorse(before, after)) return { isolated: enabled, before, after };
      failure = `site geçişten sonra ${after ?? "yanıtsız"} verdi (önce ${before ?? "yanıtsız"})`;
    } catch (err) {
      failure = (err as Error).message;
    }

    try {
      if (isIsolated(name) === enabled) await apply(!enabled);
    } catch (err) {
      throw new IsolationError(`${failure}. Geri alma da tamamlanamadı: ${(err as Error).message}`, 500);
    }
    throw new IsolationError(`Değişiklik geri alındı: ${failure}.`);
  } finally {
    running.delete(name);
  }
}
