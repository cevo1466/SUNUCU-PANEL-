import http from "node:http";
import https from "node:https";
import { NGINX_ADDRESS } from "./served-cert.js";

/** Sayfanın güncellemeden önce ve sonra karşılaştırılan izi. */
export interface PageProbe {
  path: string;
  status: number;
  location: string | null;
  title: string;
  headings: string[];
  words: number;
  images: number;
  forms: number;
  /** HTML sonuna kadar geldi mi? Çıktı başladıktan sonraki PHP hatasında durum kodu 200 kalır. */
  complete: boolean;
  /** Aynı sitedeki CSS ve JS dosyaları. */
  assets: string[];
  broken_assets: string[];
  fatal: string | null;
  error?: string;
}
export interface PageProblem {
  page: string;
  /** fail: canlıya geçirilmez. review: insan bakmalı. */
  level: "fail" | "review";
  message: string;
}

export interface Fetched {
  status: number;
  location: string | null;
  type: string;
  body: string;
}
export type Fetcher = (path: string) => Promise<Fetched>;

const MAX_BODY = 3_000_000;
function get(options: https.RequestOptions, secure: boolean): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const request = (secure ? https : http).request({ ...options, method: "GET", timeout: 60_000 }, (response) => {
      const parts: Buffer[] = [];
      let size = 0;
      response.on("data", (part: Buffer) => {
        size += part.length;
        if (size <= MAX_BODY) parts.push(part);
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, location: response.headers.location ?? null, type: response.headers["content-type"] ?? "", body: Buffer.concat(parts).toString("utf8") }));
    });
    request.on("timeout", () => request.destroy(new Error("site 60 saniyede yanıt vermedi")));
    request.on("error", reject);
    request.end();
  });
}
/** Canlı siteye, internete çıkmadan kendi Nginx'imiz üzerinden. */
export const liveFetcher = (host: string, secure: boolean): Fetcher => (path) =>
  get({ host: NGINX_ADDRESS, port: secure ? 443 : 80, path, servername: host, rejectUnauthorized: false, headers: { host, "user-agent": "StudioPanel-Kontrol" } }, secure);
export const localFetcher = (url: string): Fetcher => (path) =>
  get({ host: "127.0.0.1", port: Number(new URL(url).port), path, headers: { host: new URL(url).host, "user-agent": "StudioPanel-Kontrol" } }, false);

const FATAL: Array<[RegExp, string]> = [
  [/<b>(?:PHP )?(?:Fatal|Parse) error<\/b>|^(?:PHP )?(?:Fatal|Parse) error:/im, "PHP hatası"],
  [/There has been a critical error on (?:this|your) website|class="wp-die-message"[^>]*>[\s\S]{0,200}kritik (?:bir )?(?:hata|sorun)|Sitenizde kritik bir (?:hata|sorun)|Bu sitede (?:kritik|ciddi) bir (?:hata|sorun)/i, "WordPress kritik hata sayfası"],
  [/Error establishing a database connection|Veritabanı bağlantısı kurulurken (?:bir )?hata|Veritabanı bağlantısı kurulamadı/i, "Veritabanı bağlantı hatası"],
];
export const pageFatal = (body: string): string | null => FATAL.find(([pattern]) => pattern.test(body))?.[1] ?? null;
const text = (html: string) => html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

export async function probePage(fetcher: Fetcher, path: string, origin: string): Promise<PageProbe> {
  const empty: PageProbe = { path, status: 0, location: null, title: "", headings: [], words: 0, images: 0, forms: 0, complete: false, assets: [], broken_assets: [], fatal: null };
  let answer: Fetched;
  try {
    answer = await fetcher(path);
  } catch (err) {
    return { ...empty, error: (err as Error).message };
  }
  const { body } = answer;
  const html = /html/i.test(answer.type);
  const local = (raw: string) => {
    try {
      const url = new URL(raw.replace(/&#0?38;|&amp;/g, "&"), origin + path);
      return url.origin === origin ? url.pathname + url.search : null;
    } catch {
      return null;
    }
  };
  const assets = html
    ? [...new Set([...body.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)].map((match) => /href=["']([^"']+)/i.exec(match[0])?.[1]).concat([...body.matchAll(/<script\b[^>]*src=["']([^"']+)/gi)].map((match) => match[1])).flatMap((raw) => (raw && local(raw)) || []))].slice(0, 40)
    : [];
  const broken = (await Promise.all(assets.map(async (asset) => ((await fetcher(asset).catch(() => null))?.status ?? 0) >= 400 || null ? asset : null))).filter((asset): asset is string => asset !== null);
  return {
    path,
    status: answer.status,
    location: answer.location && (local(answer.location) ?? answer.location),
    title: text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? "").slice(0, 200),
    headings: html ? [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((match) => text(match[1]).slice(0, 200)).slice(0, 5) : [],
    words: html ? text(body).split(" ").filter(Boolean).length : 0,
    images: (body.match(/<img\b/gi) ?? []).length,
    forms: (body.match(/<form\b/gi) ?? []).length,
    complete: /<\/html>\s*(?:<!--[\s\S]*-->\s*)?$/i.test(body.slice(-2000)),
    assets,
    broken_assets: broken,
    fatal: pageFatal(body),
  };
}

export async function probePages(fetcher: Fetcher, pages: Record<string, string>, origin: string): Promise<Record<string, PageProbe>> {
  const out: Record<string, PageProbe> = {};
  for (const [name, path] of Object.entries(pages)) out[name] = await probePage(fetcher, path, origin);
  return out;
}

const withoutQuery = (asset: string) => asset.split("?")[0];

/** Güncellemeden önce de bozuk olan sayfa güncellemenin suçu değildir; yalnız yeni bozulma sayılır. */
export function comparePages(before: Record<string, PageProbe>, after: Record<string, PageProbe>): PageProblem[] {
  const problems: PageProblem[] = [];
  for (const [page, now] of Object.entries(after)) {
    const old = before[page];
    if (!old) continue;
    const add = (level: PageProblem["level"], message: string) => problems.push({ page: now.path, level, message });
    const healthy = old.status > 0 && old.status < 400 && !old.fatal;
    if (now.error || now.status === 0) {
      if (healthy) add("fail", `Sayfa yanıt vermiyor: ${now.error ?? "boş yanıt"}`);
      continue;
    }
    if (now.fatal && !old.fatal) add("fail", now.fatal);
    else if (now.status >= 400 && healthy) add("fail", `Sayfa ${old.status} yerine ${now.status} döndürüyor.`);
    else if (healthy && now.status >= 300 && now.status < 400 && old.status < 300) add("review", `Sayfa artık yönlendiriyor: ${now.location ?? ""}`);
    if (!healthy || now.status >= 300) continue;
    if (old.complete && !now.complete) add("fail", "Sayfa yarıda kesiliyor; gövde yazılırken PHP hatası oluşmuş.");
    if (old.words >= 30 && now.words < old.words * 0.3) add("fail", `İçeriğin çoğu kayboldu (${old.words} kelimeden ${now.words} kaldı).`);
    else if (old.words >= 30 && now.words < old.words * 0.7) add("review", `İçerik azaldı (${old.words} kelimeden ${now.words}).`);
    if (old.title && !now.title) add("fail", "Sayfa başlığı kayboldu.");
    if (old.headings.length && !now.headings.length) add("review", `Ana başlık kayboldu: "${old.headings[0]}"`);
    if (old.forms > 0 && now.forms === 0) add("review", "Sayfadaki form kayboldu.");
    if (old.images >= 4 && now.images < old.images / 2) add("review", `Görsellerin çoğu kayboldu (${old.images} yerine ${now.images}).`);
    const known = new Set(old.broken_assets.map(withoutQuery));
    const broken = now.broken_assets.filter((asset) => !known.has(withoutQuery(asset)));
    if (broken.length) add(broken.some((asset) => /\.css/i.test(asset)) ? "fail" : "review", `Yüklenemeyen dosya: ${broken.slice(0, 3).map(withoutQuery).join(", ")}`);
  }
  return problems;
}
