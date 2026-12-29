-- v3.3.0: Istege bagli Windows Hosting kontrol duzlemi semasi.
-- Yalnizca eklemeli (expand-only) gecis: Linux kurulumlarda bos kalir, sifir kaynak tuketir.

ALTER TABLE managed_servers
  ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'linux',
  ADD COLUMN IF NOT EXISTS capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_compatibility JSONB,
  ADD COLUMN IF NOT EXISTS pairing_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS pairing_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pairing_used_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cert_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cert_revoked_at TIMESTAMPTZ;

ALTER TABLE domains
  ADD COLUMN IF NOT EXISTS hosting_platform TEXT NOT NULL DEFAULT 'linux',
  ADD COLUMN IF NOT EXISTS windows_server_id INTEGER REFERENCES managed_servers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS windows_sites (
  id SERIAL PRIMARY KEY,
  domain_id INTEGER REFERENCES domains(id) ON DELETE SET NULL,
  server_id INTEGER NOT NULL REFERENCES managed_servers(id) ON DELETE RESTRICT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  site_name TEXT NOT NULL,
  app_pool_name TEXT NOT NULL,
  site_kind TEXT NOT NULL DEFAULT 'static',
  physical_path TEXT NOT NULL,
  clr_version TEXT NOT NULL DEFAULT '',
  pipeline_mode TEXT NOT NULL DEFAULT 'Integrated',
  enable_32bit BOOLEAN NOT NULL DEFAULT FALSE,
  bindings JSONB NOT NULL DEFAULT '[]'::jsonb,
  default_doc TEXT NOT NULL DEFAULT 'index.html',
  imported_existing BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active',
  last_error TEXT,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (server_id, site_name)
);

CREATE INDEX IF NOT EXISTS windows_sites_server_idx ON windows_sites (server_id);
CREATE INDEX IF NOT EXISTS windows_sites_domain_idx ON windows_sites (domain_id);

CREATE TABLE IF NOT EXISTS windows_mssql_instances (
  id SERIAL PRIMARY KEY,
  server_id INTEGER NOT NULL REFERENCES managed_servers(id) ON DELETE RESTRICT,
  instance_name TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT 'Express',
  version TEXT,
  host TEXT NOT NULL DEFAULT '127.0.0.1',
  port INTEGER NOT NULL DEFAULT 1433,
  tls_verified BOOLEAN NOT NULL DEFAULT FALSE,
  attached_existing BOOLEAN NOT NULL DEFAULT TRUE,
  max_db_size_gb INTEGER,
  status TEXT NOT NULL DEFAULT 'ready',
  last_error TEXT,
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (server_id, instance_name)
);

CREATE TABLE IF NOT EXISTS windows_mssql_databases (
  id SERIAL PRIMARY KEY,
  instance_id INTEGER NOT NULL REFERENCES windows_mssql_instances(id) ON DELETE RESTRICT,
  server_id INTEGER NOT NULL REFERENCES managed_servers(id) ON DELETE RESTRICT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  domain_id INTEGER REFERENCES domains(id) ON DELETE SET NULL,
  db_name TEXT NOT NULL,
  login_name TEXT NOT NULL,
  db_collation TEXT NOT NULL DEFAULT 'Turkish_CI_AS',
  quota_mb INTEGER,
  used_mb INTEGER,
  status TEXT NOT NULL DEFAULT 'ready',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (instance_id, db_name)
);

CREATE TABLE IF NOT EXISTS windows_mssql_backups (
  id BIGSERIAL PRIMARY KEY,
  database_id INTEGER NOT NULL REFERENCES windows_mssql_databases(id) ON DELETE CASCADE,
  server_id INTEGER NOT NULL REFERENCES managed_servers(id) ON DELETE RESTRICT,
  backup_file TEXT NOT NULL,
  size_bytes BIGINT,
  sha256 TEXT,
  header_info JSONB,
  verified_restore_db TEXT,
  verified_row_count INTEGER,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS windows_mssql_backups_db_idx ON windows_mssql_backups (database_id, id DESC);
