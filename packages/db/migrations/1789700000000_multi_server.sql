-- Çoklu sunucu yönetimi: uzak düğümler, sunucu bazlı yetkiler ve uygulama hedefi.
-- Geriye dönük uyumludur: tek sunuculu kurulumlarda managed_servers boştur ve
-- apps.server_id NULL kalarak yerel sunucuyu işaret eder.

CREATE TABLE IF NOT EXISTS managed_servers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(60) NOT NULL UNIQUE,
  slug VARCHAR(40) NOT NULL UNIQUE,
  host VARCHAR(255) NOT NULL,
  port INTEGER NOT NULL DEFAULT 9443 CHECK (port BETWEEN 1 AND 65535),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  token_encrypted TEXT NOT NULL,
  ca_cert_pem TEXT NOT NULL,
  client_cert_pem TEXT NOT NULL,
  client_key_encrypted TEXT NOT NULL,
  agent_cert_pem TEXT NOT NULL,
  agent_key_encrypted TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'online', 'offline', 'error')),
  last_seen_at TIMESTAMPTZ,
  last_error TEXT,
  latency_ms INTEGER,
  agent_version VARCHAR(60),
  docker_version VARCHAR(60),
  os_info VARCHAR(160),
  cpu_cores INTEGER,
  memory_total_bytes BIGINT,
  last_metrics JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS server_permissions (
  server_id INTEGER NOT NULL REFERENCES managed_servers(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_level VARCHAR(20) NOT NULL CHECK (access_level IN ('viewer', 'operator', 'deployer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);

CREATE INDEX IF NOT EXISTS server_permissions_user_idx ON server_permissions (user_id);

ALTER TABLE apps
  ADD COLUMN IF NOT EXISTS server_id INTEGER REFERENCES managed_servers(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS apps_server_id_idx ON apps (server_id);
