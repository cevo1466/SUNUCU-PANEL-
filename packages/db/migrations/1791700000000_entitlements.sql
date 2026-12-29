-- Up Migration
-- İsteğe bağlı lisans/abonelik sağlayıcısı (docs/LICENSING.md) ve ilk kurulum adımları.
-- Varsayılan sağlayıcı yoktur: hiçbir hak denetlenmez, dışarıya hiçbir şey gönderilmez.
CREATE TABLE IF NOT EXISTS entitlement_state (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider VARCHAR(20) NOT NULL DEFAULT 'none' CHECK (provider IN ('none', 'local', 'test')),
  -- Yöneticinin girdiği (yerel) veya sağlayıcının son bildirdiği haklar.
  entitlements JSONB NOT NULL DEFAULT '{}',
  settings JSONB NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ,
  ok_at TIMESTAMPTZ,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sağlayıcıyla iki yönlü olay akışı. external_id aynı olayın iki kez işlenmesini önler.
CREATE TABLE IF NOT EXISTS billing_events (
  id BIGSERIAL PRIMARY KEY,
  provider VARCHAR(20) NOT NULL,
  direction VARCHAR(3) NOT NULL CHECK (direction IN ('in', 'out')),
  external_id VARCHAR(120) NOT NULL,
  kind VARCHAR(40) NOT NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  status VARCHAR(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
  attempts INT NOT NULL DEFAULT 0,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  handled_at TIMESTAMPTZ,
  UNIQUE (provider, direction, external_id)
);
CREATE INDEX IF NOT EXISTS billing_events_queue_idx ON billing_events (id) WHERE status <> 'done';

-- Panelin küçük, tekil kayıtları (ilk kurulum listesinde atlanan adımlar gibi).
CREATE TABLE IF NOT EXISTS panel_flags (
  key VARCHAR(60) PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Down Migration
DROP TABLE IF EXISTS panel_flags;
DROP TABLE IF EXISTS billing_events;
DROP TABLE IF EXISTS entitlement_state;
