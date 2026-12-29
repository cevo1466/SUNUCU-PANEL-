-- Up Migration
-- Yedek planı: '*' bütün siteler için varsayılan, satırı olan alan adı kendi planını kullanır.
CREATE TABLE backup_policies (
  scope VARCHAR(255) PRIMARY KEY,
  mode VARCHAR(12) NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'incremental')),
  -- Artımlıda her kaç yedekte bir tam yedek alınır (zincirin en uzun hâli).
  full_every SMALLINT NOT NULL DEFAULT 7 CHECK (full_every BETWEEN 2 AND 31),
  -- NULL: sunucunun BACKUP_KEEP değeri.
  keep SMALLINT CHECK (keep BETWEEN 1 AND 365),
  frequency VARCHAR(8) NOT NULL DEFAULT 'daily' CHECK (frequency IN ('off', '6h', 'daily', 'weekly')),
  -- Sunucu saati (UTC).
  hour SMALLINT NOT NULL DEFAULT 2 CHECK (hour BETWEEN 0 AND 23),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Seçmeli geri yükleme ve tam hesap işleri. Alan adı silinse de geçmiş kalır.
CREATE TABLE backup_jobs (
  id BIGSERIAL PRIMARY KEY,
  scope VARCHAR(255) NOT NULL,
  domain_id INTEGER REFERENCES domains(id) ON DELETE SET NULL,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('restore', 'account-backup', 'account-restore')),
  archive_name VARCHAR(64),
  status VARCHAR(12) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed', 'cancelled')),
  cancel BOOLEAN NOT NULL DEFAULT FALSE,
  steps JSONB NOT NULL DEFAULT '[]',
  safety_archive VARCHAR(64),
  error TEXT,
  actor VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX backup_jobs_running ON backup_jobs(scope) WHERE status = 'running';
CREATE INDEX backup_jobs_scope ON backup_jobs(scope, id DESC);

-- Down Migration
DROP TABLE backup_jobs;
DROP TABLE backup_policies;
