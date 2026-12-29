"use client";

import { formatCount } from "@/lib/format";
import type { RestoreResult } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/Bits";
import { Modal } from "@/components/ui/Modal";

/**
 * Geri yüklemenin sonucu, parça parça.
 *
 * Kaybolan bir bildirim yerine pencere: bazı parçalar dönmemiş olabilir ve
 * kullanıcının yapması gerekenler (ör. A kaydını değiştirmek) burada yazar.
 */
export function RestoreOutcome({ result, onClose }: { result: RestoreResult | null; onClose: () => void }) {
  const failed = [...(result?.databases_failed ?? []), ...(result?.settings?.failed ?? [])];
  const restored = [
    ...(result ? [`${formatCount(result.file_count)} dosya`] : []),
    ...(result?.databases_restored.length ? [`${result.databases_restored.length} veritabanı`] : []),
    ...(result?.settings?.restored ?? []),
  ];
  return (
    <Modal
      open={Boolean(result)}
      onClose={onClose}
      title={failed.length ? "Geri yükleme eksik tamamlandı" : "Geri yüklendi"}
      footer={
        <Button variant="primary" onClick={onClose}>
          Kapat
        </Button>
      }
    >
      {result && (
        <div className="sp-stack">
          {failed.map((item) => (
            <Note key={item.name} tone="err">
              <strong>{item.name}</strong> geri yüklenemedi: {item.error}
            </Note>
          ))}
          {result.settings?.notes.map((note) => (
            <Note key={note} tone="warn">
              {note}
            </Note>
          ))}
          <dl className="sp-kv">
            <dt>Geri gelenler</dt>
            <dd>{restored.join(", ")}</dd>
            {result.current_file_count !== null && (
              <>
                <dt>Önceki dosyalar</dt>
                <dd className="sp-mono">{result.quarantine_dir}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </Modal>
  );
}
