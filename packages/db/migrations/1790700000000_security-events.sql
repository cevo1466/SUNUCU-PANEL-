-- Up Migration
-- Güvenlik olayları: aynı kaynağın yinelenen olayları tek satırda toplanır. Yalnız ekleme yapar.
CREATE TABLE IF NOT EXISTS security_events (
  id BIGSERIAL PRIMARY KEY,
  -- Gruplama anahtarı: "waf:ornek.com:203.0.113.5". Aynı anahtarla tek açık olay bulunur.
  key TEXT NOT NULL,
  kind VARCHAR(32) NOT NULL,
  -- 0 bilgilendirme, 1 düşük, 2 orta, 3 yüksek, 4 kritik
  level SMALLINT NOT NULL CHECK (level BETWEEN 0 AND 4),
  -- Durum olayı neden ortadan kalkınca kendiliğinden kapanır.
  ongoing BOOLEAN NOT NULL,
  domain TEXT,
  subject TEXT,
  detail TEXT NOT NULL,
  count INT NOT NULL DEFAULT 1,
  first_at TIMESTAMPTZ NOT NULL,
  last_at TIMESTAMPTZ NOT NULL,
  seen_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  notified_level SMALLINT,
  -- [{"at", "actor", "text"}]
  history JSONB NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX IF NOT EXISTS security_events_open_idx ON security_events (key) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS security_events_last_idx ON security_events (last_at DESC);

-- Kaynak başına en son nereye kadar okunduğu ve son denetimin sonucu.
CREATE TABLE IF NOT EXISTS security_sources (
  source VARCHAR(32) PRIMARY KEY,
  cursor TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_at TIMESTAMPTZ,
  error TEXT
);

CREATE TABLE IF NOT EXISTS security_settings (
  only_row BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (only_row),
  -- Telegram bildirimi gönderilecek en düşük seviye; NULL gönderme.
  notify_level SMALLINT DEFAULT 3 CHECK (notify_level BETWEEN 0 AND 4)
);
INSERT INTO security_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Down Migration
DROP TABLE security_settings;
DROP TABLE security_sources;
DROP TABLE security_events;
