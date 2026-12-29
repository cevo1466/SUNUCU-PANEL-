-- Up Migration
-- Studio Teşhis: ölçüm turları ve aynı nedenden açılan tek olay.
CREATE TABLE IF NOT EXISTS diagnosis_runs (
  id BIGSERIAL PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  symptom TEXT NOT NULL,
  -- manual, scheduled, change, repair
  reason TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  findings JSONB NOT NULL,
  checks JSONB NOT NULL,
  -- son değişiklikler ve ölçüm süreleri
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  duration_ms INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS diagnosis_runs_domain_idx ON diagnosis_runs (domain_id, id DESC);

CREATE TABLE IF NOT EXISTS diagnosis_incidents (
  id SERIAL PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  cause TEXT NOT NULL,
  service TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  finding JSONB NOT NULL,
  -- [{"at", "text"}]: açılma, önemli değişim, onarım ve iyileşme
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS diagnosis_incidents_open_idx ON diagnosis_incidents (domain_id, cause) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS diagnosis_incidents_domain_idx ON diagnosis_incidents (domain_id, opened_at DESC);

-- Down Migration
DROP TABLE diagnosis_incidents;
DROP TABLE diagnosis_runs;
