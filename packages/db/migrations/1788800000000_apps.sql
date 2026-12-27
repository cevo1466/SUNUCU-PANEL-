-- Up Migration
-- Uygulamalar modülü: GitHub'dan yayınlanan uygulamalar ve sürüm geçmişi.
-- Yalnız ekleme yapar; var olan sitelerin çalışma tipi değişmez.
CREATE TABLE apps (
    id SERIAL PRIMARY KEY,
    name VARCHAR(31) NOT NULL UNIQUE,
    repo VARCHAR(140) NOT NULL,
    branch VARCHAR(200) NOT NULL,
    root_dir VARCHAR(200) NOT NULL DEFAULT '',
    domain_id INT UNIQUE REFERENCES domains(id) ON DELETE SET NULL,
    build_command VARCHAR(500),
    start_command VARCHAR(500),
    port INT,
    health_path VARCHAR(200) NOT NULL DEFAULT '/',
    data_path VARCHAR(255),
    memory_mb INT NOT NULL,
    cpus NUMERIC(4, 1) NOT NULL,
    -- Şifreli (lib/secret-box.ts): ortam değişkenleri, depo anahtarı, webhook sırrı.
    env_encrypted TEXT NOT NULL,
    token_encrypted TEXT,
    webhook_encrypted TEXT,
    -- Yayınlama sürerken gelen commit; biten yayından sonra bir kez daha yayınlanır.
    redeploy BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE app_releases (
    id SERIAL PRIMARY KEY,
    app_id INT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    trigger VARCHAR(10) NOT NULL CHECK (trigger IN ('manual', 'webhook', 'rollback')),
    -- Geri dönüşte yeniden açılan sürüm.
    target_id INT,
    status VARCHAR(12) NOT NULL DEFAULT 'queued',
    error TEXT,
    commit_sha VARCHAR(40),
    message TEXT,
    kind VARCHAR(20),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX app_releases_app_id_idx ON app_releases (app_id, id DESC);

-- GitHub aynı bildirimi yeniden gönderebilir; her biri bir kez işlenir.
CREATE TABLE app_webhook_deliveries (
    app_id INT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    delivery_id VARCHAR(64) NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (app_id, delivery_id)
);

ALTER TABLE domains DROP CONSTRAINT domains_runtime_type_check;
ALTER TABLE domains ADD CONSTRAINT domains_runtime_type_check
    CHECK (runtime_type IN ('static', 'php', 'proxy', 'app'));

-- Down Migration
UPDATE domains SET runtime_type = 'static' WHERE runtime_type = 'app';
ALTER TABLE domains DROP CONSTRAINT domains_runtime_type_check;
ALTER TABLE domains ADD CONSTRAINT domains_runtime_type_check
    CHECK (runtime_type IN ('static', 'php', 'proxy'));
DROP TABLE app_webhook_deliveries;
DROP TABLE app_releases;
DROP TABLE apps;
