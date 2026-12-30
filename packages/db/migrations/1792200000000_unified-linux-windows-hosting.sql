-- Up Migration
-- v3.5.0: Unified Linux & Windows Hosting.
-- Eklemeli (expand-only) ve geriye donuk uyumlu sema gecisi: mevcut Linux siteleri, paketler ve musteriler etkilenmez.

ALTER TABLE hosting_plans
  ADD COLUMN IF NOT EXISTS default_platform VARCHAR(10) NOT NULL DEFAULT 'linux' CHECK (default_platform IN ('linux', 'windows')),
  ADD COLUMN IF NOT EXISTS allow_platform_choice BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS server_assignment_mode VARCHAR(10) NOT NULL DEFAULT 'auto' CHECK (server_assignment_mode IN ('auto', 'manual')),
  ADD COLUMN IF NOT EXISTS linux_servers INT[] NOT NULL DEFAULT '{0}',
  ADD COLUMN IF NOT EXISTS windows_servers INT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS allow_php BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_aspnet_core BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_aspnet_framework BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_classic_asp BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_mysql BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_mssql BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS windows_max_sites INT CHECK (windows_max_sites >= 0),
  ADD COLUMN IF NOT EXISTS windows_max_mssql_dbs INT CHECK (windows_max_mssql_dbs >= 0),
  ADD COLUMN IF NOT EXISTS windows_disk_mb INT CHECK (windows_disk_mb >= 1),
  ADD COLUMN IF NOT EXISTS windows_memory_mb INT CHECK (windows_memory_mb >= 64);

CREATE OR REPLACE FUNCTION account_plan(account INT) RETURNS SETOF hosting_plans LANGUAGE sql STABLE AS $$
  SELECT r.* FROM users u
    JOIN hosting_plans p ON p.id = u.plan_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    CROSS JOIN LATERAL jsonb_populate_record(p, COALESCE(s.overrides, '{}'::jsonb)) r
   WHERE u.id = account
$$;

ALTER TABLE managed_servers
  ADD COLUMN IF NOT EXISTS maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS accepting_accounts BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS max_domains_capacity INT CHECK (max_domains_capacity >= 0);

CREATE TABLE IF NOT EXISTS customer_server_restrictions (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server_id INT NOT NULL REFERENCES managed_servers(id) ON DELETE CASCADE,
  mode VARCHAR(10) NOT NULL DEFAULT 'deny' CHECK (mode IN ('allow', 'deny')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, server_id)
);
CREATE INDEX IF NOT EXISTS customer_server_restrictions_user_idx ON customer_server_restrictions (user_id);

ALTER TABLE domains
  ADD COLUMN IF NOT EXISTS linux_server_id INT REFERENCES managed_servers(id) ON DELETE SET NULL;

ALTER TABLE windows_sites
  ADD COLUMN IF NOT EXISTS https_redirect BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS custom_error_pages JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS ssl_thumbprint TEXT,
  ADD COLUMN IF NOT EXISTS ssl_subject TEXT,
  ADD COLUMN IF NOT EXISTS ssl_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ftp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS idle_timeout_minutes INT NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS recycle_minutes INT NOT NULL DEFAULT 1740;

-- Down Migration
ALTER TABLE windows_sites
  DROP COLUMN IF EXISTS recycle_minutes,
  DROP COLUMN IF EXISTS idle_timeout_minutes,
  DROP COLUMN IF EXISTS ftp_enabled,
  DROP COLUMN IF EXISTS ssl_expires_at,
  DROP COLUMN IF EXISTS ssl_subject,
  DROP COLUMN IF EXISTS ssl_thumbprint,
  DROP COLUMN IF EXISTS custom_error_pages,
  DROP COLUMN IF EXISTS https_redirect;

ALTER TABLE domains DROP COLUMN IF EXISTS linux_server_id;
DROP INDEX IF EXISTS customer_server_restrictions_user_idx;
DROP TABLE IF EXISTS customer_server_restrictions;

ALTER TABLE managed_servers
  DROP COLUMN IF EXISTS max_domains_capacity,
  DROP COLUMN IF EXISTS accepting_accounts,
  DROP COLUMN IF EXISTS maintenance_mode;

ALTER TABLE hosting_plans
  DROP COLUMN IF EXISTS windows_memory_mb,
  DROP COLUMN IF EXISTS windows_disk_mb,
  DROP COLUMN IF EXISTS windows_max_mssql_dbs,
  DROP COLUMN IF EXISTS windows_max_sites,
  DROP COLUMN IF EXISTS allow_mssql,
  DROP COLUMN IF EXISTS allow_mysql,
  DROP COLUMN IF EXISTS allow_classic_asp,
  DROP COLUMN IF EXISTS allow_aspnet_framework,
  DROP COLUMN IF EXISTS allow_aspnet_core,
  DROP COLUMN IF EXISTS allow_php,
  DROP COLUMN IF EXISTS windows_servers,
  DROP COLUMN IF EXISTS linux_servers,
  DROP COLUMN IF EXISTS server_assignment_mode,
  DROP COLUMN IF EXISTS allow_platform_choice,
  DROP COLUMN IF EXISTS default_platform;

CREATE OR REPLACE FUNCTION account_plan(account INT) RETURNS SETOF hosting_plans LANGUAGE sql STABLE AS $$
  SELECT r.* FROM users u
    JOIN hosting_plans p ON p.id = u.plan_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    CROSS JOIN LATERAL jsonb_populate_record(p, COALESCE(s.overrides, '{}'::jsonb)) r
   WHERE u.id = account
$$;
