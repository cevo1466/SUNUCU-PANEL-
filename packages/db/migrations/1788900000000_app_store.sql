-- Up Migration
-- Uygulama mağazası: hazır imajdan kurulan uygulamalar. Dolu ise repo/branch
-- kullanılmaz; sürüm ve imaj lib/store.ts içindeki listeden gelir.
ALTER TABLE apps ADD COLUMN store_id VARCHAR(40);

-- Down Migration
ALTER TABLE apps DROP COLUMN store_id;
