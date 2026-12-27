import fsSync from "node:fs";
import type { Readable } from "node:stream";
import * as files from "./files.js";
import { SITE_OPS, type SiteRequest, type SiteResponse } from "./site-ops.js";
import { isIsolated, spawnSiteWorker } from "./site-user.js";

/**
 * Dosya yöneticisinin kapısı: izole sitelerde her işlem sitenin KENDİ
 * kullanıcısıyla çalışan bir işçide yapılır.
 *
 * Panel kullanıcısı bu dizinde kendi yetkisiyle çalışsaydı, site denetim ile
 * açma arasında bir klasörü sembolik bağla değiştirip panelin sırlarını
 * okutabilirdi. İşçinin yetkisi sitenin yetkisinden fazla olmadığı için kazanç
 * yoktur; dosyaların sahibi de kendiliğinden doğru olur.
 */

// Her işçi ayrı bir Node süreci: küçük sunucuda belleği taşırmasın.
const MAX_WORKERS = 4;
export function slots(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async acquire(): Promise<void> {
      if (active < limit) active += 1;
      else await new Promise<void>((resolve) => waiting.push(resolve));
    },
    release(): void {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    },
  };
}
const operations = slots(MAX_WORKERS);
// Ayrı sıra: uzun süren aktarımlar klasör listelemeyi bekletmesin.
const transfers = slots(MAX_WORKERS);

const MAX_HEADER_BYTES = 64 * 1024 * 1024;

/** Yanıtın ilk satırını okur; gövdenin başlamış kısmını akışa geri koyar. */
function readHeader(child: ReturnType<typeof spawnSiteWorker>): Promise<SiteResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    const failed = (reason: string) =>
      reject(new files.FileOpError(`Dosya işlemi başlatılamadı: ${reason.trim().slice(0, 300) || "yanıt yok"}`, 500));
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString();
    });
    child.on("error", (err) => failed(err.message));
    const onEnd = () => failed(stderr);
    const onReadable = () => {
      let chunk: Buffer | null;
      while ((chunk = child.stdout.read() as Buffer | null) !== null) {
        const newline = chunk.indexOf(10);
        chunks.push(newline < 0 ? chunk : chunk.subarray(0, newline));
        size += chunk.length;
        if (newline < 0) {
          if (size > MAX_HEADER_BYTES) return failed("yanıt çok büyük");
          continue;
        }
        child.stdout.off("readable", onReadable);
        child.stdout.off("end", onEnd);
        if (newline + 1 < chunk.length) child.stdout.unshift(chunk.subarray(newline + 1));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as SiteResponse);
        } catch {
          failed("yanıt anlaşılamadı");
        }
        return;
      }
    };
    child.stdout.on("readable", onReadable);
    child.stdout.on("end", onEnd);
  });
}

async function call(
  domainName: string,
  request: SiteRequest,
  body?: AsyncIterable<Buffer | string>,
): Promise<{ result: unknown; rest: Readable }> {
  const child = spawnSiteWorker(domainName);
  // İşçi reddedip erken kapanırsa EPIPE gelir; asıl sebep yanıttadır.
  child.stdin.on("error", () => {});
  const header = readHeader(child);
  header.catch(() => {});
  child.stdin.write(`${JSON.stringify(request)}\n`);
  try {
    if (body) {
      // Uzunluk önekli parçalar + kapanış işareti: bağlantı yarıda koparsa işçi
      // bunu "dosya bitti" sanmaz, yarım dosyayı siler.
      for await (const data of body) {
        const chunk = typeof data === "string" ? Buffer.from(data) : data;
        if (chunk.length === 0 || !child.stdin.writable) continue;
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length);
        child.stdin.write(length);
        if (!child.stdin.write(chunk)) {
          await new Promise<void>((resolve) => {
            const go = () => {
              child.stdin.off("drain", go);
              child.stdin.off("close", go);
              resolve();
            };
            child.stdin.on("drain", go);
            child.stdin.on("close", go);
          });
        }
      }
      if (child.stdin.writable) child.stdin.write(Buffer.alloc(4));
    }
  } finally {
    // Gövde yarıda koparsa da kapanır: işçi kapanış işareti görmeyince yarım dosyayı siler.
    child.stdin.end();
  }
  const response = await header;
  if (!response.ok) throw new files.FileOpError(response.error, response.status);
  return { result: response.result, rest: child.stdout };
}

function routed<K extends keyof typeof SITE_OPS>(op: K): (typeof SITE_OPS)[K] {
  const run = async (domainName: string, ...args: unknown[]) => {
    if (!isIsolated(domainName)) {
      return (SITE_OPS[op] as (...all: unknown[]) => Promise<unknown>)(domainName, ...args);
    }
    await operations.acquire();
    try {
      const { result, rest } = await call(domainName, { op, args });
      rest.resume();
      return result;
    } finally {
      operations.release();
    }
  };
  return run as unknown as (typeof SITE_OPS)[K];
}

export const createEntry = routed("createEntry");
export const deleteEntries = routed("deleteEntries");
export const deleteEntry = routed("deleteEntry");
export const extractArchive = routed("extractArchive");
export const listDirectory = routed("listDirectory");
export const readFileContent = routed("readFileContent");
export const renameEntry = routed("renameEntry");
export const updateFileContent = routed("updateFileContent");

export async function saveUploadedStream(
  domainName: string,
  dirRelPath: string,
  relativeName: string,
  stream: Readable,
): Promise<{ name: string; size: number }> {
  if (!isIsolated(domainName)) return files.saveUploadedStream(domainName, dirRelPath, relativeName, stream);
  await transfers.acquire();
  try {
    const { result, rest } = await call(domainName, { op: "upload", args: [dirRelPath, relativeName] }, stream);
    rest.resume();
    return result as { name: string; size: number };
  } finally {
    transfers.release();
  }
}

export async function openDownload(
  domainName: string,
  relPath: string,
): Promise<{ fileName: string; size: number; stream: Readable }> {
  if (!isIsolated(domainName)) {
    const { absolutePath, fileName, size } = await files.resolveDownloadTarget(domainName, relPath);
    return { fileName, size, stream: fsSync.createReadStream(absolutePath) };
  }
  await transfers.acquire();
  const { result, rest } = await call(domainName, { op: "download", args: [relPath] }).catch((err: unknown) => {
    transfers.release();
    throw err;
  });
  rest.once("close", () => transfers.release());
  return { ...(result as { fileName: string; size: number }), stream: rest };
}
