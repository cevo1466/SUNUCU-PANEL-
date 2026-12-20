import { Client } from "pg";
import { env } from "../env.js";
import { assertValidDomainName } from "./domain.js";

export class DomainBusy extends Error {
  statusCode = 409;
  constructor() { super("Bu domain için başka bir işlem sürüyor. Daha sonra tekrar deneyin."); }
}

// A dedicated connection keeps the advisory lock across SQL transactions,
// including CLI jobs. PostgreSQL releases it automatically on disconnect.
export async function withDomainLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
  assertValidDomainName(name);
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(78241, hashtext(lower($1))) AS acquired", [name]);
    if (!lock.rows[0].acquired) throw new DomainBusy();
    return await operation();
  } finally { await client.end(); }
}
