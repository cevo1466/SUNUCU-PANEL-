import * as dns from "node:dns/promises";
import * as net from "node:net";
import * as tls from "node:tls";
import { env } from "../env.js";
import { checkMailDns, type MailDnsEntry } from "./mail-dns.js";

/**
 * E-posta sağlığı: her satır o an yapılan bir ölçümdür. Ölçülemeyen satır
 * "bakilamadi" olur; sorunsuz sayılmaz.
 */
export type HealthState = "ok" | "warn" | "err" | "unknown";
export interface HealthCheck {
  key: string;
  label: string;
  state: HealthState;
  detail: string;
}

const TIMEOUT_MS = 8_000;
const missing = (err: unknown) => ["ENOTFOUND", "ENODATA"].includes((err as { code?: string }).code ?? "");
const reason = (err: unknown) => (err as { code?: string }).code ?? (err as Error).message;

/** Sunucunun ters DNS kaydı: ad hem var olmalı hem aynı IP'ye geri çözülmeli. */
export async function checkPtr(ip: string | undefined): Promise<HealthCheck> {
  const row = (state: HealthState, detail: string): HealthCheck => ({ key: "ptr", label: "Ters DNS (PTR)", state, detail });
  if (!ip) return row("unknown", "Sunucunun genel IP adresi panelde tanımlı değil.");
  let names: string[];
  try {
    names = await dns.reverse(ip);
  } catch (err) {
    if (!missing(err)) return row("unknown", `Kontrol edilemedi: ${reason(err)}`);
    names = [];
  }
  if (names.length === 0) return row("err", `${ip} için kayıt yok. Sunucu sağlayıcınızın panelinden, mail.alanadiniz gibi bu sunucuya çözülen bir ad yazın.`);
  for (const name of names) {
    const back: string[] = await (net.isIPv6(ip) ? dns.resolve6(name) : dns.resolve4(name)).catch(() => [] as string[]);
    if (back.includes(ip)) return row("ok", `${ip} → ${name}`);
  }
  return row("warn", `${ip} → ${names[0]}, ama bu ad aynı adrese geri çözülmüyor. Birçok sunucu bunu güvensiz sayar.`);
}

/** Posta istemcilerine sunulan sertifika (IMAPS ve SMTPS), alan adının mail. adıyla. */
export function checkMailCertificate(host: string, port: number, label: string): Promise<HealthCheck> {
  return new Promise((resolve) => {
    const done = (state: HealthState, detail: string) => {
      socket.destroy();
      resolve({ key: `tls-${port}`, label, state, detail });
    };
    // Sertifika bilerek reddedilmeden okunur: amaç neden geçersiz olduğunu göstermek.
    const socket = tls.connect({ host: "127.0.0.1", port, servername: host, rejectUnauthorized: false, timeout: TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate();
      if (!cert?.valid_to) return done("unknown", "Kontrol edilemedi: sunucu sertifika sunmadı.");
      const days = Math.floor((Date.parse(cert.valid_to) - Date.now()) / 86_400_000);
      if (tls.checkServerIdentity(host, cert)) return done("warn", `${host} için sertifika yok; posta programları uyarı gösterir. SSL sayfasından kurun.`);
      if (days < 0) return done("err", "Sertifikanın süresi doldu.");
      if (!socket.authorized) return done("warn", `Sertifikaya güvenilmiyor: ${String(socket.authorizationError)}`);
      return done(days < 14 ? "warn" : "ok", `${days} gün geçerli`);
    });
    socket.on("timeout", () => done("unknown", "Kontrol edilemedi: yanıt gelmedi."));
    socket.on("error", (err) => done("unknown", `Kontrol edilemedi: ${reason(err)}`));
  });
}

const DNS_HELP: Record<MailDnsEntry["kind"], string> = {
  "mail-a": "Posta programları sunucuyu bulamaz.",
  mx: "Dışarıdan bu alan adına posta gelmez.",
  spf: "Gönderdiğiniz iletiler sahte sayılabilir.",
  dkim: "Gönderdiğiniz iletilerin imzası doğrulanamaz.",
  dmarc: "Gmail ve Yahoo toplu gönderimde bu kaydı ister.",
};

export async function domainMailHealth(domain: string): Promise<HealthCheck[]> {
  const host = `mail.${domain}`;
  const [{ entries }, ...certificates] = await Promise.all([
    checkMailDns(domain),
    checkMailCertificate(host, 465, "SMTP sertifikası"),
    checkMailCertificate(host, 993, "IMAP sertifikası"),
  ]);
  return [
    ...entries.map((entry): HealthCheck => {
      const base = { key: entry.kind, label: entry.label };
      if (entry.state === "bakilamadi") return { ...base, state: "unknown", detail: `Kontrol edilemedi: ${entry.error ?? ""}` };
      if (entry.state === "eksik") return { ...base, state: entry.kind === "dmarc" ? "warn" : "err", detail: `Kayıt yok. ${DNS_HELP[entry.kind]}` };
      return { ...base, state: "ok", detail: entry.found ?? "" };
    }),
    ...certificates,
  ];
}

export const serverMailHealth = async () => ({ ip: env.SERVER_PUBLIC_IP ?? null, checks: [await checkPtr(env.SERVER_PUBLIC_IP)] });

/**
 * Ücretsiz ve ticari kullanıma açık listeler. Spamhaus bilerek yoktur: ücretsiz
 * sorgusu ticari kullanımı kapsamaz, arayüz oranın kendi sayfasına yönlendirir.
 */
const BLOCKLISTS = [
  { zone: "bl.spamcop.net", label: "SpamCop" },
  { zone: "psbl.surriel.com", label: "PSBL" },
];

export async function checkBlocklist(ip: string, zone: string, label: string, resolve: (host: string) => Promise<string[]> = dns.resolve4): Promise<HealthCheck> {
  const row = (state: HealthState, detail: string): HealthCheck => ({ key: zone, label: `Kara liste: ${label}`, state, detail });
  if (!net.isIPv4(ip)) return row("unknown", "Kontrol edilemedi: yalnız IPv4 adresi sorgulanabilir.");
  const reversed = ip.split(".").reverse().join(".");
  try {
    // RFC 5782: 127.0.0.2 her listede kayıtlıdır. Yanıt gelmiyorsa liste bu sunucuya
    // cevap vermiyor demektir; "listede değil" sonucuna güvenilemez.
    const probe = await resolve(`2.0.0.127.${zone}`).catch((err: unknown) => { if (missing(err)) return []; throw err; });
    if (!probe.some((address) => address.startsWith("127.0.0."))) return row("unknown", "Kontrol edilemedi: liste bu sunucunun sorgularını yanıtlamıyor.");
    const found = await resolve(`${reversed}.${zone}`);
    return found.some((address) => address.startsWith("127.0.0.")) ? row("err", `${ip} bu listede. Gönderimleri inceleyin, sonra listenin sitesinden çıkarma isteyin.`) : row("unknown", "Kontrol edilemedi: beklenmeyen yanıt.");
  } catch (err) {
    return missing(err) ? row("ok", "Listede değil") : row("unknown", `Kontrol edilemedi: ${reason(err)}`);
  }
}

/** 25 numaralı porttan dışarı çıkılabiliyor mu? Yalnız bağlanıp karşılamayı okur, ileti göndermez. */
function checkOutbound(): Promise<HealthCheck> {
  const target = "gmail-smtp-in.l.google.com";
  return new Promise((resolve) => {
    const done = (state: HealthState, detail: string) => {
      socket.destroy();
      resolve({ key: "port25", label: "Dışarı gönderim (port 25)", state, detail });
    };
    const socket = net.connect({ host: target, port: 25, timeout: TIMEOUT_MS });
    socket.once("data", (data) => (data.toString("latin1").startsWith("220") ? done("ok", "Açık") : done("warn", "Bağlanıldı ama karşı sunucu iletiyi kabul etmeye hazır değil.")));
    socket.on("timeout", () => done("err", "Kapalı görünüyor. Sunucu sağlayıcınızdan 25 numaralı portun açılmasını isteyin."));
    socket.on("error", (err) => (missing(err) || reason(err) === "EAI_AGAIN" ? done("unknown", "Kontrol edilemedi: ad çözülemedi.") : done("err", `Bağlanılamadı (${reason(err)}). Sunucu sağlayıcınızdan 25 numaralı portun açılmasını isteyin.`)));
  });
}

/** Sunucunun adresini üçüncü taraflara bildirir; yalnız kullanıcı isteyince çalışır. */
export async function externalMailHealth(): Promise<HealthCheck[]> {
  const ip = env.SERVER_PUBLIC_IP;
  return Promise.all([checkOutbound(), ...(ip ? BLOCKLISTS.map(({ zone, label }) => checkBlocklist(ip, zone, label)) : [])]);
}
