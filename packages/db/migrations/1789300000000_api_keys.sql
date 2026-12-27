-- Up Migration
-- Hesabın API anahtarları. Anahtarın kendisi saklanmaz, yalnız özeti. Yalnız ekleme yapar.
CREATE TABLE api_keys (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    -- Listede hangi anahtar olduğunu tanımaya yarar; gizli değildir.
    prefix VARCHAR(12) NOT NULL,
    read_only BOOLEAN NOT NULL,
    expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX api_keys_user_id_idx ON api_keys (user_id);

-- Down Migration
DROP TABLE api_keys;
