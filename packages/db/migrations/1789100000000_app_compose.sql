-- Up Migration
-- Compose projesinde alan adına bağlanan servis. Boşsa tür depodan algılanır.
ALTER TABLE apps ADD COLUMN compose_service VARCHAR(31);

-- Down Migration
ALTER TABLE apps DROP COLUMN compose_service;
