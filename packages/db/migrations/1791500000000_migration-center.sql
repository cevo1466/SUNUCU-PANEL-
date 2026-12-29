-- Up Migration
-- Başka panelden taşıma işleri. Parola özeti, anahtar ve sertifika burada değil, işin çalışma klasöründedir (0600).
CREATE TABLE migrations_in (
  id BIGSERIAL PRIMARY KEY,
  kind VARCHAR(16) CHECK (kind IN ('cpanel', 'plesk', 'directadmin', 'studio', 'manual')),
  -- [{name, bytes, sha256}]
  files JSONB NOT NULL,
  options JSONB NOT NULL DEFAULT '{}',
  status VARCHAR(12) NOT NULL DEFAULT 'analyzing'
    CHECK (status IN ('analyzing', 'ready', 'queued', 'running', 'paused', 'ok', 'partial', 'failed', 'reverted', 'closed')),
  cancel BOOLEAN NOT NULL DEFAULT FALSE,
  progress JSONB,
  plan JSONB,
  choices JSONB,
  steps JSONB NOT NULL DEFAULT '[]',
  -- Bu işin açtıkları; geri alma yalnız bunlara dokunur.
  created JSONB NOT NULL DEFAULT '{"domains": [], "databases": []}',
  error TEXT,
  actor VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX migrations_in_status ON migrations_in(status, id);

-- Down Migration
DROP TABLE migrations_in;
