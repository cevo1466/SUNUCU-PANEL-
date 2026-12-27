-- Up Migration
-- Panelin adı ve logosu. Satır yoksa kurulumdaki ad ve varsayılan simge kullanılır. Yalnız ekleme yapar.
CREATE TABLE panel_branding (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    name VARCHAR(40),
    logo BYTEA,
    logo_type VARCHAR(20),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Down Migration
DROP TABLE panel_branding;
