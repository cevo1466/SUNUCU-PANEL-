-- Up Migration
-- Müşterinin uygulamaları için ayrı çalışma ortamı. Yalnız ekler; var olan uygulamalar ortak ortamda kalır.
ALTER TABLE apps
  -- Uygulamanın çalıştığı hesap ortamı (users.id). Hesap silinse de ortam sunucuda durduğu için bağ kurulmaz.
  ADD COLUMN IF NOT EXISTS runtime INTEGER CHECK (runtime > 0),
  -- Taşınan uygulamanın kapalı bekleyen eski kopyası: 0 ortak ortam, -N hesabın ortamı.
  ADD COLUMN IF NOT EXISTS moved_from INTEGER CHECK (moved_from <= 0),
  -- Yeni ortamdaki ilk yayın bitene kadar ziyaretçi eski kopyadadır.
  ADD COLUMN IF NOT EXISTS move_pending BOOLEAN NOT NULL DEFAULT FALSE;
-- Hangi servise sorulacağı tek yerden okunur: artı sayı uzak sunucu, eksi sayı hesap ortamı, boş ortak ortam.
ALTER TABLE apps ADD COLUMN IF NOT EXISTS agent_target INTEGER GENERATED ALWAYS AS (COALESCE(server_id, -runtime)) STORED;
-- Son savunma: bir hesabın ortamında başka müşterinin uygulaması çalışamaz.
ALTER TABLE apps ADD CONSTRAINT apps_runtime_owner CHECK (runtime IS NULL OR (server_id IS NULL AND (user_id IS NULL OR user_id = runtime)));

-- Down Migration
ALTER TABLE apps DROP CONSTRAINT apps_runtime_owner;
ALTER TABLE apps DROP COLUMN agent_target;
ALTER TABLE apps DROP COLUMN move_pending, DROP COLUMN moved_from, DROP COLUMN runtime;
