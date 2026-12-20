import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Writable, type Readable } from "node:stream";
import type { Pool } from "pg";
import { BACKUP_ROOT, type StoredBackup } from "./backup-storage.js";
import { sha256File, verifyBackup } from "./backup-verify.js";

export function remoteEnabled() { return Boolean(process.env.BACKUP_S3_BUCKET); }

function storage() {
  const { BACKUP_S3_BUCKET: Bucket, BACKUP_S3_ACCESS_KEY: accessKeyId,
    BACKUP_S3_SECRET_KEY: secretAccessKey, BACKUP_S3_ENDPOINT: endpoint } = process.env;
  if (!Bucket || !accessKeyId || !secretAccessKey) throw Error("Uzak yedek ayarları eksik.");
  if (endpoint && new URL(endpoint).protocol !== "https:") throw Error("HTTPS gerekli.");
  return { Bucket, client: new S3Client({ credentials: { accessKeyId, secretAccessKey },
    endpoint: endpoint || undefined, region: process.env.BACKUP_S3_REGION || "auto",
    forcePathStyle: !!endpoint, requestChecksumCalculation: "WHEN_REQUIRED" }) };
}

export async function copyRemote(pg: Pool, domainId: number, backup: StoredBackup) {
  const { Bucket, client } = storage();
  const Key = ["studio-panel", domainId, path.basename(path.dirname(backup.absolutePath)), backup.name].join("/");
  try {
    const digest = await sha256File(backup.absolutePath);
    await new Upload({ client, queueSize: 2, params: { Bucket, Key, Body: createReadStream(backup.absolutePath) } }).done();
    const hash = createHash("sha256");
    const object = await client.send(new GetObjectCommand({ Bucket, Key }));
    await pipeline(object.Body as Readable, new Writable({ write(chunk, _, next) { hash.update(chunk); next(); } }));
    if (hash.digest("hex") !== digest) throw Error("Uzak kopya uyuşmuyor.");
    await pg.query("INSERT INTO remote_backups(domain_id,archive,object_key,digest) VALUES($1,$2,$3,$4)",
      [domainId, backup.name, Key, digest]);
  } finally { client.destroy(); }
}

// Re-download into a private directory. Verify archive AND SQL without replacing a site.
export async function verifyRemote(pg: Pool, domainId: number, archive: string) {
  const { rows } = await pg.query("SELECT object_key, digest FROM remote_backups WHERE domain_id=$1 AND archive=$2", [domainId, archive]);
  if (!rows.length) throw Error("Uzak yedek bulunamadı.");
  await fs.mkdir(BACKUP_ROOT, { recursive: true });
  const work = await fs.mkdtemp(path.join(BACKUP_ROOT, ".remote-"));
  const absolutePath = path.join(work, "copy.tar.gz");
  try {
    const { Bucket, client } = storage();
    try {
      const object = await client.send(new GetObjectCommand({ Bucket, Key: rows[0].object_key }));
      await pipeline(object.Body as Readable, createWriteStream(absolutePath, { flags: "wx", mode: 0o600 }));
    } finally { client.destroy(); }
    if (await sha256File(absolutePath) !== rows[0].digest) throw Error("Uzak yedek uyuşmuyor.");
    const result = await verifyBackup({ name: archive, absolutePath, manifestPath: "", createdAtMs: 0, sizeBytes: 0 });
    if (!result.ok) throw Error(result.error);
    await pg.query("UPDATE remote_backups SET verified_at=now() WHERE object_key=$1", [rows[0].object_key]);
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
