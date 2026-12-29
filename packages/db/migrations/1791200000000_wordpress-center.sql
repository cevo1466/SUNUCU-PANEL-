-- Up Migration
-- WordPress merkezi: panelin tanıdığı kurulumlar ve üzerlerinde yapılan işler. Sitenin kendisi değişmez.
CREATE TABLE IF NOT EXISTS wordpress_sites (
  id SERIAL PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  -- Sitenin klasöründeki yeri (ör. "public", "public/blog").
  path TEXT NOT NULL,
  -- Yönetilemeyen kurulumun nedeni: multisite, composer, not_isolated, unconfigured
  unsupported TEXT,
  inventory JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  checked_at TIMESTAMPTZ,
  -- {"core": "off|minor|all", "plugins": false, "themes": false, "exclude": []}
  auto_update JSONB NOT NULL DEFAULT '{}'::jsonb,
  auto_checked_at TIMESTAMPTZ,
  -- Deneme (staging) kopyasının canlısı ve kopya anındaki tablo izleri.
  staging_of INTEGER REFERENCES wordpress_sites(id) ON DELETE SET NULL,
  clone_marks JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (domain_id, path)
);

CREATE TABLE IF NOT EXISTS wordpress_jobs (
  id TEXT PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES wordpress_sites(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'failed', 'review', 'rolled_back')),
  input JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Geri dönüş dosyaları duruyor mu?
  revertible BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS wordpress_jobs_site_idx ON wordpress_jobs (site_id, created_at DESC);
-- Bir sitede aynı anda tek iş.
CREATE UNIQUE INDEX IF NOT EXISTS wordpress_jobs_one_idx ON wordpress_jobs (site_id) WHERE state = 'running';

-- Down Migration
DROP TABLE wordpress_jobs;
DROP TABLE wordpress_sites;
