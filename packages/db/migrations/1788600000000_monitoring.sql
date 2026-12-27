-- Up Migration
-- Kaynak kullanımının dakikalık özeti, panelden ayarlanan alarm eşikleri ve
-- alarm geçmişi. Yalnız ekleme yapar.

-- NULL = o dakikada ölçülemedi (sıfır değil).
CREATE TABLE metrics_minutes (
    t TIMESTAMPTZ PRIMARY KEY,
    cpu REAL,
    mem REAL,
    swap REAL,
    load1 REAL,
    disk_read REAL,
    disk_write REAL,
    net_rx REAL,
    net_tx REAL,
    panel_cpu REAL,
    panel_mem REAL
);

-- Satır yoksa kurulumun .env değerleri geçerlidir.
CREATE TABLE alert_thresholds (
    metric VARCHAR(20) PRIMARY KEY CHECK (metric IN ('cpu', 'memory', 'disk')),
    percent INT NOT NULL CHECK (percent BETWEEN 50 AND 99),
    minutes INT NOT NULL CHECK (minutes BETWEEN 1 AND 60)
);

CREATE TABLE alert_events (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kind VARCHAR(12) NOT NULL CHECK (kind IN ('down', 'up')),
    name TEXT NOT NULL,
    detail TEXT NOT NULL
);
CREATE INDEX alert_events_created_at_idx ON alert_events (created_at);

-- Down Migration
DROP TABLE alert_events;
DROP TABLE alert_thresholds;
DROP TABLE metrics_minutes;
