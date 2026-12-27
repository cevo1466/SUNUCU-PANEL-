-- Up Migration
-- Şifreli dış yedek deposu (S3 uyumlu). Yalnız ekleme yapar; tablo boşken
-- özellik kapalıdır ve yedekleme eskisi gibi çalışır.

CREATE TABLE backup_offsite (
    -- Tek depo: ikinci satır açılamaz.
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    endpoint TEXT NOT NULL,
    region VARCHAR(64) NOT NULL,
    bucket VARCHAR(63) NOT NULL,
    prefix VARCHAR(128) NOT NULL DEFAULT '',
    access_key TEXT NOT NULL,
    -- AES-256-GCM ile şifreli; anahtar ops/generated/panel-secret.key.
    secret_key_enc TEXT NOT NULL,
    recovery_key_enc TEXT NOT NULL,
    -- Domain başına dış depoda tutulan sürüm sayısı.
    keep INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE backup_runs
  -- NULL = dış depoya hiç gönderilmedi; running | ok | failed
  ADD COLUMN offsite_status VARCHAR(20),
  ADD COLUMN offsite_at TIMESTAMPTZ,
  ADD COLUMN offsite_error TEXT;

-- Down Migration
ALTER TABLE backup_runs
  DROP COLUMN offsite_status,
  DROP COLUMN offsite_at,
  DROP COLUMN offsite_error;
DROP TABLE backup_offsite;
