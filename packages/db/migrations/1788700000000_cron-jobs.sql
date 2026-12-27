-- Up Migration
-- Sitelerin zamanlanmış görevleri ve son çalışmaları. Yalnız ekleme yapar.
CREATE TABLE cron_jobs (
    id SERIAL PRIMARY KEY,
    domain_id INT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    schedule VARCHAR(100) NOT NULL,
    command VARCHAR(1000) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX cron_jobs_domain_id_idx ON cron_jobs (domain_id);

-- finished_at NULL = sürüyor. Bitmiş ama exit_code NULL = yarıda kaldı.
CREATE TABLE cron_runs (
    id BIGSERIAL PRIMARY KEY,
    job_id INT NOT NULL REFERENCES cron_jobs(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    exit_code INT,
    output TEXT NOT NULL DEFAULT ''
);
CREATE INDEX cron_runs_job_id_idx ON cron_runs (job_id, id DESC);

-- Down Migration
DROP TABLE cron_runs;
DROP TABLE cron_jobs;
