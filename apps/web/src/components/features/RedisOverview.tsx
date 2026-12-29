"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BoltIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type RedisOverview as Overview } from "@/lib/api";
import { formatCount, formatBytes } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, LoadingRow, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

/** Sunucudaki bütün Redis'ler ve parolasız ortak Redis'ten geçiş — yalnız yönetici. */
export function RedisOverview() {
  const toast = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.redisOverview());
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function setShared(enabled: boolean) {
    try {
      await api.setSharedRedis(enabled);
      toast.ok(enabled ? "Ortak Redis açıldı" : "Ortak Redis kapatıldı");
    } catch (err) {
      toast.error("İşlem tamamlanmadı", err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
    await load();
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <BoltIcon aria-hidden="true" />
            Redis
          </>
        }
        note={data ? `${data.sites.length} siteye özel` : undefined}
      />
      <PanelBody>
        {error ? (
          <Note tone="warn">Redis bilgisi okunamadı: {error}</Note>
        ) : !data ? (
          <LoadingRow label="Redis'ler okunuyor" />
        ) : (
          <div className="sp-stack">
            {data.shared.enabled ? (
              <Note tone="warn">
                <strong>Ortak Redis açık.</strong> Eski sürümden kalan bu Redis parolasızdır: her site diğerinin önbelleğini okuyup
                silebilir. İçinde {formatCount(data.shared.keys)} anahtar var.{" "}
                {data.legacy.length === 0
                  ? "Site dosyalarında bağlantı bulunamadı."
                  : "Şu sitelerin dosyalarında adresi geçiyor; önce onları kendi Redis'lerine taşıyın:"}
                {data.legacy.length > 0 && (
                  <ul>
                    {data.legacy.map((site) => (
                      <li key={site.id}>
                        <Link href={`/domains/${site.id}?tab=redis`}>{site.domain_name}</Link>:{" "}
                        <span className="sp-mono">{site.error ?? site.files.join(", ")}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <Button size="sm" onClick={() => setClosing(true)}>
                  Ortak Redis&apos;i kapat
                </Button>
              </Note>
            ) : (
              <p className="sp-hint">
                Parolasız ortak Redis kapalı.{" "}
                <Button size="sm" variant="ghost" onClick={() => void setShared(true)}>
                  Yeniden aç
                </Button>
              </p>
            )}
            {data.sites.length > 0 && (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Durum</th>
                      <th>Site</th>
                      <th className="sp-num">Bellek</th>
                      <th className="sp-num">Anahtar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sites.map((site) => (
                      <tr key={site.id}>
                        <td data-label="Durum">
                          <Badge tone={site.running ? "ok" : "err"}>{site.running ? "Çalışıyor" : "Çalışmıyor"}</Badge>
                        </td>
                        <td data-label="Site">
                          <Link href={`/domains/${site.id}?tab=redis`}>{site.domain_name}</Link>
                        </td>
                        <td data-label="Bellek" className="sp-num">
                          {formatBytes(site.used_bytes)} / {site.memory_mb} MB
                        </td>
                        <td data-label="Anahtar" className="sp-num">{formatCount(site.keys)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </PanelBody>
      <ConfirmDialog
        open={closing}
        onClose={() => setClosing(false)}
        title="Ortak Redis'i kapat"
        description={
          data?.legacy.length
            ? `${data.legacy.length} sitenin dosyasında ortak Redis'in adresi geçiyor. Kapatınca bu siteler önbelleksiz kalır veya hata verebilir. Ortak önbelleğin içeriği silinir.`
            : "Ortak önbelleğin içeriği silinir. Site dosyalarında bağlantı bulunmadı, ama yalnız ayar dosyaları tarandı."
        }
        confirmLabel="Kapat"
        onConfirm={() => setShared(false)}
      />
    </Panel>
  );
}
