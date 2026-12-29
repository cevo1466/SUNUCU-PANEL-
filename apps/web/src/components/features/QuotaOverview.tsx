"use client";

import { useEffect, useState } from "react";
import { api, type QuotaOverview as Overview } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Badge, Note } from "@/components/ui/Bits";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const REASON = {
  fs_unsupported: "Bu dosya sistemi hesap başına kotayı desteklemiyor. Destekleyenler: ext4 ve XFS.",
  device_missing: "Diskin aygıtına panel konteynerinden ulaşılamıyor.",
  tools_missing: "Kota araçları bu panel imajında yok. Paneli güncelleyin.",
  not_enabled: "Dosya sistemi destekliyor ama proje kotası açık değil. Açmak diskin yeniden bağlanmasını gerektirir; panel bunu kendiliğinden yapmaz. Adımlar kurulum klasöründeki docs/QUOTA_MANAGEMENT.md belgesinde.",
} as const;

/** Disk sınırını çekirdek mi uyguluyor, yoksa panel yalnız ölçüyor mu? */
export function QuotaOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.quota().then(setData, () => setFailed(true));
  }, []);
  const enforced = data?.status.project === "enforced" && !data.error;
  return (
    <Panel>
      <PanelHead title="Disk kotası" note={data?.status.fs} />
      <PanelBody>
        {failed && <Note tone="warn">Kota durumu okunamadı. Sayfayı yenileyin.</Note>}
        {data && (
          <div className="sp-stack">
            <div>{enforced ? <Badge tone="ok">Sınır uygulanıyor</Badge> : <Badge tone="warn">Yalnız ölçülüyor</Badge>}</div>
            {data.status.reason && (
              <p>
                {REASON[data.status.reason]} Şu an paket sınırı yalnız panelden yüklemede uygulanır; FTP, sitelerin kendi yazdığı dosyalar ve
                gelen posta ölçülür ve uyarılır.
              </p>
            )}
            {enforced && (
              <p className="sp-hint">
                Paket sınırları FTP, PHP ve gelen posta için de geçerli. Veritabanları ölçülür ve aynı sınırdan düşülür.
                {data.at && ` Son uygulama: ${formatDateTime(data.at)}.`}
              </p>
            )}
            {enforced && data.status.user !== "enforced" && (
              <Note>Kullanıcı kotası kapalı: izole bir site kendi dosyalarını sınırın dışına çıkarabilir. İkisini birlikte açın.</Note>
            )}
            {data.error && <Note tone="warn">Sınırlar uygulanamadı: {data.error}</Note>}
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
