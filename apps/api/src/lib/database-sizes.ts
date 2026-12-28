import type { Pool } from "pg";
import { withMysql } from "./databases.js";

/** Veritabanlarının diskteki boyutu. Okunamayan motor null döner. */
export async function databaseSizes(pg: Pool): Promise<{ postgres: Map<string, number> | null; mysql: Map<string, number> | null }> {
  const [postgres, mysql] = await Promise.all([
    pg
      .query<{ name: string; bytes: string }>(
        `SELECT datname AS name, pg_database_size(oid) AS bytes FROM pg_database
          WHERE datname IN (SELECT db_name FROM panel_databases WHERE engine = 'postgres')`,
      )
      .then(({ rows }) => new Map(rows.map((row) => [row.name, Number(row.bytes)])))
      .catch(() => null),
    withMysql(async (conn) => {
      const [rows] = (await conn.query(
        "SELECT table_schema AS name, SUM(data_length + index_length) AS bytes FROM information_schema.tables GROUP BY table_schema",
      )) as [Array<{ name: string; bytes: string | number | null }>];
      return new Map(rows.map((row) => [row.name, Number(row.bytes ?? 0)]));
    }).catch(() => null),
  ]);
  return { postgres, mysql };
}
