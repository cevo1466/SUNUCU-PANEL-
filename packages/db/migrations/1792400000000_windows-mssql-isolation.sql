-- Up Migration
ALTER TABLE windows_mssql_databases ADD COLUMN IF NOT EXISTS database_guid UUID;
ALTER TABLE windows_mssql_databases ADD COLUMN IF NOT EXISTS login_sid TEXT;

-- Eski yinelenen satırları silmeden her adın ilk kaydını indekste tut.
DO $$
DECLARE duplicates TEXT;
BEGIN
  LOCK TABLE windows_mssql_databases IN SHARE ROW EXCLUSIVE MODE;
  SELECT string_agg(id::text, ',') INTO duplicates FROM (
    SELECT id, row_number() OVER (PARTITION BY instance_id, LOWER(login_name) ORDER BY id) AS rn
    FROM windows_mssql_databases
  ) ranked WHERE rn > 1;
  EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS windows_mssql_login_ci_idx
    ON windows_mssql_databases (instance_id, LOWER(login_name))' ||
    CASE WHEN duplicates IS NULL THEN '' ELSE ' WHERE id NOT IN (' || duplicates || ')' END;
END $$;
