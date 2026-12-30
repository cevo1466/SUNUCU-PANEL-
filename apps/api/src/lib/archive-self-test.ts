import { createGzip, gzipSync } from "node:zlib";
import { listTarGzMembers } from "./archive.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { domainRootPath } from "./domain.js";
import { FileOpError, extractArchive } from "./files.js";

const execFileAsync = promisify(execFile);

/** Tek girdili ZIP; `mode` Unix dosya kipi (symlink = 0o120777). */
function makeZip(name: string, content: string, mode: number): Buffer {
  const nameBytes = Buffer.from(name);
  const data = Buffer.from(content);
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4); // 3 = Unix
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE((mode << 16) >>> 0, 38);

  const body = Buffer.concat([local, nameBytes, data]);
  const directory = Buffer.concat([central, nameBytes]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, directory, end]);
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Arşivdeki BAĞLANTILAR üzerinden kaçış.
 *
 * Üye adları temiz olsa bile (`link`, `link/index.html`) busybox tar, diskte
 * duran bir sembolik bağın içinden geçip başka bir sitenin dosyasını eziyordu
 * (Aralık 2026 incelemesi). İki sahte alan adıyla gerçek arşivler açılır.
 */
export async function runArchiveSelfTest(): Promise<void> {
  function pax(type: string, record: string) {
    const tar = Buffer.alloc(1024);
    tar.write(Buffer.byteLength(record).toString(8), 124);
    tar.write(type, 156);
    tar.write(record, 512);
    return gzipSync(tar);
  }
  for (const type of ["x", "g"]) {
    assert.deepEqual(listTarGzMembers(pax(type, "21 path=../../escape\n")), [{ name: "../../escape", special: false }]);
    assert.deepEqual(listTarGzMembers(pax(type, "14 linkpath=a\n")), [{ name: "a", special: true }]);
    assert.throws(() => listTarGzMembers(pax(type, "99 path=a\n")), /PAX/);
  }
  const bomb = await new Promise<Buffer>((resolve, reject) => {
    const gzip = createGzip({ level: 1 });
    const chunks: Buffer[] = [];
    gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
    gzip.on("end", () => resolve(Buffer.concat(chunks)));
    gzip.on("error", reject);
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 256; i += 1) gzip.write(chunk);
    gzip.end(Buffer.alloc(1));
  });
  assert.throws(() => listTarGzMembers(bomb), /256 MiB/);
  const stamp = Date.now();
  const attacker = `arsiv-a-${stamp}.test.invalid`;
  const victim = `arsiv-b-${stamp}.test.invalid`;
  const attackerDir = path.join(domainRootPath(attacker), "public");
  const victimDir = path.join(domainRootPath(victim), "public");
  const victimFile = path.join(victimDir, "index.html");
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "arsiv-selftest-"));

  const pack = async (target: string, members: string[]) => {
    await execFileAsync("tar", ["-czf", path.join(attackerDir, target), "-C", work, ...members]);
  };
  const assertRefused = async (archive: string, why: string) => {
    await assert.rejects(
      extractArchive(attacker, `public/${archive}`),
      (err: unknown) => err instanceof FileOpError && err.status === 403,
      why,
    );
    assert.equal(await fs.readFile(victimFile, "utf8"), "B-orijinal", `${why}: komşu dosya değişti`);
  };

  try {
    await fs.mkdir(attackerDir, { recursive: true });
    await fs.mkdir(victimDir, { recursive: true });
    await fs.writeFile(victimFile, "B-orijinal");

    await fs.writeFile(path.join(attackerDir, "pax.tar.gz"), pax("x", "21 path=../../escape\n"));
    await assertRefused("pax.tar.gz", "PAX yol kaçışı açılmadan reddedilmeli");

    // 1) Sembolik bağ taşıyan tar
    await fs.symlink(victimDir, path.join(work, "link"));
    await pack("bag.tar.gz", ["link"]);
    await assertRefused("bag.tar.gz", "sembolik bağ içeren tar reddedilmeli");
    await assert.rejects(fs.lstat(path.join(attackerDir, "link")), "reddedilen arşivden bağ kalmamalı");

    // 2) Bağ diskte ZATEN varsa (FTP/PHP ile konmuş) arşiv içinden geçememeli
    await fs.rm(path.join(work, "link"));
    await fs.mkdir(path.join(work, "link"));
    await fs.writeFile(path.join(work, "link", "index.html"), "A-yazdi");
    await pack("icinden.tar.gz", ["link/index.html"]);
    await fs.symlink(victimDir, path.join(attackerDir, "link"));
    await assertRefused("icinden.tar.gz", "diskteki bağın içinden yazılmamalı");
    await fs.rm(path.join(attackerDir, "link"));

    // 3) Sabit bağ (hard link)
    await fs.writeFile(path.join(work, "ilk"), "x");
    await fs.link(path.join(work, "ilk"), path.join(work, "ikinci"));
    await pack("sabit.tar.gz", ["ilk", "ikinci"]);
    await assertRefused("sabit.tar.gz", "sabit bağ içeren tar reddedilmeli");

    // 4) Sembolik bağ taşıyan ZIP
    await fs.writeFile(path.join(attackerDir, "bag.zip"), makeZip("link", victimDir, 0o120777));
    await assertRefused("bag.zip", "sembolik bağ içeren ZIP reddedilmeli");

    // 5) Normal arşiv: var olan klasörle birleşir, dosyanın üzerine yazar,
    //    arşivde olmayan dosyaya dokunmaz.
    await fs.mkdir(path.join(work, "site", "alt"), { recursive: true });
    await fs.writeFile(path.join(work, "site", "index.html"), "yeni");
    await fs.writeFile(path.join(work, "site", "alt", "a.txt"), "a");
    await pack("normal.tar.gz", ["site"]);
    await fs.mkdir(path.join(attackerDir, "site"), { recursive: true });
    await fs.writeFile(path.join(attackerDir, "site", "index.html"), "eski");
    await fs.writeFile(path.join(attackerDir, "site", "kalan.txt"), "kalan");
    const result = await extractArchive(attacker, "public/normal.tar.gz");
    assert.equal(result.extracted, 2);
    assert.equal(result.into, attackerDir);
    assert.equal(await fs.readFile(path.join(attackerDir, "site", "index.html"), "utf8"), "yeni");
    assert.equal(await fs.readFile(path.join(attackerDir, "site", "alt", "a.txt"), "utf8"), "a");
    assert.equal(await fs.readFile(path.join(attackerDir, "site", "kalan.txt"), "utf8"), "kalan");

    // 6) Geçici açma dizini geride kalmamalı
    const leftovers = (await fs.readdir(attackerDir)).filter((name) => name.startsWith(".sp-extract-"));
    assert.deepEqual(leftovers, [], "geçici açma dizini temizlenmedi");

    console.log("✓ arşiv bağlantı kaçışı self-test geçti (sembolik/sabit bağ, diskteki bağ, ZIP, normal birleşme)");
  } finally {
    await fs.rm(work, { recursive: true, force: true });
    await fs.rm(domainRootPath(attacker), { recursive: true, force: true });
    await fs.rm(domainRootPath(victim), { recursive: true, force: true });
  }
}
