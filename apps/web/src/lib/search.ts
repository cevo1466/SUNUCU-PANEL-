import { lang, translate } from "@/lib/i18n";

/** Türkçe'ye duyarlı arama biçimi: "İ"→"i", aksanlar düşer. */
export const normalize = (value: string): string =>
  value
    .replace(/İ/g, "i")
    .replace(/I/g, "ı")
    .toLocaleLowerCase("tr")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i");

/** Aranan bütün sözcükler geçiyor mu? */
export const matches = (needle: string, ...texts: Array<string | null | undefined>): boolean => {
  const words = normalize(needle).split(/\s+/).filter(Boolean), found = texts.filter((text) => !!text) as string[];
  // İngilizcede hem çevrilmiş hem Türkçe adla aranabilir.
  const haystack = normalize([...found, ...(lang() === "en" ? found.map((text) => translate(text, false)) : [])].join(" "));
  return words.every((word) => haystack.includes(word));
};
