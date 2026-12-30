-- Up Migration
-- v3.4.0: Self-Service Hosting & Customer Management.
-- Paket bazli yetkilendirme, musteri bazli Cloudflare kimlik bilgileri ve DNS TXT alan adi sahipligi dogrulamasi.
-- Yalnizca eklemeli (geriye donuk uyumlu): mevcut paketlerin ve musterilerin yetkileri bozulmaz.

ALTER TABLE hosting_plans
  ADD COLUMN IF NOT EXISTS allow_domain_create BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_domain_delete BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_subdomains BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_aliases BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_dns BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_ssl BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_mail BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_ftp BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_databases BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_wordpress BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_backups BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_linux_hosting BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allow_windows_hosting BOOLEAN NOT NULL DEFAULT FALSE;

-- Composite row tipi guncel hosting_plans sutunlariyla eslessin.
CREATE OR REPLACE FUNCTION account_plan(account INT) RETURNS SETOF hosting_plans LANGUAGE sql STABLE AS $$
  SELECT r.* FROM users u
    JOIN hosting_plans p ON p.id = u.plan_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    CROSS JOIN LATERAL jsonb_populate_record(p, COALESCE(s.overrides, '{}'::jsonb)) r
   WHERE u.id = account
$$;

-- Musteri/bayi bazli sifreli Cloudflare API anahtarlari (global sunucu token'indan tamamen ayri).
CREATE TABLE IF NOT EXISTS cloudflare_credentials (
  user_id INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_encrypted TEXT NOT NULL,
  label VARCHAR(80) NOT NULL DEFAULT '',
  allowed_zones TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- DNS TXT ile alan adi sahipligi dogrulama kayitlari.
CREATE TABLE IF NOT EXISTS domain_verifications (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain_name VARCHAR(255) NOT NULL,
  token VARCHAR(64) NOT NULL,
  verified_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, domain_name)
);
CREATE INDEX IF NOT EXISTS domain_verifications_domain_idx ON domain_verifications (lower(domain_name));

-- Down Migration
DROP INDEX IF EXISTS domain_verifications_domain_idx;
DROP TABLE IF EXISTS domain_verifications;
DROP TABLE IF EXISTS cloudflare_credentials;
ALTER TABLE hosting_plans
  DROP COLUMN IF EXISTS allow_windows_hosting,
  DROP COLUMN IF EXISTS allow_linux_hosting,
  DROP COLUMN IF EXISTS allow_backups,
  DROP COLUMN IF EXISTS allow_wordpress,
  DROP COLUMN IF EXISTS allow_databases,
  DROP COLUMN IF EXISTS allow_ftp,
  DROP COLUMN IF EXISTS allow_mail,
  DROP COLUMN IF EXISTS allow_ssl,
  DROP COLUMN IF EXISTS allow_dns,
  DROP COLUMN IF EXISTS allow_aliases,
  DROP COLUMN IF EXISTS allow_subdomains,
  DROP COLUMN IF EXISTS allow_domain_delete,
  DROP COLUMN IF EXISTS allow_domain_create;
CREATE OR REPLACE FUNCTION account_plan(account INT) RETURNS SETOF hosting_plans LANGUAGE sql STABLE AS $$
  SELECT r.* FROM users u
    JOIN hosting_plans p ON p.id = u.plan_id
    LEFT JOIN subscriptions s ON s.user_id = u.id
    CROSS JOIN LATERAL jsonb_populate_record(p, COALESCE(s.overrides, '{}'::jsonb)) r
   WHERE u.id = account
$$;
