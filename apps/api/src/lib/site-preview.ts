import crypto from "node:crypto";
import http from "node:http";
import { NGINX_ADDRESS } from "./served-cert.js";

/**
 * DNS bu sunucuya dönmeden siteye bakma. Tarayıcı panele bağlanır, panel siteyi kendi Nginx'inden ister.
 *
 * Sayfa panelin adresinden gelir ama panele ait sayılmaz: `sandbox` başlığı ona kökeni olmayan ayrı bir
 * alan verir; çerezleri, oturumu ve panel API'sini göremez. Adresteki anahtar bir saat geçerlidir.
 */
const LIFETIME_MS = 60 * 60_000, MAX_REWRITE = 8 * 1024 * 1024, MAX_LINKS = 500;
const links = new Map<string, { domain: string; until: number }>();

export function openPreview(domain: string): { path: string; expires_at: string } {
  const now = Date.now();
  for (const [token, link] of links) if (link.until < now) links.delete(token);
  if (links.size >= MAX_LINKS) links.delete(links.keys().next().value!);
  const token = crypto.randomBytes(24).toString("base64url"), until = now + LIFETIME_MS;
  links.set(token, { domain, until });
  return { path: `/api/onizleme/${token}/`, expires_at: new Date(until).toISOString() };
}

export function previewDomain(token: string): string | null {
  const link = links.get(token);
  return link && link.until > Date.now() ? link.domain : null;
}

/** Sitenin kendi adresini gösteren bağlantılar önizlemede kalır; başka siteler değişmez. */
export function rewrite(body: string, domain: string, base: string, css: boolean): string {
  const root = base.replace(/\/$/, ""), name = domain.replaceAll(".", "\\.");
  const own = new RegExp(`(?:https?:)?(\\\\?/\\\\?/)(?:www\\.)?${name}(?::\\d+)?(?=[/"'\\\\?#)\\s<]|$)`, "gi");
  let text = body.replace(own, (_match, slashes: string) => (slashes.includes("\\") ? root.replaceAll("/", "\\/") : root));
  text = text.replace(/url\(\s*(['"]?)\/(?!\/)/gi, (match, quote: string) => (match.includes(root) ? match : `url(${quote}${root}/`));
  if (css) return text;
  return text
    .replace(/(\s(?:href|src|action|poster|data-src|formaction)\s*=\s*)(["'])\/(?!\/)([^"']*)/gi, (match, attribute: string, quote: string, rest: string) => (`/${rest}`.startsWith(`${root}/`) ? match : `${attribute}${quote}${root}/${rest}`))
    .replace(/(\s(?:data-)?srcset\s*=\s*)(["'])([^"']*)\2/gi, (_match, attribute: string, quote: string, value: string) => `${attribute}${quote}${value.replace(/(^|,\s*)\/(?!\/)/g, (part, lead: string, at: number) => (value.slice(at + lead.length).startsWith(`${root}/`) ? part : `${lead}${root}/`))}${quote}`);
}

export interface PreviewAnswer {
  status: number;
  headers: Record<string, string>;
  body: Buffer | http.IncomingMessage;
}

export function fetchPreview(domain: string, url: string, base: string): Promise<PreviewAnswer> {
  return new Promise((resolve, reject) => {
    const request = http.get(
      { host: NGINX_ADDRESS, path: url, timeout: 60_000, headers: { Host: domain, "X-Forwarded-Proto": "https", "Accept-Encoding": "identity", "User-Agent": "Studio-Panel-Onizleme" } },
      (response) => {
        const type = String(response.headers["content-type"] ?? "application/octet-stream");
        const headers: Record<string, string> = {
          "content-type": type,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "x-robots-tag": "noindex, nofollow",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox allow-scripts allow-popups; frame-ancestors 'self'",
        };
        const status = response.statusCode ?? 502, location = response.headers.location;
        if (location) {
          const target = new URL(location, `https://${domain}${url}`);
          headers.location = [domain, `www.${domain}`].includes(target.hostname.toLowerCase()) ? `${base.replace(/\/$/, "")}${target.pathname}${target.search}` : target.href;
        }
        if (!/^text\/(html|css)|^application\/xhtml/.test(type)) return resolve({ status, headers, body: response });
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > MAX_REWRITE) request.destroy(new Error("Sayfa önizleme için çok büyük."));
          else parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () => {
          // Bayt kaybı olmasın diye latin1: yalnız ASCII adresler değişir.
          resolve({ status, headers, body: Buffer.from(rewrite(Buffer.concat(parts).toString("latin1"), domain, base, type.startsWith("text/css")), "latin1") });
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("Site yanıt vermedi.")));
    request.on("error", reject);
  });
}
