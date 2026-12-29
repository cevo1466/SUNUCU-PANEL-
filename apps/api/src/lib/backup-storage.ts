import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PROJECT_ROOT } from "../env.js";
import { assertValidDomainName } from "./domain.js";

const execFileAsync = promisify(execFile);

/**
 * Yedeklerin nerede durdugu.
 *
 * NEDEN VHOSTS_ROOT DEGIL: eski yedekleme `<domain>.tar.gz` dosyasini
 * /var/www/vhosts altina yaziyordu — yani korudugu verinin yanina. Uc sorun:
 *   1. Dosya yoneticisinin ve `du` disk olcumunun icine karisiyordu (bir
 *      domainin "disk kullanimi" kendi yedegini de sayiyordu),
 *   2. yedek, koruduğu diskin kaybinda birlikte gidiyordu,
 *   3. domain silinirken yedegi de siliniyordu (routes/domains.ts) — yani
 *      "yanlislikla sildim" senaryosunda geri donus yolu yok ediliyordu.
 * Artik ayri bir agacta: ops/backups/<domain>/
 */
export const BACKUP_ROOT = path.join(PROJECT_ROOT, "ops", "backups");

export interface StoredBackup {
  /** Dosya adi (dizin degil): 2026-09-01T05-30-00Z.tar.gz */
  name: string;
  /** Tam yol. */
  absolutePath: string;
  /** Manifest dosyasinin tam yolu (arsivi acmadan okunabilsin diye yanda). */
  manifestPath: string;
  sizeBytes: number;
  createdAtMs: number;
}

/**
 * Yedek hedefi arayuzu.
 *
 * Yedekler once buraya yazilir. Sifreli dis kopya bunun yerine gecmez, onu
 * izler: yerelden gonderilir ve geri yuklemek icin yine yerele iner (offsite.ts).
 */
export interface BackupTarget {
  /** Ad verilmezse su anki zaman; o ad doluysa sonraki bos saniye kullanilir. */
  put(domainName: string, archiveTmpPath: string, manifest: unknown, finalName?: string, incremental?: boolean): Promise<StoredBackup>;
  list(domainName: string): Promise<StoredBackup[]>;
  resolve(domainName: string, name: string): Promise<StoredBackup | null>;
  remove(domainName: string, name: string): Promise<void>;
}

/** Panelin kendi yedegi: domain adi olamayacak bir klasor adi. */
export const PANEL_SCOPE = "_panel";

/** Uygulama yedekleri `_app-<ad>` klasorlerinde durur. */
export const APP_SCOPE = "_app-";

/** Yedegi alinabilen her sey: domainler, uygulamalar, panelin kendisi. */
export const BACKUP_SCOPES_SQL = `SELECT scope FROM (
  SELECT domain_name AS scope, 0 AS part FROM domains UNION ALL SELECT '${APP_SCOPE}' || name, 1 FROM apps
) s ORDER BY part, scope`;

export function assertScope(scope: string): void {
  if (scope === PANEL_SCOPE || /^_app-[a-z0-9][a-z0-9-]{1,30}$/.test(scope)) return;
  assertValidDomainName(scope);
}

function domainDir(domainName: string): string {
  assertScope(domainName);
  return path.join(BACKUP_ROOT, domainName);
}

/**
 * Artimli yedegin uzantisi bilerek farkli: v2.x yalniz `.tar.gz` dosyalarini
 * listeler, yani eski surume donulurse zincirin bir halkasi tam yedek sanilmaz.
 */
export const FULL_SUFFIX = ".tar.gz";
export const INCREMENTAL_SUFFIX = ".inc.tgz";
export const isIncremental = (name: string): boolean => name.endsWith(INCREMENTAL_SUFFIX);
const stem = (name: string): string => name.replace(/(\.tar\.gz|\.inc\.tgz)$/, "");

/** Arsiv adi: zaman damgasi. Dosya sisteminde ':' sorunlu, '-' ile degistirildi. */
export function backupNameForNow(now: Date = new Date(), suffix = FULL_SUFFIX): string {
  return `${now.toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z")}${suffix}`;
}

function manifestPathFor(archivePath: string): string {
  return `${stem(archivePath)}.manifest.json`;
}

/** Dosya listesinin arsiv disindaki kopyasi; dosya secerken buyuk arsiv bastan taranmaz. Silinirse yeniden uretilir. */
export const indexPathFor = (archivePath: string): string => `${stem(archivePath)}.files.gz`;

/**
 * Bir surumu acmak icin gereken arsivler, eskiden yeniye. Artimli yedek hep
 * kendinden onceki yedegin uzerine alinir; zincir en yakin tam yedekte baslar.
 * `names` siralamasi onemsizdir. Tam yedek yoksa null doner: surum acilamaz.
 */
export function chainNames(names: Iterable<string>, target: string): string[] | null {
  const older = [...new Set(names)].filter((name) => stem(name) < stem(target)).sort().reverse();
  const chain = [target];
  if (!isIncremental(target)) return chain;
  for (const name of older) {
    chain.unshift(name);
    if (!isIncremental(name)) return chain;
  }
  return null;
}

/** Saklanacak surumler ve onlarin dayandigi arsivler: zincirin ortasindan arsiv silinmez. */
export function withChains(names: Iterable<string>, kept: Iterable<string>): Set<string> {
  const all = [...names];
  return new Set([...kept].flatMap((name) => chainNames(all, name) ?? [name]));
}

export const localTarget: BackupTarget = {
  /**
   * Gecici dosyayi kalici ada TASIR.
   *
   * ATOMIKLIK BURADA: arsiv once `.tmp` olarak yazilir, bu fonksiyon onu
   * yerine baglar (`link`). Baglama ayni dosya sisteminde atomiktir; yani
   * yarim yazilmis bir arsiv ASLA gecerli bir yedek adi tasimaz. `rename`
   * kullanilmaz: ayni saniyede alinan ikinci yedek birincinin uzerine yazardi.
   *
   * Eski kod dogrudan hedefe yaziyordu ve `tar` basarisiz olursa yarim dosya
   * orada kaliyordu — dahasi ad SABIT oldugu icin o yarim dosya CALISAN
   * yedegin uzerine yazilmis oluyordu. Yani basarisiz bir yedekleme, elindeki
   * saglam yedegi yok ediyordu.
   */
  async put(domainName, archiveTmpPath, manifest, finalName, incremental = false) {
    const dir = domainDir(domainName);
    await fs.mkdir(dir, { recursive: true, mode: 0o750 });
    let name = "";
    for (let at = Date.now(); ; at += 1000) {
      name = finalName ?? backupNameForNow(new Date(at), incremental ? INCREMENTAL_SUFFIX : FULL_SUFFIX);
      // Ayni saniyede alinan tam ve artimli yedegin sirasi belirsiz kalmasin.
      const twin = path.join(dir, `${stem(name)}${isIncremental(name) ? FULL_SUFFIX : INCREMENTAL_SUFFIX}`);
      if (!finalName && fsSync.existsSync(twin)) continue;
      try {
        await fs.link(archiveTmpPath, path.join(dir, name));
        break;
      } catch (err) {
        if (finalName || (err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
    await fs.rm(archiveTmpPath, { force: true });
    const finalPath = path.join(dir, name);
    const manifestPath = manifestPathFor(finalPath);
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o640 });
    const stat = await fs.stat(finalPath);
    return {
      name,
      absolutePath: finalPath,
      manifestPath,
      sizeBytes: stat.size,
      createdAtMs: stat.mtimeMs,
    };
  },

  async list(domainName) {
    const dir = domainDir(domainName);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out: StoredBackup[] = [];
    for (const name of entries) {
      if (!name.endsWith(FULL_SUFFIX) && !isIncremental(name)) continue;
      const absolutePath = path.join(dir, name);
      try {
        const stat = await fs.stat(absolutePath);
        out.push({
          name,
          absolutePath,
          manifestPath: manifestPathFor(absolutePath),
          sizeBytes: stat.size,
          createdAtMs: stat.mtimeMs,
        });
      } catch {
        /* yaris: dosya silinmis olabilir */
      }
    }
    // EN YENI ONCE — ADA GORE, mtime'a gore DEGIL.
    //
    // NEDEN: arsiv adi zaten ISO zaman damgasi tasiyor
    // (2026-09-01T07-42-43Z.tar.gz) ve ISO damgalar sozlukte siralandiginda
    // kronolojik sirayi verir. mtime ise dosyaya dokunan her sey tarafindan
    // degistirilebilir (kopyalama, tasima, kurtarma) ve o an sira YALAN
    // SOYLER. Rotasyon "en eskiyi sil" derken buna guveniyor; yanlis sira,
    // yanlis yedegi silmek demektir.
    // (Self-test bunu yakaladi: hizlica uretilen bes dosyanin mtime'i ayni
    // cikinca sira bozuldu.)
    return out.sort((a, b) => b.name.localeCompare(a.name));
  },

  async resolve(domainName, name) {
    // Ad istemciden gelebilir; yol ayiraci ASLA kabul edilmez.
    if (name.includes("/") || name.includes("\\") || name.includes("..")) return null;
    const list = await this.list(domainName);
    return list.find((b) => b.name === name) ?? null;
  },

  async remove(domainName, name) {
    const found = await this.resolve(domainName, name);
    if (!found) return;
    await fs.rm(found.absolutePath, { force: true });
    await fs.rm(found.manifestPath, { force: true });
    await fs.rm(indexPathFor(found.absolutePath), { force: true });
  },
};

/**
 * Arsivi bos bir dizine acar.
 *
 * bsdtar: busybox tar yazmaya kapali (0555) bir klasoru ONCE kapatip icine
 * yazamadigi icin boyle bir klasoru olan sitenin yedegi hic acilamiyordu.
 * -p izinleri oldugu gibi korur.
 */
export async function extractArchive(archivePath: string, destination: string, only: string[] = []): Promise<void> {
  // Desen karakterleri kacirilir: "[yeni].txt" bir desen degil, dosya adidir.
  const wanted = only.flatMap((name) => ["--include", name.replace(/[\\*?[\]]/g, "\\$&")]);
  await execFileAsync("bsdtar", ["-xpf", archivePath, "-C", destination, ...wanted], { maxBuffer: 1024 * 1024 }).catch((err: Error & { stderr?: string }) => {
    // Artimli arsivde secilen dosya olmayabilir; eksik kalani cagiran listeyle olcer.
    const lines = (err.stderr ?? "").split("\n").filter(Boolean);
    if (!only.length || !lines.length || !lines.every((line) => /Not found in archive$|Error exit delayed from previous errors/.test(line))) throw err;
  });
}

/** Acilmis bir arsivi siler; yazmaya kapali klasorlerin ici dogrudan silinemez. */
export async function removeTree(dir: string): Promise<void> {
  await execFileAsync("find", [dir, "-type", "d", "!", "-perm", "-700", "-exec", "chmod", "u+rwx", "{}", ";"]).catch(() => {});
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

/** Bos alan (bayt). Yedek oncesi kontrol icin. */
export function freeBytes(onPath: string = BACKUP_ROOT): number | null {
  try {
    const target = fsSync.existsSync(onPath) ? onPath : PROJECT_ROOT;
    const stat = fsSync.statfsSync(target);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    // Olculemiyorsa null doner; cagiran "bilmiyorum" ile "yeterli" arasindaki
    // farki koruyabilsin diye false DONMUYORUZ.
    return null;
  }
}

/**
 * Rotasyon: en yeni `keep` adet yedegi birakir, gerisini siler.
 *
 * IKI KURAL:
 *  1. Sayidan bagimsiz olarak, SON DOGRULANMIS yedek ASLA silinmez.
 *     Dogrulanmis yedek, geri yuklenebildigi KANITLANMIS tek kopyadir;
 *     onu "sirasi geldi" diye silmek, elde kanitlanmis hicbir sey
 *     birakmamak demektir.
 *  2. Silme, en ESKIDEN baslar.
 *
 * @param verifiedNames Dogrulamasi gecmis arsiv adlari (backup_runs'tan).
 */
export async function rotateBackups(
  domainName: string,
  keep: number,
  verifiedNames: Set<string>,
): Promise<string[]> {
  const list = await localTarget.list(domainName); // en yeni once
  if (list.length <= keep) return [];

  const removed: string[] = [];
  // Silme adaylari: en eskiden baslayarak, keep sinirini asanlar.
  const candidates = list.slice(keep).reverse();
  // Korunacak dogrulanmis yedek: adaylar arasindaki EN YENI dogrulanmis olan.
  // (Sinir icindekiler zaten korunuyor.)
  const protectedName = list.slice(keep).find((b) => verifiedNames.has(b.name))?.name;

  // Kalan surumlerin dayandigi eski arsivler de kalir (bkz. chainNames).
  const needed = withChains(list.map((b) => b.name), [...list.slice(0, keep).map((b) => b.name), ...(protectedName ? [protectedName] : [])]);
  for (const candidate of candidates) {
    if (needed.has(candidate.name)) continue;
    await localTarget.remove(domainName, candidate.name);
    removed.push(candidate.name);
  }
  return removed;
}
