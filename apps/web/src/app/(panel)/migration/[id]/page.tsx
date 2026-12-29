"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowUturnLeftIcon, ChevronRightIcon, EyeIcon } from "@heroicons/react/24/outline";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { isBusy, migrations, STATUS, stepRows, type CutoverResult, type Migration, type Review } from "@/lib/migrations";
import { serverPhp } from "@/lib/server-php";
import { useAction, useResource } from "@/lib/useResource";
import { usePreview } from "@/components/domain/DomainDialogs";
import { ArchiveInbox } from "@/components/features/migration/ArchiveInbox";
import { Issues, MappingForm } from "@/components/features/migration/MappingForm";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Steps } from "@/components/ui/Steps";

export default function MigrationPage() {
  const id = Number(useParams<{ id: string }>().id);
  const { reloadDomains } = useShell();
  const [fast, setFast] = useState(true);
  const data = useResource(useCallback(() => migrations.read(id), [id]), fast ? 2500 : 30_000);
  const { busy, run } = useAction();
  const [closing, setClosing] = useState(false);
  const [reverting, setReverting] = useState(false);
  const migration = data.data?.migration, status = migration?.status, working = status !== undefined && isBusy(status);
  useEffect(() => {
    setFast(status === undefined || working);
    if (status !== undefined && !working) void reloadDomains();
  }, [status, working, reloadDomains]);
  return (
    <>
      <PageHeader
        title={migration ? <span translate="no">{migration.plan?.account || migration.files[0]?.name || `Taşıma ${id}`}</span> : "Taşıma"}
        breadcrumb={<><Link href="/migration">Taşıma Merkezi</Link><ChevronRightIcon aria-hidden="true" /><span>Taşıma {id}</span></>}
        sub={migration && <span className="sp-row"><Badge tone={STATUS[migration.status].tone}>{STATUS[migration.status].label}</Badge><span>{formatDateTime(migration.created_at)}</span><span translate="no">{migration.actor}</span></span>}
        actions={migration && (
          <>
            {(status === "queued" || status === "running") && <Button loading={busy === "stop"} disabled={migration.cancel} onClick={() => void run(() => migrations.stop(id), "Durdurma isteği iletildi", "stop").then(data.reload)}>{migration.cancel ? "Durduruluyor" : "Durdur"}</Button>}
            {!working && migration.steps.some((step) => ["waiting", "failed", "skipped"].includes(step.state)) && ["paused", "partial", "failed"].includes(migration.status) && <Button variant="primary" loading={busy === "start"} onClick={() => void run(() => migrations.start(id), "Taşıma sürüyor", "start").then(data.reload)}>Kalanı sürdür</Button>}
            {!working && migration.created.domains.length > 0 && !["reverted", "closed"].includes(migration.status) && <Button onClick={() => setReverting(true)}><ArrowUturnLeftIcon aria-hidden="true" />Taşımayı geri al</Button>}
            {!working && migration.status !== "closed" && <Button variant="ghost" onClick={() => setClosing(true)}>Kapat</Button>}
          </>
        )}
      />
      <Loaded resource={data} rows={6}>
        {({ migration: item, review }) => (
          <div className="sp-stack">
            {item.error && <Note tone="err">{item.error}</Note>}
            {isBusy(item.status) && (
              <Panel><PanelBody><div className="sp-row" role="status"><span className="sp-spinner" aria-hidden="true" /><strong>{item.progress?.text ?? STATUS[item.status].label}</strong></div>{item.progress?.percent !== undefined && <progress className="sp-progress" value={item.progress.percent} max={100} aria-label="İlerleme" />}<p className="sp-hint">Sayfayı kapatabilirsiniz; iş sunucuda sürer.</p></PanelBody></Panel>
            )}
            {!isBusy(item.status) && item.steps.length === 0 && item.created.domains.length === 0 && item.plan && item.choices && !["reverted", "closed"].includes(item.status) && <Mapping migration={item} review={review} onStarted={data.reload} />}
            {item.created.domains.length > 0 && !isBusy(item.status) && <Moved migration={item} onChange={data.reload} />}
            {item.steps.length > 0 && <Progress migration={item} />}
            {item.steps.length > 0 && item.plan && item.plan.issues.length > 0 && <Issues plan={item.plan} />}
            {["ok", "partial"].includes(item.status) && item.created.domains.length > 0 && <Delta migration={item} onStarted={data.reload} />}
          </div>
        )}
      </Loaded>
      {migration && <CloseDialog open={closing} migration={migration} onClose={() => setClosing(false)} onDone={data.reload} />}
      {reverting && migration && (
        <PasswordDialog title="Taşıma geri alınsın mı?" label="Taşımayı geri al" danger onClose={() => setReverting(false)}
          text={<>Bu işin açtığı {migration.created.domains.length} site, dosyaları, veritabanları ve posta kutularıyla silinir: <span translate="no">{migration.created.domains.map((site) => site.name).join(", ")}</span>. Daha önce var olan sitelere dokunulmaz. Kesimi yapılmış site varsa işlem reddedilir.</>}
          onConfirm={async (password, act) => { const done = await act(() => migrations.revert(id, password), "Taşıma geri alındı"); await data.reload(); await reloadDomains(); return done !== undefined; }} />
      )}
    </>
  );
}

function Mapping({ migration, review, onStarted }: { migration: Migration; review: Review | null; onStarted: () => Promise<void> }) {
  const { user } = useShell();
  const data = useResource(useCallback(async () => {
    const [{ customers }, { versions }] = await Promise.all([api.customers(), serverPhp.read()]);
    return { customers, php: versions.filter((version) => version.enabled).map((version) => version.name.replace(/^PHP /, "")) };
  }, []));
  return <Loaded resource={data} rows={4}>{({ customers, php }) => <MappingForm migration={migration} review={review} customers={customers} admin={user!} php={php} onStarted={onStarted} />}</Loaded>;
}

function Progress({ migration }: { migration: Migration }) {
  const names = [...new Set(migration.steps.map((step) => step.domain))];
  return (
    <Panel>
      <PanelHead title="Adımlar" note={`${migration.steps.filter((step) => step.state === "ok" || step.state === "partial").length} / ${migration.steps.length} tamam`} />
      <PanelBody>
        <div className="sp-stack">
          {names.map((name) => {
            const steps = migration.steps.filter((step) => step.domain === name), open = steps.some((step) => ["running", "failed", "partial"].includes(step.state));
            return name ? <details className="sp-details" key={name} open={open || names.length === 1}><summary><span translate="no">{name}</span></summary><Steps steps={stepRows(steps)} /></details> : <Steps key="" steps={stepRows(steps)} />;
          })}
        </div>
      </PanelBody>
    </Panel>
  );
}

/** Taşınan siteler: önce önizle, sonra trafiği çevir. */
function Moved({ migration, onChange }: { migration: Migration; onChange: () => Promise<void> }) {
  const preview = usePreview();
  const [cutting, setCutting] = useState<string | null>(null);
  const [result, setResult] = useState<CutoverResult | null>(null);
  const ready = ["ok", "partial", "closed"].includes(migration.status);
  return (
    <Panel>
      <PanelHead title="Taşınan siteler" note="Önce önizlemede deneyin, sonra trafiği bu sunucuya çevirin" />
      <PanelBody flush>
        <ul className="sp-rule-list">
          {migration.created.domains.map((site) => (
            <li className="sp-rule" key={site.id}>
              <div className="sp-rule-text"><Link className="sp-link" href={`/domains/${site.id}`} translate="no">{site.name}</Link> <Badge tone={site.cut_at ? "ok" : "neutral"}>{site.cut_at ? "Trafik burada" : "DNS henüz eski sunucuda"}</Badge>{site.cut_at && <div className="sp-hint">{formatDateTime(site.cut_at)} tarihinde çevrildi</div>}</div>
              <div className="sp-row"><Button size="sm" loading={preview.busy} onClick={() => void preview.open(site)}><EyeIcon aria-hidden="true" />Önizle</Button>{!site.cut_at && <Button size="sm" variant="primary" disabled={!ready} onClick={() => setCutting(site.name)}>Trafiği çevir</Button>}</div>
            </li>
          ))}
        </ul>
      </PanelBody>
      {cutting && <CutoverDialog migration={migration} domain={cutting} onClose={() => setCutting(null)} onDone={async (value) => { setCutting(null); setResult(value); await onChange(); }} />}
      <Modal open={result !== null} onClose={() => setResult(null)} title={result?.problems.length ? "Kesim eksik tamamlandı" : "Bu sunucudaki kesim tamam"} footer={<Button variant="primary" onClick={() => setResult(null)}>Kapat</Button>}>
        {result && (
          <div className="sp-stack">
            {result.problems.map((text) => <Note key={text} tone="err">{text}</Note>)}
            {result.applied.length > 0 && <ul>{result.applied.map((text) => <li key={text}>{text}</li>)}</ul>}
            <strong>Sizin yapacaklarınız</strong>
            <ol>{result.todo.map((text) => <li key={text} style={{ overflowWrap: "anywhere" }}>{text}</li>)}</ol>
          </div>
        )}
      </Modal>
    </Panel>
  );
}

function CutoverDialog({ migration, domain, onClose, onDone }: { migration: Migration; domain: string; onClose: () => void; onDone: (result: CutoverResult) => Promise<void> }) {
  const [provider, setProvider] = useState<"local" | "cloudflare" | "none">("none");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open onClose={onClose} locked={busy !== null} title="Trafiği bu sunucuya çevir" footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button type="submit" form="cutover" variant="primary" loading={busy !== null} disabled={!password}>Trafiği çevir</Button></>}>
      <form id="cutover" className="sp-stack" onSubmit={(event) => { event.preventDefault(); void run(() => migrations.cutover(migration.id, { domain, provider, password })).then((result) => result && onDone(result)); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <p><strong translate="no">{domain}</strong> ziyaretçileri ve postası bu sunucuya gelmeye başlar. Eski sunucu silinmez; vazgeçerseniz DNS kayıtlarını eski adrese döndürürsünüz.</p>
        <Field label="Bu alan adının DNS'i nerede yönetilecek?">
          <select className="sp-input" value={provider} onChange={(event) => setProvider(event.target.value as typeof provider)}>
            <option value="none">Başka bir DNS sağlayıcıda, kayıtları ben yazacağım</option>
            <option value="cloudflare">Cloudflare, kayıtları panel yazsın</option>
            <option value="local">Bu sunucuda, ad sunucularını ben çevireceğim</option>
          </select>
        </Field>
        <Field label="Panel parolanız"><input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      </form>
    </Modal>
  );
}

/** Eski sunucuda bu arada değişenleri aynı hesabın yeni yedeğinden alır. */
function Delta({ migration, onStarted }: { migration: Migration; onStarted: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const inbox = useResource(migrations.list);
  const [selected, setSelected] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  return (
    <Panel>
      <PanelHead title="Son fark" note="Eski sunucuda sonradan değişenler" actions={!open && <Button size="sm" onClick={() => setOpen(true)}>Yeni yedekten fark al</Button>} />
      {open && (
        <PanelBody>
          <div className="sp-stack">
            <p>Eski sunucuda aynı hesabın yeni yedeğini alıp yükleyin. Yalnız değişen dosyalar, veritabanları ve yeni iletiler alınır. Trafiği çevrilmiş sitelerin dosya ve veritabanına dokunulmaz.</p>
            <Loaded resource={inbox} bare>{({ inbox: files }) => <ArchiveInbox inbox={{ ...files, files: files.files.filter((file) => !migration.files.some((old) => old.name === file.name && old.bytes === file.bytes)) }} selected={selected} onSelect={setSelected} onChange={inbox.reload} />}</Loaded>
            {error && <div role="alert"><Note tone="err">{error}</Note></div>}
            <div className="sp-row"><Button variant="primary" disabled={selected.length === 0} loading={busy !== null} onClick={() => void run(() => migrations.delta(migration.id, selected), "Son fark alınıyor").then((done) => done && onStarted())}>Farkı al</Button><Button variant="ghost" onClick={() => setOpen(false)}>Vazgeç</Button></div>
          </div>
        </PanelBody>
      )}
    </Panel>
  );
}

function CloseDialog({ open, migration, onClose, onDone }: { open: boolean; migration: Migration; onClose: () => void; onDone: () => Promise<void> }) {
  const [archives, setArchives] = useState(false);
  const { run } = useAction();
  return (
    <ConfirmDialog open={open} onClose={onClose} title="Taşıma kapatılsın mı?" confirmLabel="Taşımayı kapat" destructive={archives}
      description={<><p>Yedekten açılan geçici çalışma dosyaları silinir. Taşınan siteler yayında kalır, ancak bu iş üzerinden son fark alınamaz.</p><label className="sp-check"><input type="checkbox" checked={archives} onChange={(event) => setArchives(event.target.checked)} /><span>Yüklenen yedek dosyalarını da sil ({migration.files.length})</span></label></>}
      onConfirm={async () => { await run(() => migrations.close(migration.id, archives), "Taşıma kapatıldı"); await onDone(); }} />
  );
}

function PasswordDialog({ title, text, label, danger, onClose, onConfirm }: { title: string; text: React.ReactNode; label: string; danger?: boolean; onClose: () => void; onConfirm: (password: string, run: ReturnType<typeof useAction>["run"]) => Promise<boolean> }) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open onClose={onClose} locked={busy !== null} title={title} footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button type="submit" form="password-dialog" variant={danger ? "danger" : "primary"} loading={busy !== null} disabled={!password}>{label}</Button></>}>
      <form id="password-dialog" className="sp-stack" onSubmit={(event) => { event.preventDefault(); void onConfirm(password, run).then((done) => done && onClose()); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <div>{text}</div>
        <Field label="Panel parolanız"><input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      </form>
    </Modal>
  );
}
