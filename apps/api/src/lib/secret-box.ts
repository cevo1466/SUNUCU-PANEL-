import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GENERATED_DIR } from "./domain.js";

const ALGORITHM = "aes-256-gcm";

/**
 * Sunucudaki bir anahtar dosyasıyla şifreleme (AES-256-GCM). Veritabanı yedeği
 * sızsa bile anahtar dosyası olmadan çözülemez; oynanmış kayıt çözülürken hata
 * verir. Saklama biçimi: base64(iv):base64(authTag):base64(ciphertext).
 */
export function secretBox(fileName: string) {
  const keyPath = path.join(GENERATED_DIR, fileName);
  let cachedKey: Buffer | null = null;

  /** Anahtar yoksa üretilir; bozuksa yenisi ÜRETİLMEZ, eski kayıtlar çözülemez olurdu. */
  function serverKey(): Buffer {
    if (cachedKey) return cachedKey;
    try {
      const key = Buffer.from(fs.readFileSync(keyPath, "utf8").trim(), "base64");
      if (key.length !== 32) throw new Error(`${fileName} bozuk (${key.length} bayt, 32 bekleniyor).`);
      cachedKey = key;
      return key;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const key = crypto.randomBytes(32);
    fs.mkdirSync(GENERATED_DIR, { recursive: true });
    fs.writeFileSync(keyPath, key.toString("base64"), { mode: 0o600 });
    cachedKey = key;
    return key;
  }

  return {
    encrypt(plain: string): string {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv(ALGORITHM, serverKey(), iv);
      const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return [iv, cipher.getAuthTag(), enc].map((part) => part.toString("base64")).join(":");
    },
    /** @throws Bozuk veya oynanmış kayıtta; sessizce boş değer dönmez. */
    decrypt(stored: string): string {
      const parts = String(stored).split(":");
      if (parts.length !== 3) throw new Error("Şifreli sır biçimi geçersiz.");
      const [iv, tag, data] = parts.map((part) => Buffer.from(part, "base64"));
      const decipher = crypto.createDecipheriv(ALGORITHM, serverKey(), iv, { authTagLength: 16 });
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    },
    /** Test için: önbelleği düşürür (anahtar dosyası değiştiyse). */
    resetKeyCache(): void {
      cachedKey = null;
    },
  };
}
