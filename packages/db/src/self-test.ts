import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { startPostgres, stopPostgres } from "./instance.js";
import { DATABASE_URL } from "./config.js";

// Gerçek musl-native PostgreSQL 16'yı başlatıp gerçek bir migration + CRUD ile
// doğrular. Mock yok — DEFINITION_OF_DONE.md gereği "muhtemelen çalışır" kabul edilmez.

/**
 * Şema yalnız genişler. Güncelleme sırasında eski ve yeni panel aynı veritabanını
 * kullanır, geri dönüşte de veritabanı geri alınmaz (update.sh): eski sürümün
 * okuduğu bir şeyi silen ya da daraltan adım, eski paneli durdururdu. Silmek
 * gerekiyorsa, onu kullanan son sürümden bir sonraki sürümde ayrı adımla silinir
 * ve buraya gerekçesiyle eklenir.
 */
const CONTRACT_STEPS: Record<string, string> = {};
export function narrowingStep(sql: string): string | null {
  const up = sql.split(/^--\s*Down Migration/im)[0].replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");
  for (const statement of up.split(";")) {
    const text = statement.replace(/\s+/g, " ").trim();
    if (/\bDROP (TABLE|COLUMN|VIEW|SCHEMA|TYPE)\b|\bRENAME (TO|COLUMN|CONSTRAINT)\b|\bALTER COLUMN \S+ (TYPE|SET DATA TYPE|SET NOT NULL|DROP DEFAULT)\b|^(TRUNCATE|DELETE FROM)\b/i.test(text)) return text;
    if (/^ALTER TABLE/i.test(text)) {
      for (const column of text.split(/,(?![^(]*\))/)) if (/\bADD COLUMN\b/i.test(column) && /\bNOT NULL\b/i.test(column) && !/\bDEFAULT\b/i.test(column)) return column.trim();
    }
  }
  return null;
}
async function checkMigrationsOnlyExpand(dir: string) {
  const narrow = ["ALTER TABLE a DROP COLUMN b;", "ALTER TABLE a RENAME TO b;", "ALTER TABLE a ALTER COLUMN b SET NOT NULL;", "ALTER TABLE a ADD COLUMN b INT NOT NULL;"];
  for (const sql of narrow) if (!narrowingStep(sql)) throw new Error(`daraltan adım yakalanmadı: ${sql}`);
  if (narrowingStep("ALTER TABLE a ADD COLUMN b INT NOT NULL DEFAULT 0, ADD COLUMN c TEXT;\n-- Down Migration\nDROP TABLE a;")) throw new Error("genişleten adım reddedildi");
  for (const file of (await fs.readdir(dir)).filter((name) => name.endsWith(".sql"))) {
    const found = narrowingStep(await fs.readFile(path.join(dir, file), "utf8"));
    if (found && !CONTRACT_STEPS[file]) throw new Error(`${file} şemayı daraltıyor; eski sürüm çalışamaz: ${found}`);
  }
  console.log("✓ bütün şema adımları yalnız genişletiyor");
}

async function main() {
  await checkMigrationsOnlyExpand(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations"));
  const { startedByUs } = await startPostgres();

  try {
    const { runner } = await import("node-pg-migrate");
    const here = path.dirname(fileURLToPath(import.meta.url));
    await runner({
      databaseUrl: DATABASE_URL,
      dir: path.resolve(here, "..", "migrations"),
      direction: "up",
      migrationsTable: "pgmigrations",
      count: Infinity,
    });

    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();

    await client.query(
      "INSERT INTO users (username, email, password_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      ["selftest", "selftest@example.invalid", "x"],
    );
    const { rows } = await client.query(
      "SELECT id, username FROM users WHERE username = $1",
      ["selftest"],
    );
    if (rows.length !== 1) {
      throw new Error("self-test: users tablosuna yazılan satır okunamadı");
    }
    await client.query("DELETE FROM users WHERE username = $1", ["selftest"]);
    await client.end();
    console.log("✓ packages/db self-test geçti (gerçek PostgreSQL + migration + CRUD)");
  } finally {
    if (startedByUs) await stopPostgres();
  }
}

main().catch((err) => {
  console.error("✗ packages/db self-test BAŞARISIZ:", err);
  process.exit(1);
});
