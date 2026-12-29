-- Modül Merkezi: sunucu modüllerinin iş geçmişi, idempotency kilidi ve durum takibi.
-- Yalnız genişleten (additive) geçiş: v3.0.0 paneli bu tablolar varken sorunsuz çalışır.

CREATE TABLE IF NOT EXISTS module_jobs (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  module_id TEXT NOT NULL,
  action TEXT NOT NULL,
  server_id INTEGER REFERENCES managed_servers(id) ON DELETE SET NULL,
  target_scope TEXT NOT NULL DEFAULT 'local',
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT NOT NULL DEFAULT 'preflight',
  stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  error TEXT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_module_jobs_module_created
  ON module_jobs (module_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_module_jobs_status
  ON module_jobs (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_module_jobs_server
  ON module_jobs (server_id, created_at DESC);

CREATE TABLE IF NOT EXISTS module_states (
  id SERIAL PRIMARY KEY,
  module_id TEXT NOT NULL,
  target_key TEXT NOT NULL DEFAULT 'local',
  server_id INTEGER REFERENCES managed_servers(id) ON DELETE SET NULL,
  installed_version TEXT,
  last_verified_state TEXT NOT NULL DEFAULT 'unknown',
  ownership JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_checked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (module_id, target_key)
);

-- Down Migration
-- Geri dönüşte müşteri verisi korunur; bu ek tablolar bırakılır.
