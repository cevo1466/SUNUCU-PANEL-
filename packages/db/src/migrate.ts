import { runner } from "node-pg-migrate";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATABASE_URL } from "./config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "..", "migrations");

const direction = (process.argv[2] === "down" ? "down" : "up") as "up" | "down";

async function main() {
  await runner({
    databaseUrl: DATABASE_URL,
    dir: migrationsDir,
    direction,
    migrationsTable: "pgmigrations",
    count: direction === "down" ? 1 : Infinity,
    // Geri alınan bir sürümün eklediği şema veritabanında kalır (update.sh veriyi geri
    // sarmaz). Sonraki sürüm o adımı taşımıyorsa sıra denetimi güncellemeyi kilitlerdi.
    // Adımların yalnız genişlettiğini self-test.ts denetler.
    checkOrder: false,
    verbose: true,
  });
  console.log(`✓ Migration '${direction}' tamamlandı`);
}

main().catch((err) => {
  console.error("✗ Migration başarısız:", err);
  process.exit(1);
});
