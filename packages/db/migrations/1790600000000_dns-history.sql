-- Up Migration
-- DNS kayıtlarının geçmişi. Tetikleyici yazar: kayda dokunan yol (form, Cloudflare'den
-- çekme, yedekten yükleme) hangisi olursa olsun değişiklik burada görünür.
CREATE TABLE IF NOT EXISTS dns_record_history (
  id BIGSERIAL PRIMARY KEY,
  domain_id INT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  -- Birlikte yapılan değişiklikler aynı işlem numarasını taşır ve birlikte geri alınır.
  txid BIGINT NOT NULL DEFAULT txid_current(),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  before JSONB,
  after JSONB
);
CREATE INDEX IF NOT EXISTS dns_record_history_domain_idx ON dns_record_history (domain_id, id DESC);

CREATE OR REPLACE FUNCTION log_dns_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_row JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  fields TEXT[] := ARRAY['record_type', 'name', 'content', 'ttl', 'priority', 'weight', 'port', 'proxied'];
  changed BOOLEAN := TG_OP <> 'UPDATE';
  field TEXT;
BEGIN
  FOREACH field IN ARRAY fields LOOP
    changed := changed OR (old_row -> field) IS DISTINCT FROM (new_row -> field);
  END LOOP;
  -- Domain silinirken kayıtlar da silinir; o geçmişin bağlanacağı bir domain kalmaz.
  IF changed THEN
    INSERT INTO dns_record_history (domain_id, before, after)
    SELECT id, old_row, new_row FROM domains WHERE id = COALESCE(NEW.domain_id, OLD.domain_id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS dns_records_history ON dns_records;
CREATE TRIGGER dns_records_history AFTER INSERT OR UPDATE OR DELETE ON dns_records
  FOR EACH ROW EXECUTE FUNCTION log_dns_record();

-- Yöneticinin kendi şablonları; hazır olanlar kodda durur.
CREATE TABLE IF NOT EXISTS dns_templates (
  id SERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  records JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS dns_templates;
DROP TRIGGER IF EXISTS dns_records_history ON dns_records;
DROP FUNCTION IF EXISTS log_dns_record();
DROP TABLE IF EXISTS dns_record_history;
