import fsSync from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../env.js";

// Container images ship PostgreSQL clients system-wide. Keep old installations working.
function findBinary(name: string): string {
  const candidates = ["/usr/bin", "/usr/libexec/postgresql16",
    ...["usr/libexec/postgresql16", "usr/bin"].map(dir => path.join(PROJECT_ROOT, "packages/db/.pg-runtime", dir)),
    ...(process.env.PATH ?? "").split(":").filter(dir => path.isAbsolute(dir)),
  ].map(dir => path.join(dir, name));
  return candidates.find(c => fsSync.existsSync(c)) ?? candidates[0];
}

export function pgDumpBinary(): string {
  return findBinary("pg_dump");
}

export function psqlBinary(): string {
  return findBinary("psql");
}
