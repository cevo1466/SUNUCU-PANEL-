#!/usr/bin/env node
/**
 * ops/scripts/backup-cli.mjs <snapshot|verify|offsite|offsite-verify> <domain>
 * ops/scripts/backup-cli.mjs due
 *
 * <domain> yerine _panel: panel hesaplari ve ayarlari (panel-backup.ts).
 * _app-<ad>: bir uygulama (app-backup.ts).
 * offsite*: dis depo bagli degilse sessizce hicbir sey yapmaz.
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
if (!action || (!domain && action !== "due")) {
  console.error("Kullanim: backup-cli.mjs <snapshot|verify|offsite|offsite-verify> <domain>");
  process.exit(2);
}

const distDir = path.join(projectRoot, "apps", "api", "dist");
const { Client } = require_(path.join(projectRoot, "node_modules", "pg"));

// DATABASE_URL'i env.js kendi okur (.env.loopkit), cron ortaminda da calisir.
const { env } = await import(path.join(distDir, "env.js"));

const client = new Client(env.DATABASE_URL);
await client.connect();

try {
  if (action === "due") {
    // Yedek planina gore zamani gelenler, satir basina bir ad (backup-scheduled.sh).
    const { dueScopes } = await import(path.join(distDir, "lib", "backup-policy.js"));
    for (const scope of await dueScopes(client)) console.log(scope);
  } else if (action === "snapshot" && domain === "_panel") {
    const { createPanelBackup } = await import(path.join(distDir, "lib", "panel-backup.js"));
    const { stored, manifest } = await createPanelBackup(client);
    console.log(`  ${stored.name} · ${manifest.parts[0].note}`);
  } else if (action === "snapshot" && domain.startsWith("_app-")) {
    const { appsModuleEnabled } = await import(path.join(distDir, "lib", "apps-agent.js"));
    if (!appsModuleEnabled()) {
      console.log("  uygulamalar modulu kapali, atlandi");
    } else {
      const { createAppBackup } = await import(path.join(distDir, "lib", "app-backup.js"));
      const { stored, manifest } = await createAppBackup(client, domain.slice("_app-".length));
      console.log(`  ${stored.name} · ${(stored.sizeBytes / 1024 / 1024).toFixed(1)} MB · ${manifest.parts[0].note}`);
    }
  } else if (action === "snapshot") {
    const { takeBackup } = await import(path.join(distDir, "lib", "backup-policy.js"));
    const { stored, manifest, removed } = await takeBackup(client, domain);
    console.log(
      `  ${stored.name} · ${(stored.sizeBytes / 1024 / 1024).toFixed(1)} MB · ` +
        `${manifest.file_count} dosya · ${manifest.databases.length} veritabani` +
        (manifest.incremental ? ` · artimli: ${manifest.incremental.changed_files} degisen dosya` : "") +
        (manifest.complete ? "" : ` · EKSIK: ${manifest.warnings.join("; ")}`) +
        (removed.length ? ` · rotasyon: ${removed.length} eski surum silindi` : ""),
    );
    // Eksik yedek BASARILI SAYILMAZ: cagiran script bildirim gonderir.
    if (!manifest.complete) process.exitCode = 1;
  } else if (action === "offsite") {
    const { syncOffsite } = await import(path.join(distDir, "lib", "offsite.js"));
    const sent = await syncOffsite(client, domain);
    if (sent?.length) console.log(`  dis depoya gonderildi: ${sent.join(", ")}`);
  } else if (action === "offsite-verify") {
    const { verifyOffsite } = await import(path.join(distDir, "lib", "offsite.js"));
    const outcome = await verifyOffsite(client, domain);
    if (outcome) console.log(`  dis kopya ${outcome.name} cozuldu${outcome.compared ? ", yerel yedekle ayni" : ""}`);
  } else if (action === "verify") {
    const { verifyLatestBackup } = await import(path.join(distDir, "lib", "backup-verify.js"));
    const outcome = await verifyLatestBackup(client, domain);
    if (!outcome) {
      console.log("  yedek yok, dogrulanacak bir sey bulunamadi");
    } else if (outcome.result.ok) {
      const d = outcome.result.detail;
      console.log(
        `  ${outcome.archive} · ${d.parts_checked} parca saglam · ` +
          `${d.file_count_actual}/${d.file_count_expected} dosya · ` +
          `${d.databases_loaded.length} veritabani gercekten yuklendi`,
      );
    } else {
      console.error(`  ${outcome.archive}: ${outcome.result.error}`);
      process.exitCode = 1;
    }
  } else {
    console.error(`Bilinmeyen eylem: ${action}`);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`  HATA: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
