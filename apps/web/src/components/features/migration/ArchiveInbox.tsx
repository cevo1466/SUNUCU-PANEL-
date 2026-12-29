"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpTrayIcon, TrashIcon } from "@heroicons/react/24/outline";
import { formatBytes, formatBytesPerSecond, formatDateTime, formatDuration, percentText } from "@/lib/format";
import { ACCEPT, migrations, safeName, uploadArchive, type InboxFile } from "@/lib/migrations";
import { messageOf, useAction } from "@/lib/useResource";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

interface Upload { name: string; bytes: number; total: number; speed: number }

/** Yedek dosyalarını yükler ve seçtirir. Seçilenle ne yapılacağını çağıran belirler (okutma ya da son fark). */
export function ArchiveInbox({ inbox, selected, onSelect, onChange }: { inbox: { folder: string; files: InboxFile[]; free_bytes: number | null }; selected: string[]; onSelect: (names: string[]) => void; onChange: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null), abort = useRef<AbortController | null>(null);
  const [upload, setUpload] = useState<Upload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<InboxFile | null>(null);
  const { run } = useAction();
  useEffect(() => () => abort.current?.abort(), []);
  // Yükleme sürerken sekme kapanırsa tarayıcı uyarır; yarım dosya sunucuda kalır ve sürdürülebilir.
  useEffect(() => {
    if (!upload) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [upload]);

  async function send(files: File[]) {
    setError(null);
    const control = new AbortController(), done: string[] = [];
    abort.current = control;
    try {
      for (const file of files) {
        const name = safeName(file.name), partial = inbox.files.find((item) => item.name === name);
        if (partial?.bytes === file.size) { done.push(name); continue; }
        const from = partial && partial.bytes < file.size ? partial.bytes : 0, began = Date.now();
        await uploadArchive(file, name, from, control.signal, (bytes) => setUpload({ name, bytes, total: file.size, speed: ((bytes - from) * 1000) / Math.max(1, Date.now() - began) }));
        done.push(name);
      }
      onSelect([...new Set([...selected, ...done])]);
    } catch (err) {
      if (!control.signal.aborted) setError(messageOf(err));
    } finally {
      setUpload(null);
      if (input.current) input.current.value = "";
      await onChange();
    }
  }
  const percent = upload && upload.total ? (upload.bytes / upload.total) * 100 : 0;
  return (
    <div className="sp-stack">
      <div className="sp-row">
        <Button variant={inbox.files.length ? "secondary" : "primary"} disabled={upload !== null} onClick={() => input.current?.click()}><ArrowUpTrayIcon aria-hidden="true" />Yedek yükle</Button>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(event) => { const files = [...(event.target.files ?? [])]; if (files.length) void send(files); }} />
        <span className="sp-hint">tar.gz, zip veya sql. Sunucuda {inbox.free_bytes === null ? "boş yer ölçülemedi" : `${formatBytes(inbox.free_bytes)} boş yer var`}.</span>
      </div>
      {upload && (
        <div className="sp-upload-progress">
          <div className="sp-upload-progress-top"><span className="sp-upload-progress-title" translate="no">{upload.name}</span><span className="sp-upload-progress-stats">{percentText(percent)} · {formatBytes(upload.bytes)} / {formatBytes(upload.total)}{upload.speed > 0 && ` · ${formatBytesPerSecond(upload.speed)} · ${formatDuration((upload.total - upload.bytes) / upload.speed)} kaldı`}</span><Button size="sm" onClick={() => abort.current?.abort()}>Durdur</Button></div>
          <div className="sp-upload-progress-track" role="progressbar" aria-label="Yedek yükleniyor" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><div className="sp-upload-progress-fill" style={{ width: `${percent}%` }} /></div>
        </div>
      )}
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      {inbox.files.length > 0 && (
        <ul className="sp-rule-list">
          {inbox.files.map((file) => (
            <li className="sp-rule" key={file.name}>
              <label className="sp-check sp-rule-text"><input type="checkbox" checked={selected.includes(file.name)} onChange={() => onSelect(selected.includes(file.name) ? selected.filter((name) => name !== file.name) : [...selected, file.name])} /><span style={{ overflowWrap: "anywhere" }}><span translate="no">{file.name}</span><span className="sp-hint" style={{ display: "block" }}>{formatBytes(file.bytes)} · {formatDateTime(file.modified_at)}</span></span></label>
              <Button size="sm" variant="ghost" title="Sil" aria-label={`${file.name} dosyasını sil`} disabled={upload?.name === file.name} onClick={() => setRemoving(file)}><TrashIcon aria-hidden="true" /></Button>
            </li>
          ))}
        </ul>
      )}
      <details className="sp-details"><summary>Dosyayı SSH ile koymak</summary><p>Yedeği sunucuda panel konteynerindeki <code className="sp-code" translate="no">{inbox.folder}</code> klasörüne kopyalarsanız burada görünür.</p></details>
      {removing && <ConfirmDialog open onClose={() => setRemoving(null)} title="Yedek dosyası silinsin mi?" confirmLabel="Dosyayı sil" description={`${removing.name} bu sunucudan silinir. Taşınmış sitelere dokunulmaz; aynı yedeği yeniden okutmak isterseniz tekrar yüklersiniz.`} onConfirm={async () => { await run(() => migrations.removeFile(removing.name), "Dosya silindi"); onSelect(selected.filter((name) => name !== removing.name)); await onChange(); }} />}
    </div>
  );
}

/** Yeni taşıma: yedeği seç, okut. Okuma panelde hiçbir şey açmaz. */
export function NewMigration({ inbox, onChange }: { inbox: { folder: string; files: InboxFile[]; free_bytes: number | null }; onChange: () => Promise<void> }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [domain, setDomain] = useState("");
  const [sha, setSha] = useState("");
  const { busy, error, run } = useAction();
  return (
    <form className="sp-stack" onSubmit={(event) => {
      event.preventDefault();
      void run(() => migrations.analyze({ files: selected, ...(domain.trim() ? { domain: domain.trim() } : {}), ...(sha.trim() ? { sha256: sha.trim() } : {}) })).then((result) => result && router.push(`/migration/${result.id}`));
    }}>
      <ArchiveInbox inbox={inbox} selected={selected} onSelect={setSelected} onChange={onChange} />
      {selected.length > 0 && (
        <>
          <div className="sp-form-grid">
            <Field label="Alan adı" hint="Yalnız panel yedeği olmayan dosya ve SQL arşivinde gerekir."><input className="sp-input" value={domain} placeholder="ornek.com" autoCapitalize="none" onChange={(event) => setDomain(event.target.value)} /></Field>
            {selected.length === 1 && <Field label="SHA-256 özeti (isteğe bağlı)" hint="Yazarsanız dosyanın yolda bozulmadığı denetlenir."><input className="sp-input sp-mono" value={sha} onChange={(event) => setSha(event.target.value)} /></Field>}
          </div>
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          <div className="sp-row"><Button type="submit" variant="primary" loading={busy !== null}>Yedeği oku</Button><span className="sp-hint">Bu adım yalnız yedeği inceler; hiçbir site açılmaz.</span></div>
        </>
      )}
    </form>
  );
}
