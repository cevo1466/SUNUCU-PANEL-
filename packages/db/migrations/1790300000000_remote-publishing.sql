-- Up Migration
-- Uzak sunucudaki uygulamanın kendi alan adıyla o sunucudan yayınlanması.
-- Yalnız ekler: v2.0.0 bu sütunları yok sayarak çalışmaya devam eder.

ALTER TABLE managed_servers
  -- DNS kayıtlarının gösterdiği adres. Boşsa ve host bir IPv4 ise host kullanılır.
  ADD COLUMN IF NOT EXISTS public_ip VARCHAR(45),
  -- Uzak Nginx'in son bildirdiği durum (yayındaki alan adları, sertifikalar).
  ADD COLUMN IF NOT EXISTS web_status JSONB;

ALTER TABLE dns_records
  -- Kayıt uzak sunucuya çevrildiyse ayrılınca dönülecek değer.
  ADD COLUMN IF NOT EXISTS previous_content TEXT,
  ADD COLUMN IF NOT EXISTS previous_ttl INTEGER;

-- Down Migration
ALTER TABLE dns_records DROP COLUMN IF EXISTS previous_ttl, DROP COLUMN IF EXISTS previous_content;
ALTER TABLE managed_servers DROP COLUMN IF EXISTS web_status, DROP COLUMN IF EXISTS public_ip;
