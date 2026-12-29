/**
 * Tarayıcıda güvenli parola üretir. Karışan karakterler (I l 1 O 0) kullanılmaz: parola çoğu zaman telefonda okunur.
 * Alfabe tam 64 karakter; 2^32 buna tam bölündüğü için modulo sapması yoktur.
 */
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#%*?-_";
export function makePassword(length = 16): string {
  const values = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(values, (value) => ALPHABET[value % ALPHABET.length]).join("");
}
