"use client";

import { useCallback, useState } from "react";
import { formatCount, formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { wp, type WpSite } from "@/lib/wordpress";
import { useShell } from "@/components/layout/AppShell";
import { taskStarted } from "@/components/layout/Feeds";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";

export function StagingPanel(props: { site: WpSite; locked: boolean; onStarted: () => Promise<void> }) {
  return props.site.staging_of === null ? <Clone {...props} /> : <Push {...props} />;
}

function Clone({ site, locked, onStarted }: { site: WpSite; locked: boolean; onStarted: () => Promise<void> }) {
  const { domains } = useShell();
  const { busy, error, run } = useAction();
  const [target, setTarget] = useState(0);
  const [staging, setStaging] = useState(true);
  const options = (domains ?? []).filter((item) => item.id !== site.domain_id && item.runtime_type !== "app" && item.runtime_type !== "proxy");
  return (
    <div className="sp-stack">
      <p className="sp-hint">Kopya, boş bir alan adına kurulur. Örneğin deneme.{site.domain_name} alt alan adını açıp seçin.</p>
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      <div className="sp-form-grid">
        <Field label="Kopyanın adresi">
          <select className="sp-select" value={target} onChange={(event) => setTarget(Number(event.target.value))}>
            <option value={0}>Seçin</option>
            {options.map((item) => <option key={item.id} value={item.id} translate="no">{item.domain_name}</option>)}
          </select>
        </Field>
        <Field label="Amaç" hint={staging ? "E-posta ve dış bağlantı kapanır, arama motorlarına kapatılır. Sonra canlıya aktarabilirsiniz." : "Bağımsız ikinci bir site olur; posta ve dış bağlantı açık kalır."}>
          <select className="sp-select" value={staging ? "1" : "0"} onChange={(event) => setStaging(event.target.value === "1")}>
            <option value="1">Deneme kopyası (staging)</option>
            <option value="0">Yeni bağımsız site</option>
          </select>
        </Field>
      </div>
      <div><Button variant="primary" loading={busy !== null} disabled={!target || locked} onClick={async () => { if (!(await run(() => wp.clone(site.id, target, staging), "Kopyalama başladı"))) return; taskStarted(); await onStarted(); }}>Kopyayı oluştur</Button></div>
    </div>
  );
}

const FILES = { themes: "Temalar", plugins: "Eklentiler", uploads: "Yüklenen dosyalar", core: "WordPress çekirdeği" } as const;
function Push({ site, locked, onStarted }: { site: WpSite; locked: boolean; onStarted: () => Promise<void> }) {
  const data = useResource(useCallback(() => wp.pushPlan(site.id), [site.id]));
  const { busy, error, run } = useAction();
  const [files, setFiles] = useState<Set<string>>(new Set(["themes", "plugins"]));
  const [tables, setTables] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const flip = (set: Set<string>, value: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };
  return (
    <Loaded resource={data} rows={6} bare>
      {(plan) => {
        const overwrite = plan.tables.filter((table) => table.state === "changed" && tables.has(table.name)).map((table) => table.name);
        return (
          <div className="sp-stack">
            <p>Canlı site: <strong translate="no">{plan.live.domain_name}</strong>{plan.cloned_at && <span className="sp-hint"> Kopya {formatDateTime(plan.cloned_at)} tarihinde alındı.</span>}</p>
            {error && <div role="alert"><Note tone="err">{error}</Note></div>}
            <fieldset className="sp-radio-group">
              <legend className="sp-label">Dosyalar</legend>
              {Object.entries(FILES).map(([key, label]) => <label key={key} className="sp-check"><input type="checkbox" checked={files.has(key)} onChange={(event) => setFiles(flip(files, key, event.target.checked))} /><span>{label}</span></label>)}
            </fieldset>
            <div>
              <h3 className="sp-section-title">Veritabanı tabloları</h3>
              <p className="sp-hint">Müşteri, sipariş ve form kayıtları aktarılmaz; canlıdaki hâli korunur.</p>
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead><tr><th style={{ width: 40 }}><span className="sp-visually-hidden">Seç</span></th><th>Tablo</th><th className="sp-num">Kayıt</th><th>Durum</th></tr></thead>
                  <tbody>
                    {plan.tables.map((table) => (
                      <tr key={table.name}>
                        <td><input type="checkbox" aria-label={`${table.name} tablosunu seç`} disabled={table.state === "protected"} checked={tables.has(table.name)} onChange={(event) => setTables(flip(tables, table.name, event.target.checked))} /></td>
                        <td data-label="Tablo" className="sp-mono" translate="no">{table.name}</td>
                        <td data-label="Kayıt" className="sp-num">{formatCount(table.rows)}</td>
                        <td data-label="Durum">{table.state === "ok" ? <Badge tone="ok">Aktarılabilir</Badge> : table.state === "changed" ? <Badge tone="warn">Canlıda değişti</Badge> : <Badge>Korunuyor</Badge>}{table.note && <div className="sp-hint">{table.note}</div>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div><Button variant="primary" disabled={locked || busy !== null || files.size + tables.size === 0} onClick={() => setConfirming(true)}>Canlıya aktar</Button></div>
            <ConfirmDialog
              open={confirming}
              onClose={() => setConfirming(false)}
              title={`${plan.live.domain_name} güncellensin mi?`}
              confirmLabel="Canlıya aktar"
              confirmPhrase={overwrite.length ? plan.live.domain_name : undefined}
              description={
                <div className="sp-stack">
                  <p>Seçilen {files.size} dosya grubu ve {tables.size} tablo canlı sitedekilerin yerine geçer. Önce canlının yedeği alınır; site açılmazsa eski hâline dönülür.</p>
                  {overwrite.length > 0 && <Note tone="err">Canlıda değişmiş {overwrite.length} tablo ezilecek: <span className="sp-mono">{overwrite.join(", ")}</span>. Kopyadan sonra canlıda yapılan değişiklikler kaybolur.</Note>}
                </div>
              }
              onConfirm={async () => {
                if (!(await run(() => wp.push(site.id, { files: [...files], tables: [...tables], overwrite }), "Canlıya aktarma başladı"))) return;
                taskStarted();
                await onStarted();
              }}
            />
          </div>
        );
      }}
    </Loaded>
  );
}
