-- Up Migration
-- Uygulama bağlanmadan önceki yayın ayarı. Uygulama ayrılınca geri yüklenir.
-- runtime_type 'app' iken NULL: önceki ayar bilinmiyor (v2.0.0'da bağlanmış);
-- panel bu durumda tahmin yürütmez, yöneticiye sorar (bkz. lib/publishing.ts).
ALTER TABLE domains ADD COLUMN IF NOT EXISTS previous_runtime JSONB;

-- Down Migration
ALTER TABLE domains DROP COLUMN IF EXISTS previous_runtime;
