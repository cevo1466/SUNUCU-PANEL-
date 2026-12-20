#!/usr/bin/env node
/**
 * ops/scripts/backup-cli.mjs <snapshot|verify> <domain>
 *
 * Zamanlanmis islerin (backup-run.sh, backup-verify.sh) TypeScript yedekleme
 * kodunu cagirmasi icin ince bir kabuk.
 *
 * NEDEN HTTP UCU DEGIL: cron'un panel oturumu yoktur ve yedekleme dakikalar
 * surebilir — bunu bir HTTP istegine baglamak zaman asimina davetiye olurdu.
 * NEDEN AYRI DOSYA: kabuk script'leri tsx cagirmasin diye; derlenmis
 * apps/api/dist kullanilir (canlida zaten derli).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..", "..");
const require_ = createRequire(import.meta.url);
require_("dotenv").config({ path: path.join(projectRoot, ".env.loopkit") });

const [action, domain] = process.argv.slice(2);
if (!action || !domain) {
  console.error("Kullanim: backup-cli.mjs <snapshot|verify> <domain>");
  process.exit(2);
}

const distDir = path.join(projectRoot, "apps", "api", "dist");
const { Pool } = require_("pg");
const { env } = await import(path.join(distDir, "env.js"));
const { runSnapshot, runVerification } = await import(path.join(distDir, "lib", "backup-jobs.js"));
const client = new Pool({ connectionString: env.DATABASE_URL });

try {
  if (action === "snapshot") {
    const result = await runSnapshot(client, domain);
    console.log(result.name, result.size_bytes, ...result.warnings);
    if (!result.complete) process.exitCode = 1;
  } else if (action === "verify") {
    const result = await runVerification(client, domain);
    console.log(result.name, result.error ?? "doğrulandı");
    if (!result.ok) process.exitCode = 1;
  } else throw Error("Bilinmeyen eylem: " + action);
} catch (err) {
  console.error(`  HATA: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
