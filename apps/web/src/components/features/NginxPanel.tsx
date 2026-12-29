"use client";

import { useState } from "react";
import { Cog6ToothIcon } from "@heroicons/react/24/outline";
import { api, type Domain, type NginxConfigResult } from "@/lib/api";
import { useAction } from "@/lib/useResource";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { CopyButton } from "@/components/ui/CopyButton";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

/** Dosyanın üretilmesi ile Nginx'e uygulanması ayrı sonuçlardır; biri olup öteki olmadıysa açıkça yazar. */
function Result({ name, result }: { name: string; result: NginxConfigResult }) {
  return (
    <div className="sp-stack">
      {result.applied ? (
        <Note tone="ok">Yapılandırma sınandı ve Nginx&apos;e uygulandı.{result.https && " HTTPS ayarı korundu."}</Note>
      ) : (
        <Note tone="err">
          Dosya hazırlandı ama Nginx&apos;e uygulanamadı; site önceki yapılandırmayla yayında.
          {result.apply_error && <> Neden: <span className="sp-mono" translate="no">{result.apply_error}</span></>}
        </Note>
      )}
      <details className="sp-details">
        <summary>Üretilen dosyayı göster</summary>
        <div className="sp-row"><CopyButton size="sm" text={result.content} /></div>
        <pre className="sp-code" tabIndex={0} aria-label={`${name} Nginx yapılandırması`} translate="no">{result.content}</pre>
      </details>
    </div>
  );
}

export function NginxPanel({ domain, onGenerated }: { domain: Domain; onGenerated?: () => void }) {
  const toast = useToast();
  const { busy, error, run } = useAction();
  const [pausing, setPausing] = useState(false);
  const [result, setResult] = useState<NginxConfigResult | null>(null);

  const publish = (paused: boolean) =>
    run(async () => {
      await api.setPublishPaused(domain.id, paused);
      onGenerated?.();
      toast.ok(paused ? "Yayın durduruldu" : "Site yeniden yayında", domain.domain_name);
    }, undefined, "publish");

  const rebuild = () =>
    run(async () => {
      setResult(await api.generateNginxConfig(domain.id));
      onGenerated?.();
    }, undefined, "build");

  const live = domain.nginx_deployed && !domain.publish_paused;
  return (
    <>
      <Panel>
        <PanelHead
          title={<><Cog6ToothIcon aria-hidden="true" />Yayın</>}
          actions={<Badge tone={domain.publish_paused ? "warn" : live ? "ok" : "neutral"}>{domain.publish_paused ? "Durduruldu" : live ? "Yayında" : "Yayında değil"}</Badge>}
        />
        <PanelBody>
          <div className="sp-stack">
            {error && <div role="alert"><Note tone="err">{error}</Note></div>}
            <dl className="sp-kv">
              <dt>Site klasörü</dt>
              <dd className="sp-mono" translate="no">{domain.directory_path}</dd>
              <dt>Klasör durumu</dt>
              <dd>{domain.directory_exists ? "Sunucuda var" : "Bulunamadı"}</dd>
            </dl>
            <p className="sp-hint">
              {domain.publish_paused
                ? "Ziyaretçiler bakım sayfası görüyor. Dosyalar, veritabanları, posta ve DNS çalışmaya devam eder."
                : "Barındırma ayarları kaydedildiğinde Nginx dosyası kendiliğinden yenilenir. Elle yenilemek yalnız dosya bozulduysa gerekir; geçersiz dosya uygulanmaz."}
            </p>
            <div className="sp-row">
              {domain.publish_paused ? (
                <Button variant="primary" loading={busy === "publish"} disabled={busy !== null} onClick={() => void publish(false)}>Yayını devam ettir</Button>
              ) : (
                <>
                  <Button variant={live ? "secondary" : "primary"} loading={busy === "build"} disabled={busy !== null} onClick={() => void rebuild()}>{live ? "Nginx dosyasını yenile" : "Siteyi yayına al"}</Button>
                  {domain.nginx_deployed && <Button disabled={busy !== null} onClick={() => setPausing(true)}>Yayını durdur</Button>}
                </>
              )}
            </div>
            {result && <Result name={domain.domain_name} result={result} />}
          </div>
        </PanelBody>
      </Panel>
      <ConfirmDialog
        open={pausing}
        onClose={() => setPausing(false)}
        onConfirm={async () => { await publish(true); }}
        title={`${domain.domain_name} yayından kaldırılsın mı?`}
        description="Ziyaretçiler siteyi açamaz, bakım sayfası görür. Dosyalar, veritabanları, posta ve DNS kayıtları silinmez; yayını istediğiniz an geri açarsınız."
        confirmLabel="Yayını durdur"
      />
    </>
  );
}
