"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeftIcon, DocumentIcon, FolderIcon, LinkIcon } from "@heroicons/react/24/outline";
import { api, type BackupVersion, type Domain, type RestoreResult } from "@/lib/api";
import { backupLabel, backups, ENGINE_TEXT, PART_TEXT, type BackupContents, type ItemPreview, type RestoreItem, type RestorePreview, type SettingsPart } from "@/lib/backups";
import { formatBytes, formatCount } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { useShell } from "@/components/layout/AppShell";
import { RestoreOutcome } from "@/components/features/RestoreOutcome";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

type Conflict = "replace" | "skip" | "both";
const SAMPLE = { new: { label: "Eklenecek", tone: "ok" }, changed: { label: "Değişecek", tone: "warn" }, conflict: { label: "Dokunulmaz", tone: "neutral" }, removed: { label: "Silinecek", tone: "err" } } as const;

/**
 * Bir yedekten geri yükleme: seç, ne değişeceğini gör, onayla. Varsayılan yol yalnız seçilen parçaya
 * dokunur; siteyi bütünüyle o güne döndürmek ayrı bir seçimdir ve yalnız yöneticide görünür.
 */
export function RestoreView({ domain, backup, onBack, onStarted }: { domain: Domain; backup: BackupVersion; onBack: () => void; onStarted: () => Promise<void> }) {
  const admin = useShell().user?.role === "admin";
  const [whole, setWhole] = useState(false);
  return (
    <div className="sp-stack">
      <div className="sp-toolbar">
        <Button size="sm" onClick={onBack}><ArrowLeftIcon aria-hidden="true" />Yedeklere dön</Button>
        <span><strong>{backupLabel(backup)}</strong> yedeğinden geri yükleme</span>
      </div>
      {backup.verify_status !== "ok" && <Note tone="warn">{backup.verify_status === "failed" ? `Bu yedeğin denemesi başarısız oldu: ${backup.verify_error ?? "neden kaydedilmedi"}` : "Bu yedek henüz denenmedi. Önce listeden “Doğrula” ile açılabildiğini sınayabilirsiniz."}</Note>}
      {admin && (
        <fieldset className="sp-row">
          <legend className="sp-visually-hidden">Geri yükleme türü</legend>
          <label className="sp-check"><input type="radio" name="restore-kind" checked={!whole} onChange={() => setWhole(false)} /><span>Parça seç</span></label>
          <label className="sp-check"><input type="radio" name="restore-kind" checked={whole} onChange={() => setWhole(true)} /><span>Siteyi bütünüyle bu yedeğe döndür</span></label>
        </fieldset>
      )}
      {whole ? <WholeRestore domain={domain} backup={backup} onStarted={onStarted} /> : <ItemRestore domain={domain} backup={backup} admin={admin} onStarted={onStarted} onBack={onBack} />}
    </div>
  );
}

function ItemRestore({ domain, backup, admin, onStarted, onBack }: { domain: Domain; backup: BackupVersion; admin: boolean; onStarted: () => Promise<void>; onBack: () => void }) {
  const [folder, setFolder] = useState("");
  const data = useResource(useCallback(() => backups.contents(domain.id, backup.name, folder), [domain.id, backup.name, folder]));
  /** Klasör değişince dosya listesi yeniden okunur; veritabanı ve kutu listesi ekranda kalır. */
  const [meta, setMeta] = useState<BackupContents | null>(null);
  useEffect(() => { if (data.data) setMeta(data.data); }, [data.data]);
  const [paths, setPaths] = useState<string[]>([]);
  const [dest, setDest] = useState("");
  const [conflict, setConflict] = useState<Conflict>("replace");
  /** Veritabanı ve kutu seçimleri; değer, açılacak yeni adı veya biçimi taşır. */
  const [databases, setDatabases] = useState<Record<string, { copy: boolean; as: string }>>({});
  const [mailboxes, setMailboxes] = useState<Record<string, "merge" | "folder">>({});
  const [dns, setDns] = useState<"" | "merge" | "replace">("");
  const [parts, setParts] = useState<SettingsPart[]>([]);
  const [safety, setSafety] = useState(true);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();

  const items: RestoreItem[] = [
    ...(paths.length ? [{ kind: "files" as const, paths, dest: dest.trim(), conflict }] : []),
    ...Object.entries(databases).map(([key, choice]) => {
      const [engine, name] = key.split(":") as ["postgres" | "mysql", string];
      return { kind: "database" as const, engine, name, ...(choice.copy ? { as: choice.as.trim() } : {}) };
    }),
    ...Object.entries(mailboxes).map(([local_part, mode]) => ({ kind: "mailbox" as const, local_part, mode })),
    ...(dns ? [{ kind: "dns" as const, mode: dns }] : []),
    ...(parts.length ? [{ kind: "settings" as const, parts }] : []),
  ];
  const chosen = JSON.stringify(items);
  // Seçim değişince eski önizleme artık doğru değildir.
  useEffect(() => setPreview(null), [chosen]);

  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  const drop = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
  const crumbs = folder.split("/").filter(Boolean);
  const covered = (path: string) => paths.some((picked) => picked === "" || path === picked || path.startsWith(`${picked}/`));

  return (
    <>
      <Panel>
        <PanelHead title="Dosyalar" note={paths.length ? `${paths.length} seçim` : "Klasöre girmek için adına, seçmek için kutusuna dokunun"} />
        <PanelBody flush>
          <div className="sp-toolbar" style={{ padding: "8px 16px" }}>
            <nav className="sp-row" aria-label="Yedekteki klasör">
              <Button size="sm" variant="ghost" onClick={() => setFolder("")} disabled={!folder}>Site klasörü</Button>
              {crumbs.map((name, index) => <span className="sp-row" key={index}>/<Button size="sm" variant="ghost" disabled={index === crumbs.length - 1} onClick={() => setFolder(crumbs.slice(0, index + 1).join("/"))}><span translate="no">{name}</span></Button></span>)}
            </nav>
          </div>
          <Loaded resource={data} bare rows={5}>
            {({ entries }) => (
              <div className="sp-table-wrap" style={{ maxHeight: 380, overflowY: "auto" }}>
                <table className="sp-table sp-table--stack">
                  <thead><tr><th style={{ width: 44 }}><input type="checkbox" aria-label={folder ? "Bu klasörün tamamını seç" : "Bütün site dosyalarını seç"} checked={covered(folder)} disabled={folder !== "" && !paths.includes(folder) && covered(folder)} onChange={() => setPaths(paths.includes(folder) ? toggle(paths, folder) : [...paths.filter((path) => folder !== "" && !path.startsWith(`${folder}/`)), folder])} /></th><th>Ad</th><th className="sp-num">Dosya</th><th className="sp-num">Boyut</th></tr></thead>
                  <tbody>
                    {entries.map((entry) => {
                      const path = folder ? `${folder}/${entry.name}` : entry.name, Icon = entry.type === "d" ? FolderIcon : entry.type === "l" ? LinkIcon : DocumentIcon;
                      return (
                        <tr key={entry.name}>
                          <td><input type="checkbox" aria-label={`${entry.name} seç`} checked={covered(path)} disabled={covered(path) && !paths.includes(path)} onChange={() => setPaths(toggle(paths, path))} /></td>
                          <td data-label="Ad" style={{ overflowWrap: "anywhere" }}><span className="sp-row" style={{ flexWrap: "nowrap" }}><Icon aria-hidden="true" width={16} style={{ flex: "none" }} />{entry.type === "d" ? <button type="button" className="sp-link" translate="no" onClick={() => setFolder(path)}>{entry.name}</button> : <span translate="no">{entry.name}</span>}</span></td>
                          <td data-label="Dosya" className="sp-num">{entry.type === "d" ? formatCount(entry.files) : ""}</td>
                          <td data-label="Boyut" className="sp-num">{formatBytes(entry.size)}</td>
                        </tr>
                      );
                    })}
                    {entries.length === 0 && <tr><td colSpan={4}>Bu klasör yedekte boş.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </Loaded>
          {paths.length > 0 && (
            <div className="sp-stack" style={{ padding: 16 }}>
              <p className="sp-hint" translate="no" style={{ overflowWrap: "anywhere" }}>{paths.map((path) => path || "/").join(", ")}</p>
              <div className="sp-form-grid">
                <Field label="Bugün farklı olan dosyalar">
                  <select className="sp-input" value={conflict} onChange={(event) => setConflict(event.target.value as Conflict)}>
                    <option value="replace">Yedektekini koy, bugünküyü kenarda sakla</option>
                    <option value="skip">Bugünkü kalsın</option>
                    <option value="both">Yedektekini yanına farklı adla koy</option>
                  </select>
                </Field>
                <Field label="Başka klasöre çıkar" hint="Boş bırakılırsa dosyalar kendi yerine döner."><input className="sp-input sp-mono" value={dest} placeholder="eski-hali" onChange={(event) => setDest(event.target.value)} /></Field>
              </div>
            </div>
          )}
        </PanelBody>
      </Panel>
      {meta && (meta.databases.length > 0 || meta.mailboxes.length > 0) && (
        <div className="sp-grid-2">
          {meta.databases.length > 0 && (
            <Panel>
              <PanelHead title="Veritabanları" />
              <PanelBody>
                <div className="sp-stack">
                  {meta.databases.map((db) => {
                    const key = `${db.engine}:${db.name}`, choice = databases[key];
                    return (
                      <div className="sp-stack" key={key}>
                        <label className="sp-check"><input type="checkbox" checked={Boolean(choice)} onChange={() => setDatabases(choice ? drop(databases, key) : { ...databases, [key]: { copy: false, as: `${db.name}_yedek` } })} /><span><span translate="no">{db.name}</span> · {ENGINE_TEXT[db.engine]} · {formatBytes(db.bytes)}</span></label>
                        {choice && (
                          <div className="sp-form-grid">
                            <Field label="Nereye"><select className="sp-input" value={choice.copy ? "copy" : "same"} onChange={(event) => setDatabases({ ...databases, [key]: { ...choice, copy: event.target.value === "copy" } })}><option value="same">Bugünkünün yerine</option><option value="copy">Yeni bir veritabanına</option></select></Field>
                            {choice.copy && <Field label="Yeni veritabanı adı"><input className="sp-input sp-mono" value={choice.as} onChange={(event) => setDatabases({ ...databases, [key]: { ...choice, as: event.target.value } })} /></Field>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </PanelBody>
            </Panel>
          )}
          {meta.mailboxes.length > 0 && (
            <Panel>
              <PanelHead title="Posta kutuları" />
              <PanelBody>
                <div className="sp-stack">
                  {meta.mailboxes.map((box) => (
                    <div className="sp-stack" key={box.local_part}>
                      <label className="sp-check"><input type="checkbox" checked={box.local_part in mailboxes} onChange={() => setMailboxes(box.local_part in mailboxes ? drop(mailboxes, box.local_part) : { ...mailboxes, [box.local_part]: "merge" })} /><span><span translate="no">{box.local_part}@{domain.domain_name}</span> · {formatCount(box.messages)} ileti · {formatBytes(box.bytes)}</span></label>
                      {box.local_part in mailboxes && <Field label="Nasıl"><select className="sp-input" value={mailboxes[box.local_part]} onChange={(event) => setMailboxes({ ...mailboxes, [box.local_part]: event.target.value as "merge" | "folder" })}><option value="merge">Yalnız eksik iletileri ekle</option><option value="folder">Hepsini ayrı klasöre koy</option></select></Field>}
                    </div>
                  ))}
                </div>
              </PanelBody>
            </Panel>
          )}
        </div>
      )}
      {admin && meta && (
        <Panel>
          <PanelHead title="DNS, sertifika ve hesap ayarları" note="Yalnız yönetici" />
          <PanelBody>
            <div className="sp-stack">
              <Field label="DNS kayıtları">
                <select className="sp-input" value={dns} onChange={(event) => setDns(event.target.value as typeof dns)}>
                  <option value="">Dokunma</option>
                  <option value="merge">Eksik kayıtları ekle</option>
                  <option value="replace">Bölgeyi yedekteki hâline döndür</option>
                </select>
              </Field>
              <fieldset className="sp-row"><legend className="sp-label">Ayarlar</legend>
                {meta.settings.filter((part) => part !== "dns").map((part) => <label className="sp-check" key={part}><input type="checkbox" checked={parts.includes(part)} onChange={() => setParts(toggle(parts, part))} /><span>{PART_TEXT[part]}</span></label>)}
              </fieldset>
              <label className="sp-check"><input type="checkbox" checked={safety} onChange={(event) => setSafety(event.target.checked)} /><span>Değişecek veriler için önce güvenlik yedeği al (önerilir)</span></label>
            </div>
          </PanelBody>
        </Panel>
      )}
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      {preview ? <PreviewPanel preview={preview} /> : null}
      <div className="sp-row">
        {preview ? <Button variant="danger" disabled={!preview.ok || busy !== null} onClick={() => setConfirming(true)}>Geri yükle</Button>
          : <Button variant="primary" loading={busy !== null} disabled={items.length === 0} onClick={() => void run(() => backups.preview(domain.id, backup.name, items)).then((result) => result && setPreview(result))}>Ne değişeceğini göster</Button>}
        {preview && <Button onClick={() => setPreview(null)}>Seçimi değiştir</Button>}
        <span className="sp-hint">{items.length === 0 ? "Geri yüklenecek en az bir parça seçin." : preview ? (preview.ok ? "Henüz hiçbir şey değişmedi." : "Engel giderilmeden geri yükleme başlamaz.") : "Önizleme hiçbir şeyi değiştirmez."}</span>
      </div>
      <ConfirmDialog
        open={confirming} onClose={() => setConfirming(false)} title="Seçilen parçalar geri yüklensin mi?" confirmLabel="Geri yükle" confirmPhrase={domain.domain_name}
        description={<><span translate="no">{domain.domain_name}</span> üzerinde yalnız seçtiğiniz parçalar değişir. {!admin || safety ? "Üzerine yazılacak veriler için önce güvenlik yedeği alınır." : "Güvenlik yedeği almamayı seçtiniz; değişen veritabanı ve ayarlar geri alınamaz."}</>}
        onConfirm={async () => {
          if (await run(() => backups.restoreItems(domain.id, { name: backup.name, items, confirm_domain: domain.domain_name, safety }), "Geri yükleme başladı")) { onBack(); await onStarted(); }
        }}
      />
    </>
  );
}

function PreviewPanel({ preview }: { preview: RestorePreview }) {
  return (
    <Panel>
      <PanelHead title="Ne değişecek" />
      <PanelBody>
        <div className="sp-stack" role="status">
          {preview.warnings.map((text) => <Note key={text} tone="warn">{text}</Note>)}
          {preview.items.map((item, index) => <PreviewItem key={index} item={item} />)}
        </div>
      </PanelBody>
    </Panel>
  );
}
function PreviewItem({ item }: { item: ItemPreview }) {
  return (
    <section>
      <strong translate="no" style={{ overflowWrap: "anywhere" }}>{item.label}</strong>
      <div className="sp-hint">{item.item === "settings" ? `${item.changed} ayar grubu` : `${formatCount(item.added)} eklenecek, ${formatCount(item.changed)} değişecek, ${formatCount(item.same)} aynı kalacak`}{item.bytes ? ` · ${formatBytes(item.bytes)}` : ""}</div>
      {item.notes.map((text) => <p key={text}>{text}</p>)}
      {item.blocked && <Note tone="err">{item.blocked}</Note>}
      {item.sample.length > 0 && (
        <details className="sp-details"><summary>{item.sample.length < item.added + item.changed ? `İlk ${item.sample.length} satır` : "Satırlar"}</summary>
          <ul className="sp-plain">{item.sample.map((row) => <li key={`${row.state}${row.name}`}><Badge tone={SAMPLE[row.state].tone}>{SAMPLE[row.state].label}</Badge> <span className="sp-mono" translate="no" style={{ overflowWrap: "anywhere" }}>{row.name}</span></li>)}</ul>
        </details>
      )}
    </section>
  );
}

function WholeRestore({ domain, backup, onStarted }: { domain: Domain; backup: BackupVersion; onStarted: () => Promise<void> }) {
  const plan = useResource(useCallback(() => api.restorePlan(domain.id, backup.name), [domain.id, backup.name]));
  const [databases, setDatabases] = useState(false);
  const [settings, setSettings] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<RestoreResult | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Panel>
      <PanelHead title="Siteyi bu yedeğe döndür" />
      <PanelBody>
        <Loaded resource={plan} bare>
          {(value) => (
            <div className="sp-stack">
              <Note tone="warn"><strong className="sp-mono" translate="no">{value.target_dir}</strong> klasörünün bugünkü içeriği yedektekiyle değişir. Eski klasör silinmez, sunucuda karantinaya taşınır.</Note>
              <dl className="sp-kv">
                <dt>Dosya</dt><dd>Yedekte {formatCount(value.file_count)}{value.current_file_count !== null && `, bugün ${formatCount(value.current_file_count)}`}</dd>
                <dt>Yedekteki ekler</dt><dd>{value.parts.map((part) => part.note).join(", ") || "Yok"}</dd>
              </dl>
              {value.warnings.length > 0 && <Note tone="warn">Bu yedek eksik alınmış: {value.warnings.join(" · ")}</Note>}
              {value.databases.length > 0 && <label className="sp-check"><input type="checkbox" checked={databases} onChange={(event) => setDatabases(event.target.checked)} /><span>Veritabanlarını da geri yükle (<span translate="no">{value.databases.map((db) => db.name).join(", ")}</span>). Yedekten sonra eklenen kayıtlar kaybolur.</span></label>}
              <label className="sp-check"><input type="checkbox" checked={settings} onChange={(event) => setSettings(event.target.checked)} /><span>Hesapları ve ayarları da geri yükle (posta, FTP, DNS, yayın türü, SSL). Parolalar yedekteki hâline döner; sonradan açılan hesaplar silinmez.</span></label>
              {error && <div role="alert"><Note tone="err">{error}</Note></div>}
              <div><Button variant="danger" loading={busy !== null} onClick={() => setConfirming(true)}>Siteyi döndür</Button></div>
            </div>
          )}
        </Loaded>
      </PanelBody>
      <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} title="Site bu yedeğe döndürülsün mü?" confirmLabel="Siteyi döndür" confirmPhrase={domain.domain_name} busyText="Geri yükleniyor. Büyük sitelerde dakikalar sürebilir; pencereyi kapatmayın."
        description={<><span translate="no">{domain.domain_name}</span> dosyaları {backupLabel(backup)} hâline döner{databases ? ", veritabanlarının bugünkü içeriği silinir" : ", veritabanlarına dokunulmaz"}.</>}
        onConfirm={async () => { const result = await run(() => api.restoreBackup(domain.id, backup.name, domain.domain_name, databases, settings)); if (result) { setOutcome(result); await onStarted(); } }} />
      <RestoreOutcome result={outcome} onClose={() => setOutcome(null)} />
    </Panel>
  );
}
