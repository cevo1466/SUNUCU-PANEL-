-- Up Migration
-- Site başına web ayarları, ek adlar ve alt alan adları. Yalnız ekler; boş ayar v2 davranışıdır.
ALTER TABLE domains
  ADD COLUMN IF NOT EXISTS web_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Alt alan adı kendi sitesi, kullanıcısı ve PHP'si olan ayrı bir satırdır; bağ yalnız gösterim ve paket sayımı içindir.
  ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES domains(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS domains_parent_idx ON domains (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS domain_aliases (
  id SERIAL PRIMARY KEY,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name = lower(name)),
  -- alias: aynı siteyi bu adla da açar. redirect: ana ada yönlendirir.
  kind TEXT NOT NULL DEFAULT 'alias' CHECK (kind IN ('alias', 'redirect')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name)
);
CREATE INDEX IF NOT EXISTS domain_aliases_domain_idx ON domain_aliases (domain_id);

ALTER TABLE hosting_plans
  ADD COLUMN IF NOT EXISTS max_subdomains INTEGER,
  ADD COLUMN IF NOT EXISTS max_aliases INTEGER,
  ADD COLUMN IF NOT EXISTS php_version TEXT,
  ADD COLUMN IF NOT EXISTS php_memory_mb INTEGER,
  ADD COLUMN IF NOT EXISTS php_workers INTEGER;

-- Son savunma: bir ad aynı anda hem bir site hem başka bir sitenin ek adı olamaz.
CREATE FUNCTION domain_name_is_free() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'domains' THEN
    IF EXISTS (SELECT 1 FROM domain_aliases WHERE name IN (lower(NEW.domain_name), 'www.' || lower(NEW.domain_name)) OR 'www.' || name = lower(NEW.domain_name)) THEN
      RAISE unique_violation USING MESSAGE = 'Bu ad başka bir sitenin ek adı olarak kullanılıyor.';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM domains WHERE lower(domain_name) IN (NEW.name, 'www.' || NEW.name) OR 'www.' || lower(domain_name) = NEW.name)
     OR EXISTS (SELECT 1 FROM domain_aliases WHERE id <> NEW.id AND (name = 'www.' || NEW.name OR 'www.' || name = NEW.name)) THEN
    RAISE unique_violation USING MESSAGE = 'Bu ad panelde zaten kullanılıyor.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER domains_name_free BEFORE INSERT OR UPDATE OF domain_name ON domains FOR EACH ROW EXECUTE FUNCTION domain_name_is_free();
CREATE TRIGGER domain_aliases_name_free BEFORE INSERT OR UPDATE OF name ON domain_aliases FOR EACH ROW EXECUTE FUNCTION domain_name_is_free();

-- Down Migration
DROP TRIGGER domain_aliases_name_free ON domain_aliases;
DROP TRIGGER domains_name_free ON domains;
DROP FUNCTION domain_name_is_free();
ALTER TABLE hosting_plans DROP COLUMN php_workers, DROP COLUMN php_memory_mb, DROP COLUMN php_version, DROP COLUMN max_aliases, DROP COLUMN max_subdomains;
DROP TABLE domain_aliases;
ALTER TABLE domains DROP COLUMN parent_id, DROP COLUMN web_settings;
