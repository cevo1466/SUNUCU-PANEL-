import crypto from "node:crypto";
import { rechunk } from "./s3.js";

/**
 * Dış depoya giden arşivin şifrelenmesi (AES-256-GCM, 1 MB'lık parçalar).
 *
 * Her dosyanın anahtarı kurtarma anahtarından, rastgele bir tuzdan ve dosyanın
 * kendi adından türetilir: depoyu işleten taraf iki yedeği birbirinin yerine
 * koyamaz. Parça numarası ve "son parça" işareti nonce'un içindedir; sırası
 * değişen, eksilen veya sonu kesilen dosya açılmaz.
 */
const MAGIC = Buffer.from("SPBACKUP1\n");
const SALT_BYTES = 32;
const TAG_BYTES = 16;
const CHUNK = 1024 * 1024;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ0123456789";

export class BackupCryptError extends Error {}

function fileKey(master: Buffer, salt: Buffer, name: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", master, salt, `studio-panel-backup:${name}`, 32));
}

function nonce(index: number, last: boolean): Buffer {
  const value = Buffer.alloc(12);
  value.writeUInt32BE(index, 7);
  value[11] = last ? 1 : 0;
  return value;
}

/** Her öğeyi, sonuncusu olup olmadığıyla birlikte verir. */
async function* withLast(source: AsyncIterable<Buffer>): AsyncGenerator<{ data: Buffer; last: boolean }> {
  let held: Buffer | null = null;
  for await (const data of source) {
    if (held) yield { data: held, last: false };
    held = data;
  }
  yield { data: held ?? Buffer.alloc(0), last: true };
}

export async function* encryptBackup(
  source: AsyncIterable<Buffer>,
  master: Buffer,
  name: string,
): AsyncGenerator<Buffer> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = fileKey(master, salt, name);
  yield Buffer.concat([MAGIC, salt]);
  let index = 0;
  for await (const { data, last } of withLast(rechunk(source, CHUNK))) {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce(index++, last));
    yield Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  }
}

/** @throws BackupCryptError Anahtar yanlışsa, dosya bozuksa veya eksikse. */
export async function* decryptBackup(
  source: AsyncIterable<Buffer>,
  master: Buffer,
  name: string,
): AsyncGenerator<Buffer> {
  const header = MAGIC.length + SALT_BYTES;
  const iterator = source[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  while (head.length < header) {
    const next = await iterator.next();
    if (next.done) break;
    head = Buffer.concat([head, next.value]);
  }
  if (head.length < header || !head.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupCryptError("Dosya bir Studio Panel yedeği değil.");
  }
  const key = fileKey(master, head.subarray(MAGIC.length, header), name);
  async function* rest(): AsyncGenerator<Buffer> {
    yield head.subarray(header);
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value;
  }
  let index = 0;
  for await (const { data, last } of withLast(rechunk(rest(), CHUNK + TAG_BYTES))) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce(index++, last), { authTagLength: TAG_BYTES });
      decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
      yield Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_BYTES)), decipher.final()]);
    } catch {
      throw new BackupCryptError("Yedek açılamadı: kurtarma anahtarı yanlış ya da dosya bozulmuş.");
    }
  }
}

/** 256 bit rastgele anahtar; kâğıda yazılabilsin diye I, L, O ve U harfleri yok. */
export function newRecoveryKey(): string {
  const chars = Array.from(crypto.randomBytes(52), (byte) => ALPHABET[byte % 32]);
  return chars.join("").replace(/.{4}(?=.)/g, "$&-");
}

/** @returns Yazım hatasında null. Büyük/küçük harf, boşluk ve tire önemsizdir. */
export function parseRecoveryKey(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, "");
  if (clean.length !== 52 || [...clean].some((c) => !ALPHABET.includes(c))) return null;
  return crypto.createHash("sha256").update(`studio-panel-recovery:${clean}`).digest();
}

/** Depoda açıkta duran parmak izi: başka anahtarla yazılmış depoyu tanır, anahtarı ele vermez. */
export function recoveryKeyId(master: Buffer): string {
  return crypto.createHmac("sha256", master).update("studio-panel-key-id").digest("hex");
}
