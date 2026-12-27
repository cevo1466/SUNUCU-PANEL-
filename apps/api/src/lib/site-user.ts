import fsSync from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { PROJECT_ROOT } from "../env.js";
import { assertValidDomainName } from "./domain.js";

const execFileAsync = promisify(execFile);

/**
 * İzole PHP siteleri: her biri kendi yetkisiz kullanıcısıyla çalışır.
 *
 * Kayıt ops/scripts/site-user.sh'in root'a ait dizinidir; panel yalnız okur.
 * Veritabanında ayrıca TUTULMAZ: kayıt ile gerçek ayrışırsa site ya 502 verir
 * ya da izole sanılıp izole olmaz.
 */
const REGISTRY = process.env.SITE_REGISTRY_DIR ?? "/var/lib/panel-state/site-users";
const SCRIPT = path.join(PROJECT_ROOT, "ops", "scripts", "site-user.sh");
export const SITE_UID_BASE = 20_000;

export class SiteUserError extends Error {}

export function siteUid(domainName: string): number | null {
  assertValidDomainName(domainName);
  try {
    const uid = Number(fsSync.readFileSync(path.join(REGISTRY, domainName), "utf8").trim());
    return Number.isInteger(uid) && uid > SITE_UID_BASE ? uid : null;
  } catch {
    return null;
  }
}

export function isIsolated(domainName: string): boolean {
  return siteUid(domainName) !== null;
}

export function anyIsolated(): boolean {
  try {
    return fsSync.readdirSync(REGISTRY).length > 0;
  } catch {
    return false;
  }
}

/** Nginx konteyneri bu yolu görür: /var/www/vhosts iki tarafta da aynıdır. */
export function phpSocket(domainName: string): string | null {
  const uid = siteUid(domainName);
  return uid === null ? null : `/var/www/vhosts/.sp-php/${uid}.sock`;
}

type Command = "isolate" | "release" | "refresh" | "adopt" | "remove" | "gate" | "check" | "repair" | "usage";

export async function siteUserCtl(command: Command, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("sudo", ["-n", SCRIPT, command, ...args], { timeout: 300_000 });
    return stdout;
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? "";
    const reason = /^HATA: (.+)$/m.exec(stderr)?.[1] ?? stderr.trim().split("\n").pop();
    throw new SiteUserError(reason || (err as Error).message);
  }
}

/** Site kullanıcısıyla çalışan işçiyi başlatır — protokol: site-worker.ts. */
export function spawnSiteWorker(domainName: string) {
  assertValidDomainName(domainName);
  return spawn("sudo", ["-n", SCRIPT, "exec", domainName], { stdio: ["pipe", "pipe", "pipe"] });
}

/**
 * İzole sitenin dosyalarını (posta hariç) boş bir dizine kopyalar.
 *
 * Okuma sitenin kullanıcısıyla yapılır; böylece yalnız sitenin okuyabildiği
 * dosyalar da yedeğe girer ve panel, sitenin koyduğu bir bağı izlemez.
 */
export async function exportSiteFiles(domainName: string, destination: string): Promise<void> {
  assertValidDomainName(domainName);
  // bsdtar: yazmaya kapalı klasörleri en sonda kapatır, dışarı çıkan yolları reddeder.
  const source = spawn("sudo", ["-n", SCRIPT, "export", domainName], { stdio: ["ignore", "pipe", "pipe"] });
  const sink = spawn("bsdtar", ["-xf", "-", "-C", destination], { stdio: ["pipe", "ignore", "pipe"] });
  const done = (child: typeof source | typeof sink, what: string) =>
    new Promise<void>((resolve, reject) => {
      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => {
        if (stderr.length < 4096) stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0 ? resolve() : reject(new SiteUserError(`${what}: ${stderr.trim().slice(0, 500) || `kod ${code}`}`)),
      );
    });
  await Promise.all([
    done(source, "Site dosyaları okunamadı"),
    done(sink, "Site dosyaları kopyalanamadı"),
    pipeline(source.stdout!, sink.stdin!),
  ]);
}
