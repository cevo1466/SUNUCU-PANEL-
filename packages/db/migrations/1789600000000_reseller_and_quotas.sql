-- Up Migration
-- Aşama 8: bayi rolü, müşteri-bayi bağı ve trafik/CPU/RAM/uygulama/müşteri kotaları.
-- Yalnız ekleme yapar; NULL sınır = sınırsız, mevcut hesaplar ve paketler aynen korunur.
ALTER TABLE hosting_plans
    ADD COLUMN IF NOT EXISTS traffic_gb INT CHECK (traffic_gb > 0),
    ADD COLUMN IF NOT EXISTS max_apps INT CHECK (max_apps >= 0),
    ADD COLUMN IF NOT EXISTS max_memory_mb INT CHECK (max_memory_mb >= 64),
    ADD COLUMN IF NOT EXISTS max_cpus NUMERIC(4, 1) CHECK (max_cpus >= 0.1),
    ADD COLUMN IF NOT EXISTS max_customers INT CHECK (max_customers >= 0);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'reseller', 'customer'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_id INT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS users_reseller_id_idx ON users (reseller_id) WHERE reseller_id IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS users_reseller_id_idx;
ALTER TABLE users DROP COLUMN IF EXISTS reseller_id;
UPDATE users SET role = 'customer' WHERE role = 'reseller';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'customer'));
ALTER TABLE hosting_plans
    DROP COLUMN IF EXISTS max_customers,
    DROP COLUMN IF EXISTS max_cpus,
    DROP COLUMN IF EXISTS max_memory_mb,
    DROP COLUMN IF EXISTS max_apps,
    DROP COLUMN IF EXISTS traffic_gb;
