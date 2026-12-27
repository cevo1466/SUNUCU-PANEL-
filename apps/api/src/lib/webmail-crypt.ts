import { secretBox } from "./secret-box.js";

/**
 * Webmail oturum sırlarının şifrelenmesi.
 *
 * NEDEN VAR: webmail'de her IMAP/SMTP isteği kullanıcının parolasını gerektirir
 * — IMAP oturum kavramı bizim oturumumuzla aynı ömre sahip değil. Parolayı bir
 * yerde tutmak zorundayız. Üç seçenek vardı:
 *   1. Çerezde taşımak → parola her istekte tarayıcıya ve ağa yayılır, XSS'te
 *      doğrudan sızar. ELENDİ.
 *   2. Hiç saklamamak → her sayfa yenilemesinde yeniden giriş. Kullanılamaz.
 *   3. Sunucuda, sunucu anahtarıyla şifreli saklamak. SEÇİLEN.
 *
 * Seçilen yol parolayı veritabanında düz metin bırakmaz: AES-256-GCM ile
 * şifrelenir. Veritabanı yedeği sızsa bile anahtar dosyası olmadan çözülemez.
 * Anahtar dosyası 0600 izinle ops/generated altında durur.
 *
 * GCM ÖZELLİKLE SEÇİLDİ (CBC değil): kimlik doğrulamalı şifreleme, yani
 * bozulmuş/oynanmış bir kayıt sessizce yanlış parola üretmez, çözme AŞAMASINDA
 * hata verir. Yanlış parolayla IMAP'e gitmek hesabı kilitleyebilirdi.
 */

const box = secretBox("webmail-secret.key");

export const encryptSecret = box.encrypt;
export const decryptSecret = box.decrypt;
/** Test için: önbelleği düşürür (anahtar dosyası değiştiyse). */
export const resetWebmailKeyCache = box.resetKeyCache;
