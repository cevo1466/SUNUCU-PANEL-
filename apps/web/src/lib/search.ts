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
  const words = normalize(needle).split(/\s+/).filter(Boolean), haystack = normalize(texts.filter(Boolean).join(" "));
  return words.every((word) => haystack.includes(word));
};
