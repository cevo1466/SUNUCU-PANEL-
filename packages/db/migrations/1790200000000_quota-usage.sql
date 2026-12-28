-- Up Migration
-- Yalnız ekleme yapar; var olan paketlerin davranışı değişmez.
ALTER TABLE hosting_plans
    ADD COLUMN IF NOT EXISTS max_inodes INT CHECK (max_inodes >= 1000),
    ADD COLUMN IF NOT EXISTS traffic_policy VARCHAR(10) NOT NULL DEFAULT 'warn' CHECK (traffic_policy IN ('warn', 'pause'));

-- Hesap ve gün başına bir satır; günün son ölçümü kalır. NULL = ölçülemedi.
CREATE TABLE IF NOT EXISTS account_usage (
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day DATE NOT NULL DEFAULT CURRENT_DATE,
    web BIGINT, mail BIGINT, ftp BIGINT, mysql BIGINT, postgres BIGINT,
    apps BIGINT, volumes BIGINT, logs BIGINT, backups BIGINT,
    inodes BIGINT,
    measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, day)
);

-- Alan adı silinse veya el değiştirse de o ayın trafiği hesabında kalır.
CREATE TABLE IF NOT EXISTS domain_traffic (
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    domain_name VARCHAR(255) NOT NULL,
    month CHAR(7) NOT NULL,
    bytes BIGINT NOT NULL DEFAULT 0,
    requests BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, month, domain_name)
);
CREATE TABLE IF NOT EXISTS domain_traffic_cursor (
    domain_name VARCHAR(255) PRIMARY KEY,
    inode BIGINT,
    position BIGINT NOT NULL DEFAULT 0
);

-- Bildirilen son seviye: aynı uyarı her turda yinelenmez.
ALTER TABLE users ADD COLUMN IF NOT EXISTS quota_levels JSONB NOT NULL DEFAULT '{}';
-- Yayını trafik sınırı mı durdurdu? Yalnız onun durdurduğu kendiliğinden açılır.
ALTER TABLE domains ADD COLUMN IF NOT EXISTS traffic_paused BOOLEAN NOT NULL DEFAULT FALSE;

-- Down Migration
ALTER TABLE domains DROP COLUMN IF EXISTS traffic_paused;
ALTER TABLE users DROP COLUMN IF EXISTS quota_levels;
DROP TABLE IF EXISTS domain_traffic_cursor;
DROP TABLE IF EXISTS domain_traffic;
DROP TABLE IF EXISTS account_usage;
ALTER TABLE hosting_plans DROP COLUMN IF EXISTS traffic_policy, DROP COLUMN IF EXISTS max_inodes;
