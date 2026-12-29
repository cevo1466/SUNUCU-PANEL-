/**
 * Arayüz dili. Panelin asıl dili Türkçedir; İngilizce seçildiğinde metinler çizim anında sözlükten (en.ts) çevrilir.
 *
 * Çeviri JSX çalışma zamanında (jsx-runtime.ts) yapılır: bileşenler Türkçe yazılmaya devam eder, her metni ayrı bir
 * çeviri çağrısına sarmak gerekmez. Sunucuda dil hep Türkçedir; istemci ilk çizimden sonra çevirir (LangGate), böylece
 * aynı anda çizilen iki isteğin dili karışmaz.
 *
 * Kullanıcının kendi verisi (dosya, veritabanı, hesap adı) `translate="no"` taşıyan öğede durur ve çevrilmez.
 */
export type Lang = "tr" | "en";
export const LANG_COOKIE = "sp_lang";

let current: Lang = "tr";
export const lang = (): Lang => current;
export const locale = (): string => (current === "en" ? "en-GB" : "tr-TR");
/** Seçimi bir yıl saklar ve sayfayı yeni dille açar. */
export function chooseLang(next: Lang): void {
  document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  location.reload();
}

/** Öğe (bağlantı, kalın yazı) cümlenin içinde bu işaretlerle taşınır. */
export const MARK = "\u0001";
const exact = new Map<string, string>();
/** `{}` içeren girdiler: ilk harfleriyle kümelenir ki her metinde bütün kalıplar denenmesin. */
const patterns: Array<{ head: string; size: number; test: RegExp; out: string }> = [];
/** Sözlük yalnız İngilizce seçiliyken indirilir; Türkçe kullanan onu yüklemez. */
export async function loadEnglish(): Promise<void> {
  const { EN } = await import("./en");
  for (const [tr, en] of Object.entries(EN)) {
    if (!tr.includes("{}")) {
      exact.set(tr, en);
      continue;
    }
    const parts = tr.split("{}");
    patterns.push({ head: parts[0], size: parts.join("").length, test: new RegExp(`^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([\\s\\S]*?)")}$`), out: en });
  }
  // Sabit kısmı uzun olan kalıp daha belirgindir, önce denenir.
  patterns.sort((a, b) => b.size - a.size);
  current = "en";
}

/** Tarayıcı testinin okuduğu, çevrilmemiş kalan metinler. */
const missing = new Set<string>();
/** Türkçe harf taşımadığı için dili belli olmayanlar (çoğu ad ve değerdir); gözle bakmak içindir. */
const unsure = new Set<string>();
const cache = new Map<string, string | null>();
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

function lookup(text: string): string | null {
  const known = exact.get(text) ?? joined(text, ": ", true);
  if (known !== null) return known;
  for (const { head, test, out } of patterns) {
    if (head && !text.startsWith(head)) continue;
    const match = test.exec(text);
    if (!match || !whole(match)) continue;
    let next = 0;
    // {} sırayla, {0} {1} {2} numarayla (sıfırdan) yerleşir; yer tutucunun içi de çevrilir (ör. durum adı).
    return out.replace(/\{(\d*)\}/g, (_, number: string) => translate(match[1 + (number ? Number(number) : next++)] ?? "", false));
  }
  return joined(text, ": ") ?? joined(text, " · ") ?? joined(text, ", ") ?? pieces(text);
}

/** Yer tutucu bir kelimeyi ortasından bölemez: "{} adres{}" kalıbı "Panel adresini ayarla" metnini tutmamalı. */
function whole(match: RegExpExecArray): boolean {
  let at = 0;
  return match.slice(1).every((group) => {
    const start = match[0].indexOf(group, at);
    at = start + group.length;
    const cut = (left: string, right: string) => /\p{L}$/u.test(left) && /^\p{L}/u.test(right);
    return !group || (!cut(match[0].slice(0, start), group) && !cut(group, match[0].slice(at)));
  });
}

/** "3 alan adı", "Tam kontrol (elle)" ve "Nginx ayarı ve klasör, panel": değeri ya da sonundaki ek ayrı duran metinler. */
function pieces(text: string): string | null {
  const count = /^([\d.,]+) (.+)$/.exec(text);
  const unit = count && exact.get(count[2]);
  if (unit) return `${count[1]} ${unit}`;
  const tail = /^(.+?)( \(|, )([^,()]+)(\)?)$/.exec(text);
  if (!tail || (tail[2] === " (") !== !!tail[4]) return null;
  const [head, end] = [translate(tail[1], false), translate(tail[3], false)];
  return (head === tail[1] && TURKISH.test(head)) || (end === tail[3] && TURKISH.test(end)) || (head === tail[1] && end === tail[3]) ? null : head + tail[2] + end + tail[4];
}

/** "Bellek: tabloyu göster" gibi iki metnin birleşimi: parçaları ayrı ayrı çevrilir. */
function joined(text: string, separator: string, exactOnly = false): string | null {
  const parts = text.split(separator);
  if (parts.length < 2) return null;
  const next = parts.map((part) => exact.get(part) ?? (exactOnly ? (!/\p{L}/u.test(part) ? part : null) : translate(part, false)));
  if (exactOnly) return next.every((part) => part !== null) && next.some((part, i) => part !== parts[i]) ? next.join(separator) : null;
  return next.some((part, i) => part !== parts[i]) && !next.some((part, i) => part === parts[i] && TURKISH.test(part ?? "")) ? next.join(separator) : null;
}

/** Metni seçili dile çevirir; karşılığı yoksa olduğu gibi bırakır. Baştaki ve sondaki boşluk korunur. */
export function translate(text: string, note = true): string {
  if (current === "tr" || !text) return text;
  const body = text.trim().replace(/\s+/g, " ");
  if (!body || !/\p{L}/u.test(body)) return text;
  let found = cache.get(body);
  if (found === undefined) {
    found = lookup(body);
    if (cache.size > 5000) cache.clear();
    cache.set(body, found);
  }
  if (found === null) {
    if (note) (TURKISH.test(body) ? missing : unsure).add(body);
    return text;
  }
  return (/^\s/.test(text) ? " " : "") + found + (/\s$/.test(text) ? " " : "");
}
export const t = (text: string): string => translate(text);

if (typeof window !== "undefined") (window as unknown as { __spMissing?: (all?: boolean) => string[] }).__spMissing = (all) => [...missing, ...(all ? unsure : [])];
