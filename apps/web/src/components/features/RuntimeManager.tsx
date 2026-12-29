"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type DomainRuntime, type RuntimeSelection } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { changeText, phpActual, readWeb, saveWeb, type PhpSettings, type SiteChangeResult, type WebState } from "@/lib/web";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { useToast } from "@/components/ui/Toast";

/** Sitenin nasıl çalıştığı: statik, PHP veya ters vekil. PHP seçiliyse ayarları da burada. */
export function RuntimeManager({ domainId, onChange }: { domainId: number; onChange?: () => void }) {
  const read = useCallback(async () => {
    const [{ runtime, installedPhpVersions }, web] = await Promise.all([api.getRuntime(domainId), readWeb(domainId)]);
    return { runtime, installed: installedPhpVersions, web };
  }, [domainId]);
  const data = useResource(read);
  const reload = () => {
    onChange?.();
    return data.reload();
  };
  return (
    <Loaded resource={data} rows={6}>
      {({ runtime, installed, web }) => (
        <div className="sp-stack">
          <RuntimeForm key={JSON.stringify(runtime)} domainId={domainId} runtime={runtime} installed={installed} web={web} onSaved={reload} />
          {runtime.runtime_type === "php" && <PhpForm key={JSON.stringify(web.settings.php)} domainId={domainId} web={web} onSaved={reload} />}
        </div>
      )}
    </Loaded>
  );
}

function RuntimeForm({ domainId, runtime, installed, web, onSaved }: { domainId: number; runtime: DomainRuntime; installed: string[]; web: WebState; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const toast = useToast();
  const [type, setType] = useState(runtime.runtime_type);
  const [version, setVersion] = useState(runtime.php_version ?? web.php.plan_default);
  const [port, setPort] = useState(runtime.proxy_port ? String(runtime.proxy_port) : "");
  const support = web.php.versions.find((item) => item.name === version);
  const dirty = type !== runtime.runtime_type || (type === "php" && version !== runtime.php_version) || (type === "proxy" && port !== String(runtime.proxy_port ?? ""));
  const badPort = type === "proxy" && port !== "" && !(Number(port) >= 1 && Number(port) <= 65535);

  async function save() {
    const input: RuntimeSelection = { runtime_type: type as RuntimeSelection["runtime_type"], php_version: type === "php" ? version : null, proxy_port: type === "proxy" ? Number(port) : null };
    const result = (await run(() => api.setRuntime(domainId, input))) as (SiteChangeResult & { ok: boolean }) | undefined;
    if (!result) return;
    toast.ok("Çalışma ortamı kaydedildi", changeText(result));
    await onSaved();
  }

  return (
    <Panel>
      <PanelHead title="Çalışma ortamı" actions={web.php.actual && web.php.actual !== web.php.recorded ? <Badge tone="warn">Çalışan sürüm: PHP {web.php.actual}</Badge> : undefined} />
      <PanelBody>
        <div className="sp-stack">
          {runtime.runtime_type === "app" && <Note tone="warn">Bu alan adını {runtime.app_name} uygulaması sunuyor. Başka bir seçenek kaydederseniz alan adı uygulamadan ayrılır.</Note>}
          <div className="sp-form-grid">
            <Field label="Site türü">
              <select className="sp-select" value={type} onChange={(event) => setType(event.target.value as typeof type)}>
                <option value="static">Statik site (HTML)</option>
                <option value="php">PHP</option>
                <option value="proxy">Ters vekil (Node.js, ASP.NET, özel uygulama)</option>
                {runtime.runtime_type === "app" && <option value="app">Uygulama: {runtime.app_name}</option>}
              </select>
            </Field>
            {type === "php" && (
              <Field label="PHP sürümü" hint={support?.eol ? "Bu sürüm artık güvenlik güncellemesi almıyor." : support?.security ? `Güvenlik desteği ${formatDate(support.security)} tarihinde biter.` : undefined}>
                <select className="sp-select" value={version} onChange={(event) => setVersion(event.target.value)}>
                  {[...new Set([...installed, version])].sort().map((name) => <option key={name} value={name}>PHP {name}{name === web.php.plan_default ? " (varsayılan)" : ""}{installed.includes(name) ? "" : " (kurulu değil)"}</option>)}
                </select>
              </Field>
            )}
            {type === "proxy" && (
              <Field label="Uygulama portu" hint="Uygulama 127.0.0.1 üzerinde bu portu dinlemeli." error={badPort ? "Port 1 ile 65535 arasında olmalı." : undefined}>
                <input className="sp-input" type="number" inputMode="numeric" min={1} max={65535} placeholder="5000" value={port} onChange={(event) => setPort(event.target.value)} />
              </Field>
            )}
          </div>
          <SaveBar dirty={dirty && type !== "app" && !badPort && (type !== "proxy" || port !== "")} busy={busy !== null} error={error} onSave={() => void save()} note="Site değişiklikten önce ve sonra ölçülür; bozulursa eski ayara dönülür." />
        </div>
      </PanelBody>
    </Panel>
  );
}

const NUMBERS: Array<{ key: "memory_mb" | "upload_mb" | "post_mb" | "max_execution_time" | "max_input_time" | "max_input_vars" | "workers"; label: string; unit: string; fallback: number; name: string; hint?: string }> = [
  { key: "memory_mb", label: "Bellek sınırı", unit: "MB", fallback: 128, name: "memory_limit" },
  { key: "upload_mb", label: "Dosya yükleme sınırı", unit: "MB", fallback: 64, name: "upload_max_filesize" },
  { key: "post_mb", label: "Form boyutu sınırı", unit: "MB", fallback: 64, name: "post_max_size", hint: "Yükleme sınırından küçük olamaz." },
  { key: "max_execution_time", label: "Çalışma süresi", unit: "sn", fallback: 30, name: "max_execution_time" },
  { key: "max_input_time", label: "Veri alma süresi", unit: "sn", fallback: 60, name: "max_input_time" },
  { key: "max_input_vars", label: "Form alanı sayısı", unit: "adet", fallback: 1000, name: "max_input_vars" },
  { key: "workers", label: "Eşzamanlı işlem", unit: "adet", fallback: 4, name: "pm.max_children" },
];
const FLAGS: Array<{ key: "display_errors" | "opcache" | "allow_url_fopen"; label: string; fallback: boolean; hint: string }> = [
  { key: "display_errors", label: "Hataları ekranda göster", fallback: false, hint: "Yalnız geliştirme sırasında açın; hata metni ziyaretçiye görünür." },
  { key: "opcache", label: "OPcache", fallback: true, hint: "Derlenen kodu bellekte tutar, siteyi hızlandırır." },
  { key: "allow_url_fopen", label: "Uzak adresten dosya açma", fallback: true, hint: "allow_url_fopen" },
];

function PhpForm({ domainId, web, onSaved }: { domainId: number; web: WebState; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const toast = useToast();
  const saved = web.settings.php;
  const [php, setPhp] = useState<PhpSettings>(saved);
  const [actual, setActual] = useState<Record<string, unknown> | null>(null);
  useEffect(() => setPhp(saved), [saved]);
  const dirty = JSON.stringify(php) !== JSON.stringify(saved);
  const set = (key: keyof PhpSettings, value: PhpSettings[keyof PhpSettings] | undefined) =>
    setPhp((current) => {
      const next = { ...current, [key]: value };
      if (value === undefined) delete next[key];
      return next;
    });
  const limit = (key: string) => (key === "memory_mb" ? web.php.limits.memory_mb : key === "workers" ? web.php.limits.workers : null);

  async function save() {
    const result = await run(() => saveWeb(domainId, { php }), undefined, "save");
    if (!result) return;
    toast.ok("PHP ayarları kaydedildi", changeText(result));
    setActual(null);
    await onSaved();
  }

  return (
    <Panel>
      <PanelHead title="PHP ayarları" note="Boş alan varsayılan değeri kullanır" actions={<Button size="sm" loading={busy === "actual"} onClick={async () => { const value = await run(() => phpActual(domainId), undefined, "actual"); if (value) setActual(value); }}>Çalışan değerleri oku</Button>} />
      <PanelBody>
        <div className="sp-stack">
          <div className="sp-form-grid">
            {NUMBERS.map((item) => (
              <Field key={item.key} label={item.label} hint={[item.name, item.hint, limit(item.key) ? `paket sınırı ${limit(item.key)}` : null].filter(Boolean).join(", ")}>
                <span className="sp-input-affix">
                  <input className="sp-input" type="number" inputMode="numeric" min={1} max={limit(item.key) ?? undefined} placeholder={`${item.fallback} (varsayılan)`} value={php[item.key] ?? ""} onChange={(event) => set(item.key, event.target.value === "" ? undefined : Number(event.target.value))} />
                  <span className="sp-input-suffix">{item.unit}</span>
                </span>
              </Field>
            ))}
            <Field label="Saat dilimi" hint="date.timezone">
              <input className="sp-input" placeholder="Europe/Istanbul" value={php.timezone ?? ""} onChange={(event) => set("timezone", event.target.value.trim() || undefined)} autoComplete="off" spellCheck={false} />
            </Field>
            {FLAGS.map((item) => (
              <Field key={item.key} label={item.label} hint={item.hint}>
                <select className="sp-select" value={php[item.key] === undefined ? "" : String(php[item.key])} onChange={(event) => set(item.key, event.target.value === "" ? undefined : event.target.value === "true")}>
                  <option value="">Varsayılan ({item.fallback ? "açık" : "kapalı"})</option>
                  <option value="true">Açık</option>
                  <option value="false">Kapalı</option>
                </select>
              </Field>
            ))}
          </div>
          {actual && (
            <div role="status">
              <h3 className="sp-section-title">Sitede şu an geçerli değerler</h3>
              <dl className="sp-facts">{Object.entries(actual).map(([key, value]) => <div key={key}><dt className="sp-mono" translate="no">{key}</dt><dd className="sp-mono" translate="no">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd></div>)}</dl>
            </div>
          )}
          <SaveBar dirty={dirty} busy={busy === "save"} error={error} onSave={() => void save()} onReset={() => setPhp(saved)} />
        </div>
      </PanelBody>
    </Panel>
  );
}
