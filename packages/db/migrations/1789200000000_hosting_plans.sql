-- Up Migration
-- Hosting paketleri. NULL sınır = sınırsız; paketi olmayan hesap bugünkü gibi sınırsızdır. Yalnız ekleme yapar.
CREATE TABLE hosting_plans (
    id SERIAL PRIMARY KEY,
    name VARCHAR(60) NOT NULL UNIQUE,
    max_domains INT CHECK (max_domains > 0),
    disk_mb INT CHECK (disk_mb > 0),
    max_databases INT CHECK (max_databases >= 0),
    max_mail_accounts INT CHECK (max_mail_accounts >= 0),
    max_ftp_accounts INT CHECK (max_ftp_accounts >= 0),
    max_cron_jobs INT CHECK (max_cron_jobs >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE users ADD COLUMN plan_id INT REFERENCES hosting_plans(id) ON DELETE RESTRICT;

-- Down Migration
ALTER TABLE users DROP COLUMN plan_id;
DROP TABLE hosting_plans;
