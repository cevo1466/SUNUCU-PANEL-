-- Up Migration
-- Abonelik, özel limit, ekip üyesi, askıya alma ve hesap başına işlem sınırları (docs/ACCOUNTS.md).
-- Var olan hesapların hiçbirine kayıt açılmaz: aboneliği olmayan hesap süresiz ve kısıtsızdır.

-- Hesabın PHP, Apache, Redis ve zamanlanmış görevlerinin toplamı (cgroup v2); NULL = sınırsız.
ALTER TABLE hosting_plans
  ADD COLUMN IF NOT EXISTS web_cpu_percent INT CHECK (web_cpu_percent BETWEEN 10 AND 6400),
  ADD COLUMN IF NOT EXISTS web_memory_mb INT CHECK (web_memory_mb BETWEEN 128 AND 10000000),
  ADD COLUMN IF NOT EXISTS web_processes INT CHECK (web_processes BETWEEN 20 AND 100000),
  ADD COLUMN IF NOT EXISTS web_io_mbps INT CHECK (web_io_mbps BETWEEN 1 AND 100000),
  -- Site başına, Nginx'te uygulanır.
  ADD COLUMN IF NOT EXISTS max_connections INT CHECK (max_connections BETWEEN 1 AND 100000),
  ADD COLUMN IF NOT EXISTS entry_processes INT CHECK (entry_processes BETWEEN 1 AND 10000),
  -- Veritabanı kullanıcısı başına.
  ADD COLUMN IF NOT EXISTS db_connections INT CHECK (db_connections BETWEEN 1 AND 10000);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Paketteki sınırların bu hesaba özel karşılığı; anahtar yoksa paket geçerlidir, null sınırsızdır.
  overrides JSONB NOT NULL DEFAULT '{}',
  -- NULL = süresiz. Süre sonunda ne olacağını on_expiry belirler; varsayılan yalnız bildirimdir.
  renews_at DATE,
  period_months INT CHECK (period_months BETWEEN 1 AND 120),
  grace_days INT NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 365),
  notice_days INT NOT NULL DEFAULT 14 CHECK (notice_days BETWEEN 0 AND 180),
  on_expiry VARCHAR(10) NOT NULL DEFAULT 'notify' CHECK (on_expiry IN ('notify', 'suspend')),
  -- Aynı bildirim yinelenmesin: "2027-01-31:soon" gibi son gönderilen.
  last_notice VARCHAR(40),
  note TEXT NOT NULL DEFAULT '',
  suspended_at TIMESTAMPTZ,
  suspend_reason VARCHAR(10) CHECK (suspend_reason IN ('manual', 'expired')),
  suspend_note TEXT NOT NULL DEFAULT '',
  -- Yöneticinin askıya aldığı müşteriyi bayi açamaz.
  suspended_by_admin BOOLEAN NOT NULL DEFAULT FALSE,
  -- Uygulanan etkiler (lib/subscriptions.ts EFFECTS). Askı kalkınca NULL olur.
  effects JSONB,
  -- Askının kendisinin durdurduğu uygulamalar; yalnız bunlar geri açılır.
  stopped_apps JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscription_events (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor VARCHAR(255) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS subscription_events_user_idx ON subscription_events (user_id, id DESC);

-- Hesap sahibinin panelde gördüğü bildirimler.
CREATE TABLE IF NOT EXISTS account_notices (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  level VARCHAR(10) NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'critical')),
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS account_notices_user_idx ON account_notices (user_id, id DESC);

-- Yayını askı mı durdurdu? Müşterinin kendi durdurduğu site askı kalkınca açılmaz.
ALTER TABLE domains ADD COLUMN IF NOT EXISTS suspend_paused BOOLEAN NOT NULL DEFAULT FALSE;

-- Veritabanı kullanıcısındaki bağlantı sınırını panel mi koydu?
ALTER TABLE panel_databases ADD COLUMN IF NOT EXISTS connection_limit BOOLEAN NOT NULL DEFAULT FALSE;

-- Ekip üyesi: kendi parolası ve iki adımlı girişi olan, başka bir hesabın sınırlı yetkilisi.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS owner_id INT REFERENCES users(id) ON DELETE CASCADE,
  -- {"areas": {"files": "write", …}, "domains": null | [id, …]}
  ADD COLUMN IF NOT EXISTS member_scope JSONB;
CREATE INDEX IF NOT EXISTS users_owner_idx ON users (owner_id) WHERE owner_id IS NOT NULL;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'reseller', 'customer', 'member'));
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_member_check;
ALTER TABLE users ADD CONSTRAINT users_member_check CHECK ((role = 'member') = (owner_id IS NOT NULL));

-- Hesabın geçerli sınırları: paket + özel limitler. Paketi yoksa satır dönmez.
CREATE OR REPLACE FUNCTION account_plan(account INT) RETURNS SETOF hosting_plans LANGUAGE sql STABLE AS $$
  SELECT r.* FROM users u
    JOIN hosting_plans p ON p.id = u.plan_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    CROSS JOIN LATERAL jsonb_populate_record(p, COALESCE(s.overrides, '{}'::jsonb)) r
   WHERE u.id = account
$$;

-- Hesap bu hizmet için askıda mı? Servis ayarlarını üreten sorgular buna bakar.
CREATE OR REPLACE FUNCTION account_suspended(account INT, service TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT s.effects ->> service FROM subscriptions s WHERE s.user_id = account AND s.suspended_at IS NOT NULL
$$;

-- Down Migration
DROP FUNCTION IF EXISTS account_suspended(INT, TEXT);
DROP FUNCTION IF EXISTS account_plan(INT);
DELETE FROM users WHERE role = 'member';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_member_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'reseller', 'customer'));
ALTER TABLE users DROP COLUMN IF EXISTS member_scope, DROP COLUMN IF EXISTS owner_id;
ALTER TABLE panel_databases DROP COLUMN IF EXISTS connection_limit;
ALTER TABLE domains DROP COLUMN IF EXISTS suspend_paused;
DROP TABLE IF EXISTS account_notices;
DROP TABLE IF EXISTS subscription_events;
DROP TABLE IF EXISTS subscriptions;
ALTER TABLE hosting_plans DROP COLUMN IF EXISTS web_cpu_percent, DROP COLUMN IF EXISTS web_memory_mb, DROP COLUMN IF EXISTS web_processes,
  DROP COLUMN IF EXISTS web_io_mbps, DROP COLUMN IF EXISTS max_connections, DROP COLUMN IF EXISTS entry_processes, DROP COLUMN IF EXISTS db_connections;
