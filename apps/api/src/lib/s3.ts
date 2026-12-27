import crypto from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";

/**
 * S3 uyumlu depo için yalnız gereken altı işlem (AWS Signature V4).
 *
 * Resmî SDK'nın yerine: yüzlerce paket getiriyor, burada ise yazma, okuma,
 * listeleme ve silme yeterli. Adres biçimi path-style; AWS, Cloudflare R2,
 * Backblaze B2, Hetzner ve MinIO türevlerinin hepsi bunu kabul eder.
 */
export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

export interface S3Object {
  key: string;
  size: number;
}

export class S3Error extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "S3Error";
  }
}

/** En küçük parça boyutu; bellekte aynı anda tek parça durur. S3 en az 5 MB ister. */
const MIN_PART = 8 * 1024 * 1024;
/** S3 bir dosyada en çok 10.000 parça kabul eder; büyük dosyada parça büyür. */
const MAX_PARTS = 9_000;
const EMPTY = Buffer.alloc(0);
const ATTEMPTS = 3;

const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();
const encode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const MESSAGES: Record<string, string> = {
  InvalidAccessKeyId: "Erişim anahtarı tanınmadı.",
  SignatureDoesNotMatch: "Gizli anahtar veya bölge yanlış.",
  AccessDenied: "Bu anahtarın depoya yazma, okuma, listeleme ve silme yetkisi olmalı.",
  NoSuchBucket: "Depo (bucket) bulunamadı.",
  PermanentRedirect: "Depo başka bir bölgede; bölge adını düzeltin.",
  AuthorizationHeaderMalformed: "Bölge adı yanlış.",
  RequestTimeTooSkewed: "Sunucunun saati yanlış; saat ayarını düzeltin.",
  QuotaExceeded: "Dış depoda yer kalmadı.",
};

/** İmza başlıkları. Ayrı durur ki AWS'nin yayımladığı örnekle sınanabilsin. */
export function signRequest(
  config: Pick<S3Config, "region" | "accessKey" | "secretKey">,
  request: { method: string; url: URL; payloadHash: string; headers?: Record<string, string> },
  now: Date = new Date(),
): Record<string, string> {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${stamp.slice(0, 8)}/${config.region}/s3/aws4_request`;
  const headers: Record<string, string> = {
    ...request.headers,
    host: request.url.host,
    "x-amz-content-sha256": request.payloadHash,
    "x-amz-date": stamp,
  };
  const names = Object.keys(headers).sort();
  const canonical = [
    request.method,
    request.url.pathname,
    request.url.search.slice(1),
    ...names.map((name) => `${name}:${headers[name].trim()}`),
    "",
    names.join(";"),
    request.payloadHash,
  ].join("\n");
  const key = ["aws4_request", "s3", config.region, stamp.slice(0, 8)].reduceRight<string | Buffer>(
    (secret, part) => hmac(secret, part),
    `AWS4${config.secretKey}`,
  );
  const signature = hmac(key, ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n")).toString("hex");
  const { host: _host, ...sent } = headers;
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

function toError(status: number, xml: string): S3Error {
  const code = tag(xml, "Code") ?? (status === 301 ? "PermanentRedirect" : status === 403 ? "AccessDenied" : `HTTP ${status}`);
  return new S3Error(MESSAGES[code] ?? `Dış depo isteği reddetti (${code}).`, status, code);
}

export function s3Client(config: S3Config) {
  const base = `${config.endpoint.replace(/\/+$/, "")}/${encode(config.bucket)}`;

  async function send(
    method: string,
    key: string,
    query: Record<string, string> = {},
    body: Buffer = EMPTY,
  ): Promise<Response> {
    const search = Object.keys(query)
      .sort()
      .map((name) => `${encode(name)}=${encode(query[name])}`)
      .join("&");
    const path = key ? `/${key.split("/").map(encode).join("/")}` : "";
    const url = new URL(`${base}${path}${search ? `?${search}` : ""}`);
    const payloadHash = sha256(body);
    for (let attempt = 1; ; attempt++) {
      let failure: S3Error;
      try {
        const response = await fetch(url, {
          method,
          headers: signRequest(config, { method, url, payloadHash }),
          body: method === "PUT" || method === "POST" ? (body as unknown as BodyInit) : undefined,
          redirect: "manual",
        });
        if (response.ok) return response;
        failure = toError(response.status, await response.text());
        if (response.status < 500 && response.status !== 429) throw failure;
      } catch (err) {
        if (err instanceof S3Error && err.status !== 0 && err.status < 500 && err.status !== 429) throw err;
        const cause = (err as { cause?: { code?: string } }).cause?.code;
        failure = err instanceof S3Error ? err : new S3Error(`Dış depoya ulaşılamadı${cause ? ` (${cause})` : ""}.`, 0, cause ?? "NETWORK");
      }
      if (attempt === ATTEMPTS) throw failure;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt ** 2));
    }
  }

  async function multipart(key: string, first: Buffer, rest: AsyncIterator<Buffer>): Promise<number> {
    const uploadId = tag(await (await send("POST", key, { uploads: "" })).text(), "UploadId");
    if (!uploadId) throw new S3Error("Dış depo parçalı yüklemeyi başlatmadı.", 502, "NoUploadId");
    try {
      const etags: string[] = [];
      let size = 0;
      for (let part: IteratorResult<Buffer> = { done: false, value: first }; !part.done; part = await rest.next()) {
        const response = await send("PUT", key, { partNumber: String(etags.length + 1), uploadId }, part.value);
        etags.push(response.headers.get("etag") ?? "");
        size += part.value.length;
      }
      const xml = etags
        .map((etag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${etag.replace(/&/g, "&amp;")}</ETag></Part>`)
        .join("");
      const done = await send(
        "POST",
        key,
        { uploadId },
        Buffer.from(`<CompleteMultipartUpload>${xml}</CompleteMultipartUpload>`),
      );
      // Bu uç, başarısızlığı da 200 ile bildirebilir.
      const answer = await done.text();
      if (answer.includes("<Error>")) throw toError(502, answer);
      return size;
    } catch (err) {
      // Yarım kalan parçalar depoda yer tutup ücret yazmasın.
      await send("DELETE", key, { uploadId }).catch(() => {});
      throw err;
    }
  }

  return {
    async put(key: string, body: Buffer): Promise<void> {
      await send("PUT", key, {}, body);
    },
    /**
     * Akışı parça parça yazar; tamamlanmadan dosya depoda görünmez.
     * @param expected Yaklaşık boyut; yalnız parça boyutunu seçmek için.
     */
    async upload(key: string, source: AsyncIterable<Buffer>, expected = 0): Promise<number> {
      const partSize = Math.max(MIN_PART, Math.ceil(expected / MAX_PARTS));
      const parts = rechunk(source, partSize)[Symbol.asyncIterator]();
      const first = await parts.next();
      const body = first.done ? EMPTY : first.value;
      if (body.length === partSize) return multipart(key, body, parts);
      await send("PUT", key, {}, body);
      return body.length;
    },
    async get(key: string): Promise<Readable> {
      const response = await send("GET", key);
      return response.body ? Readable.fromWeb(response.body as ReadableStream) : Readable.from([]);
    },
    async list(prefix: string): Promise<S3Object[]> {
      const objects: S3Object[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { "list-type": "2", prefix };
        if (token) query["continuation-token"] = token;
        const xml = await (await send("GET", "", query)).text();
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = tag(item, "Key");
          if (key) objects.push({ key, size: Number(tag(item, "Size") ?? 0) });
        }
        token = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : undefined;
      } while (token);
      return objects;
    },
    async remove(key: string): Promise<void> {
      await send("DELETE", key);
    },
  };
}

/**
 * Akışı tam `size` baytlık parçalara böler; yalnız sonuncusu daha kısa olabilir.
 *
 * İki tampon dönüşümlü kullanılır (küçük sunucuda bellek şişmesin): bir parça,
 * kendisinden sonraki İKİNCİ parça istenene kadar geçerlidir.
 */
export async function* rechunk(source: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  const buffers = [Buffer.allocUnsafeSlow(size), Buffer.allocUnsafeSlow(size)];
  let filled = 0;
  for await (const piece of source) {
    let at = 0;
    while (at < piece.length) {
      const copied = piece.copy(buffers[0], filled, at);
      at += copied;
      filled += copied;
      if (filled === size) {
        yield buffers[0];
        buffers.reverse();
        filled = 0;
      }
    }
  }
  if (filled) yield buffers[0].subarray(0, filled);
}
