import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { decryptBackup, encryptBackup, newRecoveryKey, parseRecoveryKey } from "./backup-crypt.js";
import { BACKUP_ROOT, backupNameForNow, localTarget, rotateBackups } from "./backup-storage.js";
import { signRequest } from "./s3.js";

/**
 * Yedekleme saf mantik testleri.
 *
 * KAPSAM: gercek anlik goruntu alma, dogrulama ve geri yukleme canli
 * dosya sistemine, PostgreSQL'e ve MariaDB'ye ihtiyac duyuyor ve dakikalar
 * suruyor; onlar elle uctan uca dogrulandi (bkz. MEMORY.md oturum notu).
 * Burada test edilen, SESSIZCE yanlis davranabilecek ve bir daha kimsenin
 * bakmayacagi kural: ROTASYON. Yanlis calisirsa fark edilmez — ta ki geri
 * donmek gerektiginde elde bir sey kalmadigi anlasilana kadar.
 */
export async function runBackupSelfTest(): Promise<void> {
  testS3Signature();
  await testBackupEncryption();

  const domain = "backup-selftest.test.invalid";
  const dir = path.join(BACKUP_ROOT, domain);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });

  // Sahte yedekler: en eskiden en yeniye. Ad zaman damgasi tasiyor.
  const names: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const name = backupNameForNow(new Date(Date.UTC(2026, 0, 1 + i, 3, 0, 0)));
    names.push(name);
    await fs.writeFile(path.join(dir, name), `arsiv ${i}`);
    await fs.writeFile(path.join(dir, name.replace(/\.tar\.gz$/, ".manifest.json")), "{}");
  }

  try {
    const listed = await localTarget.list(domain);
    assert.equal(listed.length, 5, "5 yedek listelenmeli");
    // list() EN YENIYI ONCE dondurur; arayuz ve rotasyon buna guveniyor.
    assert.equal(listed[0].name, names[4], "en yeni yedek ilk sirada olmali");

    // --- Ayni anda alinan yedekler birbirinin uzerine yazmaz ---
    const sameMoment = `ayni-an-${domain}`;
    const sources = ["bir", "iki", "uc"].map((text) => ({ text, file: path.join(dir, `${text}.tmp`) }));
    for (const { text, file } of sources) await fs.writeFile(file, text);
    try {
      const stored = await Promise.all(sources.map(({ file }) => localTarget.put(sameMoment, file, {})));
      assert.equal(new Set(stored.map((backup) => backup.name)).size, 3, "her yedek ayri ad almali");
      for (const [i, { text, file }] of sources.entries()) {
        assert.equal(await fs.readFile(stored[i].absolutePath, "utf8"), text, "yedek icerigi korunmali");
        await assert.rejects(fs.stat(file), "gecici dosya kalmamali");
      }
      await fs.writeFile(sources[0].file, "baska");
      await assert.rejects(localTarget.put(sameMoment, sources[0].file, {}, stored[0].name), "dolu ada yazilmamali");
      assert.equal(await fs.readFile(stored[0].absolutePath, "utf8"), "bir");
    } finally {
      await fs.rm(path.join(BACKUP_ROOT, sameMoment), { recursive: true, force: true });
      for (const { file } of sources) await fs.rm(file, { force: true });
    }

    // --- Rotasyon: sinir icindekiler korunur ---
    const removedNone = await rotateBackups(domain, 5, new Set());
    assert.equal(removedNone.length, 0, "sinir asilmadiysa hicbir sey silinmemeli");

    // --- Rotasyon: EN ESKIDEN siler ---
    const removed = await rotateBackups(domain, 3, new Set());
    assert.equal(removed.length, 2, "5 yedekten 3 kalmali");
    assert.ok(removed.includes(names[0]) && removed.includes(names[1]), "en eski ikisi silinmeli");
    const after = await localTarget.list(domain);
    assert.equal(after.length, 3);
    // Manifest de silinmis olmali; yetim manifest birakmak kafa karistirir.
    const files = await fs.readdir(dir);
    assert.ok(
      !files.includes(names[0].replace(/\.tar\.gz$/, ".manifest.json")),
      "silinen yedegin manifest'i de gitmeli",
    );

    // --- EN ONEMLI KURAL: dogrulanmis yedek sinir disinda kalsa bile SILINMEZ ---
    //
    // Dogrulanmis yedek, geri yuklenebildigi KANITLANMIS tek kopyadir. Onu
    // "sirasi geldi" diye silmek, elde kanitlanmis hicbir sey birakmamak
    // demektir — yedekleme sisteminin varlik sebebini ortadan kaldirir.
    const survivors = await localTarget.list(domain);
    const oldestSurvivor = survivors[survivors.length - 1].name;
    const removedProtected = await rotateBackups(domain, 1, new Set([oldestSurvivor]));
    assert.ok(
      !removedProtected.includes(oldestSurvivor),
      "dogrulanmis yedek sinir disinda kalsa bile silinmemeli",
    );
    const finalList = await localTarget.list(domain);
    assert.ok(
      finalList.some((b) => b.name === oldestSurvivor),
      "dogrulanmis yedek diskte durmali",
    );

    // --- Yol ayiraci iceren ad ASLA cozulmez (dizin disina cikma) ---
    assert.equal(await localTarget.resolve(domain, "../../../etc/passwd"), null);
    assert.equal(await localTarget.resolve(domain, "alt/dizin.tar.gz"), null);

    // --- Ad uretimi: dosya sisteminde sorunlu karakter birakmaz ---
    const generated = backupNameForNow(new Date("2026-09-01T07:16:03.455Z"));
    assert.ok(!generated.includes(":"), "ad iki nokta icermemeli");
    assert.ok(generated.endsWith(".tar.gz"), "ad .tar.gz ile bitmeli");
    assert.ok(/^2026-09-01T07-16-03Z\.tar\.gz$/.test(generated), `beklenmeyen ad: ${generated}`);

    console.log(
      "✓ yedekleme self-test geçti (rotasyon en eskiden siler, DOĞRULANMIŞ yedeği asla silmez, yol ayıracı reddedilir)",
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** AWS belgelerindeki "GET Object" imza örneği (Signature Version 4). */
function testS3Signature(): void {
  const headers = signRequest(
    { region: "us-east-1", accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    {
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      payloadHash: crypto.createHash("sha256").update("").digest("hex"),
      headers: { range: "bytes=0-9" },
    },
    new Date(Date.UTC(2013, 4, 24)),
  );
  assert.ok(
    headers.authorization.endsWith("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"),
    `S3 imzası AWS örneğiyle aynı olmalı: ${headers.authorization}`,
  );
}

async function testBackupEncryption(): Promise<void> {
  const read = async (source: AsyncIterable<Buffer>) => {
    const parts: Buffer[] = [];
    for await (const part of source) parts.push(part);
    return Buffer.concat(parts);
  };
  // Akış rastgele boyda parçalarla gelir; sınırlar şifreleme parçasıyla çakışmamalı.
  async function* pieces(data: Buffer, size: number) {
    for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size);
  }
  const text = newRecoveryKey();
  const key = parseRecoveryKey(text)!;
  assert.match(text, /^([A-Z0-9]{4}-){12}[A-Z0-9]{4}$/);
  assert.deepEqual(parseRecoveryKey(text.toLowerCase().replace(/-/g, " ")), key, "yazım biçimi önemsiz olmalı");
  assert.equal(parseRecoveryKey(text.slice(1)), null, "eksik anahtar reddedilmeli");

  const mb = 1024 * 1024;
  for (const size of [0, 1, mb - 1, mb, mb + 1, 2 * mb]) {
    const plain = crypto.randomBytes(size);
    const sealed = await read(encryptBackup(pieces(plain, 65_537), key, "a.test/1"));
    assert.ok((await read(decryptBackup(pieces(sealed, 70_001), key, "a.test/1"))).equals(plain), `${size} bayt geri açılmalı`);
  }
  const sealed = await read(encryptBackup(pieces(crypto.randomBytes(2 * mb + 5), 65_536), key, "a.test/1"));
  const rejects = async (what: string, data: Buffer, master = key, name = "a.test/1") =>
    assert.rejects(read(decryptBackup(pieces(data, 65_536), master, name)), what);
  const chunk = mb + 16;
  const flipped = Buffer.from(sealed);
  flipped[500_000] ^= 1;
  await rejects("bozuk bayt", flipped);
  await rejects("parça sınırında kesilmiş dosya", sealed.subarray(0, 42 + chunk));
  await rejects("yer değiştirmiş parçalar", Buffer.concat([sealed.subarray(0, 42), sealed.subarray(42 + chunk, 42 + 2 * chunk), sealed.subarray(42, 42 + chunk), sealed.subarray(42 + 2 * chunk)]));
  await rejects("yanlış anahtar", sealed, parseRecoveryKey(newRecoveryKey())!);
  await rejects("başka yedeğin yerine konmuş dosya", sealed, key, "b.test/1");
}
