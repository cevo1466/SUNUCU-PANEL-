import fsSync from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../env.js";

/**
 * PostgreSQL istemci araclarinin (pg_dump, psql) yolu.
 *
 * NEDEN `@studio-panel/db`'DEN IMPORT EDILMIYOR: o paketin package.json'unda
 * `main` DOGRUDAN TypeScript kaynagini gosteriyor (`./src/index.ts`) ve
 * paketin derleme adimi yok. apps/api ise canlida DERLENMIS JavaScript olarak
 * calisiyor (`node dist/server.js`); oradan `@studio-panel/db` import etmek
 * calisma zamaninda
 *   "Cannot find module .../packages/db/src/instance.js"
 * ile duser. Ilk surumde tam olarak bu yasandi ve yalnizca API yeniden
 * baslatildiginda ortaya cikacakti — derleme sessizce gecmisti.
 *
 * Bu yuzden yol burada YENIDEN hesaplaniyor; packages/db/src/runtime.ts ile
 * ayni yerlere bakilir. PostgreSQL 16 imajin icindedir. `.pg-runtime` yalnizca
 * cok eski kurulumlarda vardir ve SON secenektir: uzun sure tek aday oydu,
 * imaj degisince yeni kurulumlarda PostgreSQL yedegi hic alinamadi.
 */
const LEGACY_RUNTIME = path.join(PROJECT_ROOT, "packages", "db", ".pg-runtime", "usr");

function findBinary(name: string): string {
  const candidates = [
    path.join("/usr/libexec/postgresql16", name),
    path.join("/usr/bin", name),
    path.join(LEGACY_RUNTIME, "libexec", "postgresql16", name),
    path.join(LEGACY_RUNTIME, "bin", name),
  ];
  return candidates.find((c) => fsSync.existsSync(c)) ?? candidates[0];
}

export function pgDumpBinary(): string {
  return findBinary("pg_dump");
}

export function psqlBinary(): string {
  return findBinary("psql");
}
