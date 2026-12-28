"use client";

import { useEffect, useState } from "react";
import { api, type PublishPreview, type RuntimeSelection } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Field, Note } from "@/components/ui/Bits";

export function describeRuntime(runtime: RuntimeSelection): string {
  if (runtime.runtime_type === "php") return `PHP ${runtime.php_version ?? ""}`.trim();
  if (runtime.runtime_type === "proxy") return `${runtime.proxy_port} portundaki servise yönlendirme`;
  return "Statik site";
}

export function usePublishPreview(domainId: number | null): PublishPreview | null {
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  useEffect(() => {
    if (!domainId) return;
    let active = true;
    api.publishPreview(domainId).then(
      (result) => active && setPreview(result.preview),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [domainId]);
  // Başka bir alan adı seçilince eskisinin bilgisi gösterilmez.
  return preview?.domain_id === domainId ? preview : null;
}

/** Yayındaki bir siteye uygulama bağlanmadan önce gösterilen uyarı. */
export function AttachWarning({ domainId, appIsLive }: { domainId: number | null; appIsLive: boolean }) {
  const preview = usePublishPreview(domainId);
  if (!preview || preview.runtime_type === "app" || !preview.previous) return null;
  if (preview.paused) {
    return <Note tone="warn">{preview.domain_name} yayını durdurulmuş. Uygulama bağlanmadan önce yayını devam ettirin.</Note>;
  }
  if (!preview.published) return null;
  return (
    <Note tone="warn">
      <strong>{preview.domain_name} şu an yayında: {describeRuntime(preview.previous)}.</strong>{" "}
      {appIsLive ? "Kaydettiğinizde" : "Uygulama sağlıklı açılınca"} ziyaretçiler sitenin yerine uygulamayı görür. Site dosyaları, SSL
      ve e-posta değişmez. Uygulamayı ayırdığınızda veya sildiğinizde site bugünkü ayarıyla yeniden açılır.
      {preview.custom_vhost && " Bu sitenin Nginx ayarı elle düzenlenmiş; uygulama bağlıyken bu düzenleme etkin olmaz, ayırınca geri konur."}
    </Note>
  );
}

const same = (a: RuntimeSelection | null, b: RuntimeSelection) => a?.runtime_type === b.runtime_type;

/** Ayrılınca ne olacağını gösterir; önceki ayar bilinmiyorsa yöneticiden seçmesini ister. */
export function DetachPreview({
  domainId,
  value,
  onChange,
}: {
  domainId: number | null;
  value: RuntimeSelection | null;
  onChange: (value: RuntimeSelection | null) => void;
}) {
  const preview = usePublishPreview(domainId);
  const [versions, setVersions] = useState<string[]>([]);
  const unknown = preview?.previous_unknown ?? false;
  useEffect(() => {
    if (!unknown || !domainId) return;
    api.getRuntime(domainId).then((result) => setVersions(result.installedPhpVersions), () => undefined);
  }, [unknown, domainId]);
  if (!preview || preview.runtime_type !== "app") return null;
  if (preview.previous) {
    return (
      <Note>
        {preview.domain_name} ayrılınca uygulamadan önceki ayarına döner: <strong>{describeRuntime(preview.previous)}</strong>
        {preview.custom_vhost ? ", elle düzenlenmiş Nginx ayarıyla birlikte" : ""}. Klasör: <span className="sp-mono">{preview.document_root}</span>
      </Note>
    );
  }
  const choices: RuntimeSelection[] = [
    { runtime_type: "static", php_version: null, proxy_port: null },
    ...(versions.length ? [{ runtime_type: "php" as const, php_version: versions.at(-1)!, proxy_port: null }] : []),
    { runtime_type: "proxy", php_version: null, proxy_port: preview.suggestion?.proxy_port ?? null },
  ];
  return (
    <div className="sp-stack">
      <Note tone="warn">
        {preview.domain_name} bu sürümden önce bağlanmış; uygulamadan önce nasıl yayınlandığı kayıtlı değil. Ayrılınca nasıl açılacağını
        seçin. Klasör: <span className="sp-mono">{preview.document_root}</span>
        {preview.suggestion && (
          <>
            {" "}
            Nginx&apos;in {formatDateTime(preview.suggestion.saved_at)} tarihli kopyasında: <strong>{describeRuntime(preview.suggestion)}</strong>.
          </>
        )}
      </Note>
      <Field label="Site nasıl açılsın?">
        <select
          className="sp-input"
          value={value?.runtime_type ?? ""}
          onChange={(event) => onChange(choices.find((choice) => choice.runtime_type === event.target.value) ?? null)}
        >
          <option value="">Seçin</option>
          {choices.map((choice) => (
            <option key={choice.runtime_type} value={choice.runtime_type}>
              {choice.runtime_type === "proxy" ? "Başka bir servise yönlendir" : describeRuntime(choice)}
              {same(preview.suggestion, choice) ? " (eski kopyada böyle)" : ""}
            </option>
          ))}
        </select>
      </Field>
      {value?.runtime_type === "proxy" && (
        <Field label="Servisin portu">
          <input
            className="sp-input"
            type="number"
            min={1}
            max={65535}
            value={value.proxy_port ?? ""}
            onChange={(event) => onChange({ ...value, proxy_port: event.target.value ? Number(event.target.value) : null })}
          />
        </Field>
      )}
    </div>
  );
}
