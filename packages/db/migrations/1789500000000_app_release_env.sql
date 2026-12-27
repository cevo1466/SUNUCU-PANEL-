-- Up Migration
-- Her sürümün yayınlandığı ortamdaki değişkenleri saklar; geri dönüş sonrası
-- alınan yedek bu sayede çalışan sürümün değişkenleriyle geri açılır.
ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS env_encrypted TEXT;

-- Down Migration
ALTER TABLE app_releases DROP COLUMN IF EXISTS env_encrypted;
