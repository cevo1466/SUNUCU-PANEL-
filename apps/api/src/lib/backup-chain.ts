import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { promisify } from "node:util";
import type { BackupManifest } from "./backup-snapshot.js";
import { BACKUP_ROOT, chainNames, extractArchive, indexPathFor, localTarget, removeTree, type StoredBackup } from "./backup-storage.js";

const execFileAsync = promisify(execFile);

/**
 * Artımlı yedek. Her sürüm bütün dosyaların listesini ve özetini taşır; arşive yalnız bir önceki
 * sürümden farklı olanlar girer. Panel kayıtları ve veritabanı dökümleri her sürümde tamdır.
 */
export const INDEX_NAME = "files.jsonl";
export interface FileEntry {
  /** Domain klasörüne göre yol. */
  p: string;
  t: "f" | "d" | "l";
  m: number;
  s?: number;
  h?: string;
  /** Bağın gösterdiği yer. */
  l?: string;
}
export type FileIndex = Map<string, FileEntry>;
export class ChainError extends Error {}

function sha256(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  return new Promise((resolve, reject) => fsSync.createReadStream(file, { highWaterMark: 1 << 20 }).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex"))));
}

export async function indexTree(root: string): Promise<FileIndex> {
  const found: FileEntry[] = [], files: FileEntry[] = [];
  const walk = async (dir: string, prefix: string) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const at = path.join(dir, item.name), p = prefix + item.name, { mode, size } = await fs.lstat(at), m = mode & 0o7777;
      if (item.isDirectory()) {
        found.push({ p, t: "d", m });
        await walk(at, `${p}/`);
      } else if (item.isSymbolicLink()) found.push({ p, t: "l", m, l: await fs.readlink(at) });
      else if (item.isFile()) files.push({ p, t: "f", m, s: size });
    }
  };
  await walk(root, "");
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < files.length) {
      const entry = files[next++];
      entry.h = await sha256(path.join(root, entry.p));
    }
  }));
  return new Map([...found, ...files].sort((a, b) => (a.p < b.p ? -1 : 1)).map((entry) => [entry.p, entry]));
}

export const formatIndex = (index: FileIndex): string => [...index.values()].map((entry) => `${JSON.stringify(entry)}\n`).join("");
export function parseIndex(text: string): FileIndex {
  return new Map(text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as FileEntry).filter((entry) => !path.isAbsolute(entry.p) && !entry.p.split("/").includes("..")).map((entry) => [entry.p, entry]));
}
export const sameEntry = (a: FileEntry | undefined, b: FileEntry | undefined): boolean => Boolean(a && b && a.t === b.t && a.m === b.m && a.h === b.h && a.l === b.l);

/**
 * Hazırlık klasörüne sabit bağla alınmış ama hâlâ yazılan dosyaları kopyaya çevirir. Yoksa özet ile
 * arşiv arasında geçen saniyelerde değişen dosya (posta dizini, günlük) kendi özetini tutmazdı.
 */
export async function detachChanging(root: string): Promise<void> {
  const { stdout } = await execFileAsync("find", [root, "-type", "f", "-links", "+1", "(", "-name", "dovecot*", "-o", "-mmin", "-10", ")", "-print0"], { maxBuffer: 64 * 1024 * 1024 });
  for (const file of stdout.split("\0").filter(Boolean)) {
    const copy = `${file}.sp-kopya`;
    const { atime, mtime } = await fs.stat(file);
    await fs.copyFile(file, copy);
    await fs.utimes(copy, atime, mtime);
    await fs.rename(copy, file);
  }
}

const readMeta = async (archive: string, name: string): Promise<string> => (await execFileAsync("bsdtar", ["-xOf", archive, `_studio-panel/${name}`], { maxBuffer: 1024 * 1024 * 1024 })).stdout;
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);

/** Arşivin dosya listesi. v3'ten önce alınmış yedekte liste yoktur; null döner. */
export async function readIndex(stored: StoredBackup): Promise<FileIndex | null> {
  const cache = indexPathFor(stored.absolutePath);
  const cached = await fs.readFile(cache).then(gunzip, () => null).catch(() => null);
  if (cached) return parseIndex(cached.toString());
  const text = await readMeta(stored.absolutePath, INDEX_NAME).catch(() => null);
  if (text === null) return null;
  await fs.writeFile(cache, await gzip(text), { mode: 0o600 });
  return parseIndex(text);
}

/** Dosya listesi her yedekte: eski yedek bir kez açılıp listelenir. */
export async function indexOf(scope: string, stored: StoredBackup): Promise<FileIndex> {
  const known = await readIndex(stored);
  if (known) return known;
  return withWork(async (work) => {
    await extractArchive(stored.absolutePath, work);
    await openDirectories(path.join(work, scope));
    const index = await indexTree(path.join(work, scope));
    await fs.writeFile(indexPathFor(stored.absolutePath), await gzip(formatIndex(index)), { mode: 0o600 });
    return index;
  });
}

/** Yedek ağacının yanında geçici klasör; iş bitince ya da hata verince silinir. */
export async function withWork<T>(run: (work: string) => Promise<T>): Promise<T> {
  const base = path.join(BACKUP_ROOT, ".restore");
  await fs.mkdir(base, { recursive: true, mode: 0o750 });
  const work = await fs.mkdtemp(path.join(base, "run-"));
  try {
    return await run(work);
  } finally {
    await removeTree(work);
  }
}
export const readManifestOf = async (stored: StoredBackup): Promise<BackupManifest> => JSON.parse(await fs.readFile(stored.manifestPath, "utf8")) as BackupManifest;

/**
 * Bu yedek artımlı olabilir mi? Dayanak hep en son yedektir; listesi yoksa, zincir uzadıysa veya
 * dosyaların yarısından çoğu değiştiyse tam yedek alınır.
 */
export async function incrementalStep(domain: string, index: FileIndex, fullEvery: number): Promise<{ changed: string[]; info: NonNullable<BackupManifest["incremental"]> } | null> {
  const list = await localTarget.list(domain), base = list[0];
  if (!base) return null;
  const chain = chainNames(list.map((item) => item.name), base.name);
  if (!chain || chain.length >= fullEvery) return null;
  const before = await readIndex(base);
  if (!before) return null;
  // Zincirin bir halkası bozuksa üstüne yenisi eklenmez.
  for (const name of chain) if (!(await localTarget.resolve(domain, name))) return null;
  const changed = [...index.values()].filter((entry) => !sameEntry(entry, before.get(entry.p)));
  const bytes = changed.reduce((sum, entry) => sum + (entry.s ?? 0), 0), total = [...index.values()].reduce((sum, entry) => sum + (entry.s ?? 0), 0);
  if (total > 0 && bytes > total / 2) return null;
  return { changed: changed.map((entry) => entry.p), info: { base: base.name, depth: chain.length, changed_files: changed.length, changed_bytes: bytes } };
}

/** Artımlı sürümü, tek başına açılabilen tam yedeğe çevirip akıtır. Geçici dosyalar indirme bitince silinir. */
export async function mergedArchive(scope: string, stored: StoredBackup): Promise<Readable> {
  const base = path.join(BACKUP_ROOT, ".restore");
  await fs.mkdir(base, { recursive: true, mode: 0o750 });
  const work = await fs.mkdtemp(path.join(base, "run-"));
  try {
    await openBackup(scope, stored, work);
    const file = path.join(work, "_studio-panel", "manifest.json");
    const { incremental: _incremental, ...manifest } = JSON.parse(await fs.readFile(file, "utf8")) as BackupManifest;
    await fs.writeFile(file, JSON.stringify({ ...manifest, version: 1 }, null, 2));
  } catch (err) {
    await removeTree(work);
    throw err;
  }
  const tar = spawn("bsdtar", ["-czf", "-", "-C", work, scope, "_studio-panel"], { stdio: ["ignore", "pipe", "ignore"] });
  tar.stdout.on("close", () => tar.kill());
  tar.on("close", (code) => {
    if (code) tar.stdout.destroy(new Error("Yedek birleştirilemedi."));
    void removeTree(work);
  });
  return tar.stdout;
}

/**
 * Bir sürümü boş klasöre açar. Artımlı sürümde tam yedekten başlayıp her adımı uygular ve sonunda
 * ağacın listeyle birebir aynı olduğunu ölçer; tutmayan zincir geri yüklenmez.
 * `only`: yalnız bu dosya ve klasörler (`paths`) ile panel parçaları (`meta`) açılır; büyük yedekten tek dosya
 * almak bütün siteyi diske açmasın.
 */
export async function openBackup(scope: string, stored: StoredBackup, work: string, only?: { paths: string[]; meta: string[] }): Promise<{ archives: number }> {
  const list = await localTarget.list(scope), chain = chainNames(list.map((item) => item.name), stored.name);
  if (!chain) throw new ChainError("Bu artımlı yedeğin dayandığı tam yedek bulunamadı. Dış depoda duruyorsa önce indirin.");
  const root = path.join(work, scope);
  const extract = (archive: string, last: boolean) => extractArchive(archive, work, only ? [...only.paths.map((name) => `${scope}/${name}`), ...(last ? only.meta.map((name) => `_studio-panel/${name}`) : [])] : []);
  const selected = (index: FileIndex): FileIndex => (only ? new Map([...index].filter(([name]) => only.paths.some((wanted) => name === wanted || name.startsWith(`${wanted}/`)))) : index);
  if (only && !only.paths.length) chain.splice(0, chain.length - 1); // panel parçaları her sürümde tamdır
  for (const [step, name] of chain.entries()) {
    const link = list.find((item) => item.name === name)!;
    if (step === 0) {
      if (only) await fs.mkdir(root);
      await extract(link.absolutePath, chain.length === 1);
      continue;
    }
    const expectedBase = (await readManifestOf(link)).incremental?.base;
    if (expectedBase !== chain[step - 1]) throw new ChainError(`Yedek zinciri kopuk: ${name}, ${expectedBase ?? "bilinmeyen bir yedeğe"} dayanıyor ama o yedek yok.`);
    const index = await readIndex(link);
    if (!index) throw new ChainError(`${name} arşivinde dosya listesi yok; yedek bozuk.`);
    await openDirectories(root);
    await prune(root, "", index);
    await fs.rm(path.join(work, "_studio-panel"), { recursive: true, force: true });
    await extract(link.absolutePath, step === chain.length - 1);
  }
  if (chain.length > 1 || only?.paths.length) {
    const index = selected(await indexOf(scope, stored));
    await openDirectories(root);
    // Seçili dosyanın üst klasörleri de açılır; onlar istenen dosyalardan sayılmaz.
    const actual = selected(await indexTree(root));
    const wrong = [...index.values()].filter((entry) => { const found = actual.get(entry.p); return !found || found.t !== entry.t || found.h !== entry.h || found.l !== entry.l; });
    if (wrong.length || actual.size !== index.size) throw new ChainError(`Zincirden açılan dosyalar listeyle tutmuyor (${wrong.length || Math.abs(actual.size - index.size)} fark, ilki ${wrong[0]?.p ?? "fazla dosya"}).`);
    // Klasörler en sonda, içten dışa eski iznine döner (yazmaya kapalı klasör dahil).
    for (const entry of [...index.values()].reverse()) if (entry.t !== "l" && (entry.t === "d" || actual.get(entry.p)!.m !== entry.m)) await fs.chmod(path.join(root, entry.p), entry.m);
  }
  return { archives: chain.length };
}
const openDirectories = (root: string) => execFileAsync("find", [root, "-type", "d", "!", "-perm", "-700", "-exec", "chmod", "u+rwx", "{}", "+"]);
async function prune(dir: string, prefix: string, index: FileIndex): Promise<void> {
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const p = prefix + item.name, wanted = index.get(p), type = item.isDirectory() ? "d" : item.isSymbolicLink() ? "l" : "f";
    if (wanted?.t !== type) await fs.rm(path.join(dir, item.name), { recursive: true, force: true });
    else if (type === "d") await prune(path.join(dir, item.name), `${p}/`, index);
  }
}
