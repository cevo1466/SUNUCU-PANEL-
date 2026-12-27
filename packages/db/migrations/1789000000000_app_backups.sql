-- Up Migration
-- Uygulama yedekleri panelin yedek arşivlerine girer.
ALTER TABLE backup_runs DROP CONSTRAINT backup_runs_kind_check;
ALTER TABLE backup_runs ADD CONSTRAINT backup_runs_kind_check CHECK (kind IN ('domain', 'panel-state', 'app'));
-- Yedekten açılan uygulamanın verisi. İlk başarılı yayına kadar durur: arada
-- başarısız olan yayın, sonraki denemenin boş veriyle açılmasına yol açmasın.
ALTER TABLE apps ADD COLUMN restore_backup VARCHAR(15);

-- Down Migration
ALTER TABLE apps DROP COLUMN restore_backup;
DELETE FROM backup_runs WHERE kind = 'app';
ALTER TABLE backup_runs DROP CONSTRAINT backup_runs_kind_check;
ALTER TABLE backup_runs ADD CONSTRAINT backup_runs_kind_check CHECK (kind IN ('domain', 'panel-state'));
