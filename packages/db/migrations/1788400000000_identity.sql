-- Up Migration
-- İki adımlı giriş, açık oturumlar ve işlem kaydı. Yalnız ekleme yapar:
-- eski sürüm bu sütunları görmezden gelir.

ALTER TABLE users
  -- AES-256-GCM ile şifreli; anahtar ops/generated/panel-secret.key.
  ADD COLUMN totp_secret_enc TEXT,
  -- NULL = kurulum başlamış ama onaylanmamış ya da hiç kurulmamış.
  ADD COLUMN totp_enabled_at TIMESTAMPTZ,
  -- Son kabul edilen 30 saniyelik dilim: aynı kod ikinci kez kullanılamaz.
  ADD COLUMN totp_last_step BIGINT;

CREATE TABLE user_recovery_codes (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash VARCHAR(64) NOT NULL,
    used_at TIMESTAMPTZ,
    UNIQUE (user_id, code_hash)
);

ALTER TABLE sessions
  ADD COLUMN ip VARCHAR(45),
  ADD COLUMN user_agent VARCHAR(300),
  ADD COLUMN last_seen_at TIMESTAMPTZ;

CREATE TABLE audit_events (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kind VARCHAR(16) NOT NULL CHECK (kind IN ('auth', 'change')),
    -- Hesap silinse de kayıt kalır; actor o anki adı taşır.
    user_id INT REFERENCES users(id) ON DELETE SET NULL,
    actor VARCHAR(255) NOT NULL,
    action VARCHAR(200) NOT NULL,
    target VARCHAR(255),
    outcome VARCHAR(8) NOT NULL CHECK (outcome IN ('ok', 'denied', 'error')),
    ip VARCHAR(45)
);
CREATE INDEX idx_audit_events_kind ON audit_events(kind, id DESC);
CREATE INDEX idx_audit_events_user ON audit_events(user_id, id DESC);
CREATE INDEX idx_audit_events_created ON audit_events(created_at);

-- Down Migration
DROP TABLE IF EXISTS audit_events;
ALTER TABLE sessions
  DROP COLUMN IF EXISTS last_seen_at,
  DROP COLUMN IF EXISTS user_agent,
  DROP COLUMN IF EXISTS ip;
DROP TABLE IF EXISTS user_recovery_codes;
ALTER TABLE users
  DROP COLUMN IF EXISTS totp_last_step,
  DROP COLUMN IF EXISTS totp_enabled_at,
  DROP COLUMN IF EXISTS totp_secret_enc;
