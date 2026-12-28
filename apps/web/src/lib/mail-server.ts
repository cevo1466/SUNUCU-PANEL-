import { request } from "./api";

export type QueueAction = "retry" | "hold" | "release" | "delete";
export type QueueName = "active" | "deferred" | "hold" | "incoming" | "maildrop";
/** Zamanlar saniye cinsindendir. */
export interface QueuedMessage {
  id: string;
  queue: QueueName;
  at: number;
  size: number;
  sender: string;
  recipients: Array<{ address: string; reason: string }>;
  recipient_count: number;
  attempts: number;
  next_at: number | null;
  expires_at: number | null;
  /** Bekletmeyi yönetici değil spam filtresi istedi. */
  spam: boolean;
}
export interface MailQueue {
  total: number;
  counts: Partial<Record<QueueName, number>>;
  messages: QueuedMessage[];
}

export interface SendLimit {
  hour: number;
  day: number;
}
export interface LimitConfig {
  enabled: boolean;
  own_domain: boolean;
  account: SendLimit;
  domain: SendLimit;
  overrides: Record<string, SendLimit>;
}
export interface MailLimits {
  config: LimitConfig;
  /** Postfix denetimi gerçekten soruyor mu? */
  attached: boolean;
  accounts: Array<SendLimit & { name: string }>;
  domains: Array<SendLimit & { name: string }>;
  refused: Array<{ account: string; reason: string; count: number; at: number }>;
  auth_failures: Array<{ account: string; address: string; count: number; last: string }>;
}
export const mailLimits = {
  read: () => request<MailLimits>("/api/mail/limits"),
  save: (config: LimitConfig) => request("/api/mail/limits", { method: "PUT", body: JSON.stringify(config) }),
};

export interface SpamConfig {
  mark: number;
  hold: number;
  lookups: boolean;
  allow: string[];
  deny: string[];
}
export interface SpamResult {
  at: string;
  id: string;
  ip: string;
  sender: string;
  recipients: string[];
  score: number;
  action: string;
  size: number;
  reasons: Array<{ name: string; score: number }>;
}
export interface SpamStatus {
  installed: boolean;
  config: SpamConfig;
  job: { state: "running" | "done" | "failed"; error: string; at: number } | null;
  running: boolean;
  /** Postfix gelen iletileri filtreye gerçekten soruyor mu? */
  attached: boolean;
  stats: { scanned: number; actions: Record<string, number> } | null;
  recent: SpamResult[];
}
export const spamFilter = {
  read: () => request<SpamStatus>("/api/mail/spam"),
  install: (config: SpamConfig) => request("/api/mail/spam/install", { method: "POST", body: JSON.stringify(config) }),
  save: (config: SpamConfig) => request("/api/mail/spam", { method: "PUT", body: JSON.stringify(config) }),
  remove: (password: string) => request("/api/mail/spam/remove", { method: "POST", body: JSON.stringify({ password }) }),
};
/** Rspamd ölçütlerinden sık görülenler; ötekiler özgün adıyla gösterilir. */
const SPAM_REASONS: Array<[RegExp, string]> = [
  [/^PANEL_DENY_/, "Engellenenler listesinde"],
  [/^R_SPF_(FAIL|SOFTFAIL)/, "SPF tutmuyor"],
  [/^R_SPF_NA|^AUTH_NA/, "Gönderen kimliği doğrulanamıyor"],
  [/^R_DKIM_REJECT/, "DKIM imzası bozuk"],
  [/^DMARC_POLICY/, "DMARC tutmuyor"],
  [/^(RBL|RECEIVED|RSPAMD_|SEM_|DBL|URIBL|SURBL|PH_SURBL)/, "Kara listede"],
  [/^(RDNS_NONE|HFILTER_HOSTNAME)/, "Ters DNS kaydı yok"],
  [/^HFILTER_HELO/, "Sunucu adı geçersiz"],
  [/^(PHISHING|HACKED_WP)/, "Oltalama bağlantısı"],
  [/^(R_)?MISSING_|^INVALID_/, "Eksik veya bozuk başlık"],
  [/^GTUBE/, "Spam deneme iletisi"],
];
export const spamReason = (name: string) => SPAM_REASONS.find(([pattern]) => pattern.test(name))?.[1] ?? name;
export const spamReasons = (item: SpamResult) => [...new Set(item.reasons.map((one) => spamReason(one.name)))];

export type HealthState = "ok" | "warn" | "err" | "unknown";
export interface HealthCheck {
  key: string;
  label: string;
  state: HealthState;
  detail: string;
}
export const mailHealth = {
  server: () => request<{ ip: string | null; checks: HealthCheck[] }>("/api/mail/health"),
  external: () => request<{ checks: HealthCheck[] }>("/api/mail/health/external"),
  domain: (id: number) => request<{ checks: HealthCheck[] }>(`/api/mail/health/domains/${id}`),
};

export interface Delivery {
  at: number;
  id: string;
  direction: "in" | "out";
  /** null: gönderenin satırı günlükten düşmüş. */
  sender: string | null;
  recipient: string;
  size: number | null;
  relay: string;
  state: string;
  code: string;
  reason: string;
}
export type DeliveryFilter = "all" | "out" | "in" | "problem";
export const mailDeliveries = () => request<{ deliveries: Delivery[] }>("/api/mail/deliveries");
export function filterDeliveries(rows: Delivery[], filter: DeliveryFilter, search: string): Delivery[] {
  const wanted = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (filter === "all" || (filter === "problem" ? row.state !== "sent" : row.direction === filter)) &&
      (!wanted || [row.id, row.sender ?? "", row.recipient, row.relay, row.reason].some((text) => text.toLowerCase().includes(wanted))),
  );
}

export const mailQueue = {
  list: () => request<MailQueue>("/api/mail/queue"),
  log: (id: string) => request<{ lines: string[] }>(`/api/mail/queue/${id}/log`),
  act: (action: QueueAction, items: QueuedMessage[], password?: string) =>
    request<{ done: number; gone: number }>("/api/mail/queue/actions", {
      method: "POST",
      body: JSON.stringify({ action, items: items.map(({ id, at }) => ({ id, at })), password }),
    }),
};

export function filterQueue(messages: QueuedMessage[], queue: QueueName | "all", search: string): QueuedMessage[] {
  const wanted = search.trim().toLowerCase();
  return messages.filter(
    (item) =>
      (queue === "all" || item.queue === queue) &&
      (!wanted || [item.id, item.sender, ...item.recipients.flatMap((one) => [one.address, one.reason])].some((text) => text.toLowerCase().includes(wanted))),
  );
}

/** RFC 3463 genişletilmiş kodları; sık görülenler. */
const CODES: Record<string, string> = {
  "1.1": "Alıcı adresi yok. Adresi kontrol edin.",
  "1.2": "Alıcının alan adı bulunamadı.",
  "1.8": "Alıcı sunucu, gönderen alan adını geçersiz buldu. Gönderen alan adının DNS kayıtlarını kontrol edin.",
  "2.1": "Alıcının posta kutusu kapalı.",
  "2.2": "Alıcının posta kutusu dolu.",
  "2.3": "İleti, alıcının izin verdiğinden büyük.",
  "3.4": "İleti, alıcı sunucunun izin verdiğinden büyük.",
  "3.0": "Alıcı sunucunun posta sistemi şu an çalışmıyor.",
  "4.1": "Alıcı sunucuya bağlanılamadı.",
  "4.2": "Alıcı sunucu bağlantıyı yarıda kesti.",
  "4.3": "Alıcının DNS kayıtları okunamadı.",
  "4.4": "Alıcının posta sunucusu bulunamadı (MX kaydı).",
  "4.7": "İleti çok uzun süre teslim edilemedi.",
  "7.0": "Alıcı sunucu güvenlik kuralı nedeniyle kabul etmedi.",
  "7.1": "Alıcı sunucu güvenlik kuralı veya kara liste nedeniyle kabul etmedi.",
  "7.23": "SPF denetimi başarısız. Alan adının SPF kaydına bu sunucuyu ekleyin.",
  "7.20": "DKIM imzası doğrulanamadı.",
  "7.25": "Sunucunun ters DNS (PTR) kaydı eksik veya uyumsuz. Sunucu sağlayıcınızdan düzeltilmesini isteyin.",
  "7.26": "SPF, DKIM veya DMARC doğrulaması eksik.",
};
/** Kodsuz ya da genel kodlu yanıtlarda metne bakılır; ilk uyan geçerlidir. */
const TEXTS: Array<[RegExp, string]> = [
  [/greylist|grey-list|graylist/i, "Alıcı sunucu ilk denemeyi bilerek erteledi (gri liste). Kendiliğinden yeniden denenir, bir şey yapmayın."],
  [/spamhaus|barracuda|blocklist|blacklist|block list|black list|\bRBL\b|DNSBL|spamcop/i, "Sunucunun IP adresi bir kara listede. Yanıttaki listeden çıkarma isteyin ve gönderimi inceleyin."],
  [/reverse dns|\bPTR\b|rdns/i, CODES["7.25"]],
  [/\bDMARC\b/i, CODES["7.26"]],
  [/\bSPF\b/i, CODES["7.23"]],
  [/\bDKIM\b/i, CODES["7.20"]],
  [/rate limit|too many|throttl|try again later/i, "Alıcı sunucu gönderim hızını sınırladı. Kendiliğinden yeniden denenir."],
  [/Connection timed out|Connection refused|Network is unreachable|No route to host/i, "Alıcı sunucuya bağlanılamadı. Bütün iletilerde görülüyorsa sağlayıcınız 25 numaralı portu kapatmış olabilir."],
  [/Host or domain name not found|Name service error/i, "Alıcının alan adı DNS'te bulunamadı. Adresi kontrol edin."],
  [/quota|mailbox (is )?full/i, CODES["2.2"]],
  [/TLS|certificate/i, "Alıcı sunucuyla şifreli bağlantı kurulamadı."],
];

/** SMTP yanıtının Türkçe açıklaması; tanınmıyorsa yalnız kalıcı mı geçici mi olduğu söylenir. */
export function explainSmtp(reason: string): string | null {
  if (!reason) return null;
  const extended = /\b([45])\.(\d{1,3})\.(\d{1,3})\b/.exec(reason);
  const basic = /(?:said: |^)([45])\d\d[ -]/.exec(reason);
  const text = TEXTS.find(([pattern]) => pattern.test(reason))?.[1];
  // 7.0 ve 7.1 çok geneldir; metin daha kesin bir neden veriyorsa o yazılır.
  const known = extended && CODES[`${extended[2]}.${extended[3]}`];
  if (known && !(text && extended[2] === "7")) return known;
  if (text) return text;
  const kind = extended?.[1] ?? basic?.[1];
  if (kind === "5") return "Alıcı sunucu iletiyi kalıcı olarak reddetti.";
  return kind === "4" ? "Alıcı sunucu geçici bir sorun bildirdi. Kendiliğinden yeniden denenir." : null;
}
