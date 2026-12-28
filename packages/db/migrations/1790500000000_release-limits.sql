-- Up Migration
-- Çalışan sürümün sınırı: ayardan küçültülen uygulama yeniden yayınlanana kadar
-- eski belleğiyle çalışır; paket toplamı buna göre sayılır. Boş: v2.1.0 öncesi.
ALTER TABLE app_releases
  ADD COLUMN IF NOT EXISTS memory_mb INT,
  ADD COLUMN IF NOT EXISTS cpus NUMERIC(5, 1);

-- Down Migration
ALTER TABLE app_releases DROP COLUMN IF EXISTS cpus, DROP COLUMN IF EXISTS memory_mb;
