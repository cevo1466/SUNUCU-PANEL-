-- v3.2.0: Linux uzerinde yerlesik ASP.NET Core yayinlama, ZIP / hazir yayin paketi ve onayli EF Core migration kayitlari.
-- Yalnizca eklemeli (expand-only) gecis: mevcut uygulamalar ve surumler degismez.

ALTER TABLE apps
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'git',
  ADD COLUMN IF NOT EXISTS project_path TEXT,
  ADD COLUMN IF NOT EXISTS run_tests BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS nuget_config_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS source_archive_id TEXT;

CREATE TABLE IF NOT EXISTS app_ef_migrations (
  id BIGSERIAL PRIMARY KEY,
  app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  database_engine TEXT NOT NULL,
  migration_name TEXT NOT NULL DEFAULT 'manual',
  preview_sql TEXT NOT NULL,
  backup_ref TEXT,
  status TEXT NOT NULL DEFAULT 'previewed',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  output TEXT
);

CREATE INDEX IF NOT EXISTS app_ef_migrations_app_idx
  ON app_ef_migrations (app_id, id DESC);
