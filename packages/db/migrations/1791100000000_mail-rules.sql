-- Up Migration
-- Yönlendirme, takma ad, tatil yanıtı, filtre ve dış posta yönlendirmesi. Yalnız ekler; boş ayar eski davranıştır.
ALTER TABLE mail_accounts
  -- {"forward": [], "keep_copy": true, "vacation": {...}|null, "filters": [...]} (lib/mail-rules.ts)
  ADD COLUMN IF NOT EXISTS rules JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE domains
  -- local: posta bu sunucuda. external: MX başka yerde (Microsoft 365, Google...); siteden çıkan ileti oraya gider.
  ADD COLUMN IF NOT EXISTS mail_routing TEXT NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS mail_filters JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS mail_aliases (
  id SERIAL PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  -- '*' alan adının tanımlı olmayan bütün adresleridir.
  local_part TEXT NOT NULL CHECK (local_part = lower(local_part)),
  targets TEXT[] NOT NULL CHECK (cardinality(targets) BETWEEN 1 AND 50),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (domain_id, local_part)
);

-- IMAP taşıma işleri. Parola hiçbir yere yazılmaz; sürdürmek için yeniden sorulur.
CREATE TABLE IF NOT EXISTS mail_imports (
  id TEXT PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  mail_account_id INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  security TEXT NOT NULL,
  verify BOOLEAN NOT NULL DEFAULT TRUE,
  since DATE,
  username TEXT NOT NULL,
  folders JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mail_imports_domain_idx ON mail_imports (domain_id);

-- Down Migration
DROP TABLE mail_imports;
DROP TABLE mail_aliases;
ALTER TABLE domains DROP COLUMN mail_filters, DROP COLUMN mail_routing;
ALTER TABLE mail_accounts DROP COLUMN rules;
