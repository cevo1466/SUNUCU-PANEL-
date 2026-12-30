-- Up Migration
-- White-label marka genişletmesi: koyu tema logosu, favicon ve giriş ekranı logosu.
-- Mevcut özel ad ve logolar (ör. Eko Panel) aynen korunur.
ALTER TABLE panel_branding
  ADD COLUMN IF NOT EXISTS logo_dark BYTEA,
  ADD COLUMN IF NOT EXISTS logo_dark_type VARCHAR(32),
  ADD COLUMN IF NOT EXISTS favicon BYTEA,
  ADD COLUMN IF NOT EXISTS favicon_type VARCHAR(32),
  ADD COLUMN IF NOT EXISTS login_logo BYTEA,
  ADD COLUMN IF NOT EXISTS login_logo_type VARCHAR(32);

-- Down Migration
ALTER TABLE panel_branding
  DROP COLUMN IF EXISTS login_logo_type,
  DROP COLUMN IF EXISTS login_logo,
  DROP COLUMN IF EXISTS favicon_type,
  DROP COLUMN IF EXISTS favicon,
  DROP COLUMN IF EXISTS logo_dark_type,
  DROP COLUMN IF EXISTS logo_dark;
