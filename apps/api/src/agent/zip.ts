import fs from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

export class ZipError extends Error {}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const MAX_ENTRIES = 15_000;
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  externalAttrs: number;
  isDir: boolean;
}

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  throw new ZipError("Geçerli bir ZIP arşivi değil.");
}

function sanitizeEntryName(raw: string): string {
  const norm = raw.replace(/\\/g, "/");
  if (norm.includes("\0")) throw new ZipError("ZIP arşivinde geçersiz dosya adı var.");
  if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) {
    throw new ZipError(`ZIP arşivi mutlak dosya yolu içeriyor: ${norm.slice(0, 80)}`);
  }
  const parts = norm.split("/").filter((p) => p.length > 0 && p !== ".");
  for (const part of parts) {
    if (part === "..") throw new ZipError(`ZIP arşivi üst dizin kaçışı içeriyor: ${norm.slice(0, 80)}`);
  }
  return parts.join("/");
}

/**
 * Güvenli, dış bağımlılıksız ZIP açıcı:
 * - Zip Slip (`..` ve mutlak yollar) engellenir.
 * - Sembolik bağlar (symlink) reddedilir.
 * - Dosya sayısı ve toplam açılmış boyut sınırlandırılır (zip bombası koruması).
 * - Tek kök klasörlü arşivler (örn. `Proje-main/Proje.csproj`) isteğe bağlı düzleştirilir.
 */
export async function extractSafeZip(zipFile: string, destDir: string, { maxBytes = MAX_UNCOMPRESSED_BYTES } = {}): Promise<{ entries: number; totalBytes: number; root: string }> {
  const stat = await fs.stat(zipFile);
  if (stat.size < 22) throw new ZipError("ZIP arşivi boş veya bozuk.");
  if (stat.size > 200 * 1024 * 1024) throw new ZipError("ZIP arşivi 200 MB sınırını aşıyor.");

  const buf = await fs.readFile(zipFile);
  const eocdOffset = findEocd(buf);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0) throw new ZipError("ZIP arşivi boş.");
  if (totalEntries > MAX_ENTRIES) throw new ZipError(`ZIP arşivinde çok fazla dosya var (en çok ${MAX_ENTRIES}).`);
  if (cdOffset + cdSize > buf.length) throw new ZipError("ZIP merkez dizini bozuk.");

  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new ZipError("ZIP arşivi okunamadı: dizin kaydı bozuk.");
    }
    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 1) !== 0) throw new ZipError("Parola korumalı ZIP arşivleri desteklenmez.");
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    // Unix symlink (S_IFLNK = 0o120000)
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipError("ZIP arşivinde sembolik bağ (symlink) içeren dosyalar güvenlik nedeniyle kabul edilmez.");
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError(`Desteklenmeyen ZIP sıkıştırma yöntemi (${method}).`);
    }
    if (uncompressedSize > MAX_FILE_BYTES) {
      throw new ZipError("ZIP arşivindeki tek bir dosya 200 MB sınırını aşıyor.");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxBytes) {
      throw new ZipError(`ZIP arşivi açıldığında izin verilen boyut sınırını (${Math.round(maxBytes / 1048576)} MB) aşıyor.`);
    }

    const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
    const clean = sanitizeEntryName(rawName);
    if (!clean || clean === "__MACOSX" || clean.startsWith("__MACOSX/")) continue;
    entries.push({ name: clean, method, compressedSize, uncompressedSize, localHeaderOffset, externalAttrs, isDir });
  }

  await fs.mkdir(destDir, { recursive: true, mode: 0o700 });
  const baseReal = await fs.realpath(destDir);
  let extractedBytes = 0;

  for (const entry of entries) {
    const target = path.resolve(baseReal, entry.name);
    if (target !== baseReal && !target.startsWith(baseReal + path.sep)) {
      throw new ZipError(`ZIP arşivi izin verilmeyen bir yola yazmaya çalıştı: ${entry.name}`);
    }
    if (entry.isDir) {
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    const lh = entry.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== LFH_SIG) {
      throw new ZipError("ZIP dosya başlığı bozuk.");
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) throw new ZipError("ZIP dosya verisi eksik.");

    const compressed = buf.subarray(dataStart, dataEnd);
    const content = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES });
    extractedBytes += content.length;
    if (extractedBytes > maxBytes) {
      throw new ZipError(`ZIP arşivi açıldığında izin verilen boyut sınırını (${Math.round(maxBytes / 1048576)} MB) aşıyor.`);
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }

  // Arşiv tek bir kapsayıcı klasörle sarılmışsa (örn. GitHub ZIP indirmesi `app-main/...`) onu kök yap.
  const topEntries = await fs.readdir(baseReal, { withFileTypes: true });
  let effectiveRoot = baseReal;
  if (topEntries.length === 1 && topEntries[0].isDirectory()) {
    effectiveRoot = path.join(baseReal, topEntries[0].name);
  }
  return { entries: entries.length, totalBytes: extractedBytes, root: effectiveRoot };
}
