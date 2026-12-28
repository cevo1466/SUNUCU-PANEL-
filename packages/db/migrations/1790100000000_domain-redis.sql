-- Up Migration
-- Siteye özel Redis (bkz. apps/api/src/lib/redis.ts). Yalnız ekleme yapar.
-- password_encrypted NULL: yedekten yalnız parola özeti döndü, panel parolayı bilmiyor.
CREATE TABLE IF NOT EXISTS domain_redis (
    domain_id INT PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
    memory_mb INT NOT NULL CHECK (memory_mb BETWEEN 16 AND 16384),
    password_encrypted TEXT,
    password_sha256 TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Hesabın bütün Redis'lerinin toplam belleği (MB). NULL = sınırsız, 0 = kapalı.
ALTER TABLE hosting_plans ADD COLUMN IF NOT EXISTS redis_mb INT CHECK (redis_mb >= 0);

-- Down Migration
ALTER TABLE hosting_plans DROP COLUMN IF EXISTS redis_mb;
DROP TABLE IF EXISTS domain_redis;
