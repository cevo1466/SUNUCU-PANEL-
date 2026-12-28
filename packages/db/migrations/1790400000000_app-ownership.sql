-- Up Migration
-- Uygulamanın açık sahibi, müşterinin kendi GitHub bağlantısı ve paketin yayın izinleri.
-- Yalnız ekler. Var olan uygulamalar ve GitHub bağlantıları yöneticinin yönetiminde
-- kalır (user_id boş): yükseltme hiçbir müşteriye kendiliğinden yeni yetki vermez.

ALTER TABLE apps ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS apps_user_id_idx ON apps (user_id);

ALTER TABLE github_apps ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
-- Ad artık hesap içinde benzersizdir; başkasının bağlantı adı tahmin edilemesin.
ALTER TABLE github_apps DROP CONSTRAINT IF EXISTS github_apps_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS github_apps_owner_name_idx ON github_apps (COALESCE(user_id, 0), name);

ALTER TABLE hosting_plans
  ADD COLUMN IF NOT EXISTS apps_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_github BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_auto_deploy BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_store BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_compose BOOLEAN NOT NULL DEFAULT FALSE,
  -- Uygulamanın kurulabileceği sunucular: 0 panelin kendi sunucusu, diğerleri managed_servers.id.
  ADD COLUMN IF NOT EXISTS app_servers INTEGER[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS build_minutes INTEGER CHECK (build_minutes BETWEEN 1 AND 60),
  ADD COLUMN IF NOT EXISTS max_builds INTEGER CHECK (max_builds BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS daily_deploys INTEGER CHECK (daily_deploys >= 0);

-- Günlük yayın sayacı uygulamadan ayrı durur: uygulamayı silip yeniden açmak sayacı sıfırlamaz.
CREATE TABLE IF NOT EXISTS app_deploy_days (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  deploys INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Son savunma: panel kodundaki bir hata bile bir müşterinin uygulamasını başkasının
-- alan adına veya GitHub bağlantısına bağlayamasın.
CREATE OR REPLACE FUNCTION app_owner_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS NOT NULL AND NEW.domain_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM domains WHERE id = NEW.domain_id AND user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'app_owner_guard: domain' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.github_app_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM github_apps WHERE id = NEW.github_app_id AND user_id IS NOT DISTINCT FROM NEW.user_id) THEN
    RAISE EXCEPTION 'app_owner_guard: github' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS apps_owner_guard ON apps;
CREATE TRIGGER apps_owner_guard BEFORE INSERT OR UPDATE OF user_id, domain_id, github_app_id ON apps
  FOR EACH ROW EXECUTE FUNCTION app_owner_guard();

CREATE OR REPLACE FUNCTION domain_app_owner_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     AND EXISTS (SELECT 1 FROM apps WHERE domain_id = NEW.id AND user_id IS NOT NULL AND user_id IS DISTINCT FROM NEW.user_id) THEN
    RAISE EXCEPTION 'app_owner_guard: domain' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS domains_app_owner_guard ON domains;
CREATE TRIGGER domains_app_owner_guard BEFORE UPDATE OF user_id ON domains
  FOR EACH ROW EXECUTE FUNCTION domain_app_owner_guard();

-- Down Migration
DROP TRIGGER IF EXISTS domains_app_owner_guard ON domains;
DROP FUNCTION IF EXISTS domain_app_owner_guard();
DROP TRIGGER IF EXISTS apps_owner_guard ON apps;
DROP FUNCTION IF EXISTS app_owner_guard();
DROP TABLE IF EXISTS app_deploy_days;
ALTER TABLE hosting_plans
  DROP COLUMN IF EXISTS daily_deploys, DROP COLUMN IF EXISTS max_builds, DROP COLUMN IF EXISTS build_minutes,
  DROP COLUMN IF EXISTS app_servers, DROP COLUMN IF EXISTS allow_compose, DROP COLUMN IF EXISTS allow_store,
  DROP COLUMN IF EXISTS allow_auto_deploy, DROP COLUMN IF EXISTS allow_github, DROP COLUMN IF EXISTS apps_enabled;
DROP INDEX IF EXISTS github_apps_owner_name_idx;
ALTER TABLE github_apps DROP COLUMN IF EXISTS user_id;
DROP INDEX IF EXISTS apps_user_id_idx;
ALTER TABLE apps DROP COLUMN IF EXISTS user_id;
