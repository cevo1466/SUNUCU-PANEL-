import fs from "node:fs/promises";
import zlib from "node:zlib";

/**
 * Arşiv üye adlarını ARŞİVİN BAYTLARINDAN okur.
 *
 * Neden harici araca güvenmiyoruz: bu konteynerdeki busybox `tar` ve `unzip`,
 * listeleme sırasında bile üye adının başındaki `../` önekini sessizce siliyor
 * ("removing leading '../../../' from member names"). Yani `tar -tzf` çıktısına
 * bakan bir zip-slip koruması, gerçek üye `../../../etc/x` iken `etc/x` görür ve
 * arşivi güvenli sanır. Üstelik busybox `unzip` `-Z1` bayrağını hiç tanımıyor.
 *
 * Bu yüzden adlar burada elle ayrıştırılıyor: güvenlik kararı yalnızca
 * arşivin kendi baytlarına dayanıyor.
 */

const TAR_BLOCK = 512;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_TAR_BYTES = 256 * 1024 * 1024;

function readPax(data: Buffer, members: ArchiveMember[]): void {
  const invalid = new Error("Geçersiz PAX kaydı.");
  if (!data.length) throw invalid;
  for (let start = 0; start < data.length;) {
    const space = data.indexOf(32, start);
    if (space < 0 || space - start > 9) throw invalid;
    const length = data.toString("latin1", start, space);
    if (!/^[1-9][0-9]*$/.test(length)) throw invalid;
    const end = start + Number(length);
    if (end <= space + 3 || end > data.length || data[end - 1] !== 10) throw invalid;
    const record = data.subarray(space + 1, end - 1);
    const equals = record.indexOf(61);
    if (equals < 1 || record.includes(0)) throw invalid;
    const key = record.toString("utf8", 0, equals);
    // Boyut ve sparse uzantıları sonraki başlık konumunu veya dosya adını değiştirebilir.
    if (/[\s=]/.test(key) || key === "size" || key.startsWith("GNU.sparse.")) throw invalid;
    if (key === "path" || key === "linkpath") {
      if (equals + 1 === record.length || members.length >= 250_000) throw invalid;
      members.push({ name: record.toString("utf8", equals + 1), special: key === "linkpath" });
    }
    start = end;
  }
}

export interface ArchiveMember {
  name: string;
  /**
   * Sembolik/sabit bag, aygit veya FIFO. Bunlar acilmaz: baska bir dizini
   * gosteren bir bag, icinden gecilerek domain disina yazmaya yarar.
   */
  special: boolean;
}

/** Tar tur isaretleri: normal dosya, klasor ve yalnizca ust veri tasiyanlar. */
const TAR_PLAIN_TYPES = new Set(["0", "\0", "7", "5"]);
const TAR_METADATA_TYPES = new Set(["L", "x", "g"]);

function readNulString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

function readOctal(buffer: Buffer, start: number, length: number): number {
  const text = readNulString(buffer, start, length).trim();
  if (!text) return 0;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

/** gzip'lenmiş tar içindeki üyeler. */
export function listTarGzMembers(gzipped: Buffer): ArchiveMember[] {
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(gzipped, { maxOutputLength: MAX_TAR_BYTES });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("Açılmış arşiv 256 MiB sınırını aşıyor.");
    }
    throw error;
  }
  const members: ArchiveMember[] = [];

  for (let offset = 0; offset + TAR_BLOCK <= tar.length; ) {
    const header = tar.subarray(offset, offset + TAR_BLOCK);
    // İki ardışık boş blok arşivin sonudur.
    if (header.every((byte) => byte === 0)) break;

    const name = readNulString(header, 0, 100);
    const prefix = readNulString(header, 345, 155);
    const size = readOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156]);

    if (offset + TAR_BLOCK + size > tar.length) throw new Error("Eksik tar verisi.");
    if (typeflag === "x" || typeflag === "g") {
      readPax(tar.subarray(offset + TAR_BLOCK, offset + TAR_BLOCK + size), members);
    }
    if (name) {
      members.push({
        name: prefix ? `${prefix}/${name}` : name,
        special: !TAR_PLAIN_TYPES.has(typeflag) && !TAR_METADATA_TYPES.has(typeflag),
      });
    }

    // GNU uzun-ad girdisi ('L'): adı bir sonraki veri bloğunda taşır.
    if (typeflag === "L") {
      const longName = readNulString(tar, offset + TAR_BLOCK, size);
      if (longName) members.push({ name: longName, special: false });
    }

    offset += TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }

  return members;
}

/** ZIP merkezi dizininden üyeler. */
export function listZipMembers(zip: Buffer): ArchiveMember[] {
  // End of Central Directory imzasını sondan geriye doğru ara (yorum alanı
  // 64 KB'a kadar olabilir).
  const EOCD_SIGNATURE = 0x06054b50;
  let eocd = -1;
  const searchFrom = Math.max(0, zip.length - 66_000);
  for (let i = zip.length - 22; i >= searchFrom; i--) {
    if (zip.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("ZIP merkezi dizini bulunamadı.");

  const entryCount = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const members: ArchiveMember[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > zip.length) break;
    if (zip.readUInt32LE(offset) !== 0x02014b50) break;

    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);

    // Dis ozniteligin ust 16 biti Unix kipidir; tur bitleri 0 ise (Windows'ta
    // uretilmis ZIP) girdi normal dosya veya klasordur.
    const fileType = (zip.readUInt32LE(offset + 38) >>> 16) & 0o170000;
    members.push({
      name: zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8"),
      special: fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return members;
}

export async function listArchiveMembers(
  kind: "zip" | "tar.gz",
  archivePath: string,
): Promise<ArchiveMember[]> {
  const file = await fs.open(archivePath, "r");
  let buffer: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_ARCHIVE_BYTES) throw new Error("Arşiv 64 MiB sınırını aşıyor.");
    buffer = await file.readFile();
  } finally {
    await file.close();
  }
  return kind === "zip" ? listZipMembers(buffer) : listTarGzMembers(buffer);
}
