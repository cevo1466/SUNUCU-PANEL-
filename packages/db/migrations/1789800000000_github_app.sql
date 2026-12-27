-- GitHub App bağlantıları (en az yetkili kurulum belirteci, özel depolar).
-- Geriye dönük uyumludur: mevcut uygulamalar token_encrypted (PAT) veya herkese
-- açık depolarla aynı şekilde çalışmaya devam eder.

CREATE TABLE IF NOT EXISTS github_apps (
  id SERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  app_id VARCHAR(40) NOT NULL,
  installation_id VARCHAR(40) NOT NULL,
  private_key_encrypted TEXT NOT NULL,
  webhook_secret_encrypted TEXT,
  account_login VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE apps
  ADD COLUMN IF NOT EXISTS github_app_id INTEGER REFERENCES github_apps(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS apps_github_app_id_idx ON apps (github_app_id);
