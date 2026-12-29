"use client";

import Link from "next/link";
import { useState } from "react";
import { FunnelIcon } from "@heroicons/react/24/outline";
import { formatCount, formatDateTime } from "@/lib/format";
import { spamFilter, spamReasons, type SpamConfig, type SpamResult, type SpamStatus } from "@/lib/mail-server";
import { FormModal } from "@/components/features/docker/shared";
import { SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const lines = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

export default function SpamPage() {
  const guard = useGuard(spamFilter.read, 10_000);
  const [open, setOpen] = useState<"settings" | "remove" | null>(null);
  const close = () => setOpen(null);
  return (
    <SecurityPage title="Spam yönetimi" section={<Link href="/mail">E-posta</Link>} guard={guard} actions={guard.data?.installed && <Button size="sm" onClick={() => setOpen("settings")}>Ayarla</Button>}>
      {(status) => (
        <>
          {status.job?.state === "failed" && <Note tone="err">Kurulum tamamlanamadı: {status.job.error}</Note>}
          {status.installed ? <Installed status={status} onRemove={() => setOpen("remove")} /> : (
            <Panel>
              {status.job?.state === "running" ? (
                <LoadingRow label="Rspamd indiriliyor ve başlatılıyor; birkaç dakika sürebilir" />
              ) : (
                <EmptyState
                  icon={FunnelIcon}
                  title="Spam filtresi kurulu değil"
                  text="Rspamd, dışarıdan gelen iletilere spam puanı verir. Boştayken yaklaşık 150 MB bellek kullanır, kurulum için 700 MB boş bellek gerekir. Gönderdiğiniz iletilere bakmaz."
                  action={<Button variant="primary" onClick={() => setOpen("settings")}>Kur</Button>}
                />
              )}
            </Panel>
          )}
          {open === "settings" && <SettingsForm status={status} onClose={close} reload={guard.reload} />}
          {open === "remove" && <RemoveForm onClose={close} reload={guard.reload} />}
        </>
      )}
    </SecurityPage>
  );
}

function Installed({ status, onRemove }: { status: SpamStatus; onRemove: () => void }) {
  const { config, stats } = status;
  const held = (stats?.actions.reject ?? 0) + (stats?.actions.quarantine ?? 0);
  return (
    <>
      {!status.attached ? (
        <Note tone="err">Filtre kurulu ama posta sunucusu ona sormuyor. Ayarı yeniden kaydedin.</Note>
      ) : !status.running ? (
        <Note tone="err">Filtre çalışmıyor. İletiler denetlenmeden teslim ediliyor, posta durmadı. Ayarı yeniden kaydederseniz filtre baştan başlatılır.</Note>
      ) : (
        <Note tone="ok">
          {config.mark} puan ve üstünün konusuna [SPAM] yazılır, {config.hold} puan ve üstü <Link href="/mail/quarantine">karantinaya</Link> alınır. Kara liste sorgusu {config.lookups ? "açık" : "kapalı"}. {config.allow.length} güvenilen, {config.deny.length} engellenen kayıt var.
        </Note>
      )}
      <Panel>
        <PanelHead title="Son taramalar" note={stats ? `Filtre açıldığından beri ${formatCount(stats.scanned)} ileti, ${formatCount(held)} karantina` : undefined} />
        <PanelBody flush>
          {!status.running ? <EmptyState title="Kontrol edilemedi" text="Filtre çalışmıyor." /> : status.recent.length === 0 ? <EmptyState title="Henüz ileti taranmadı" /> : <Results rows={status.recent} config={config} />}
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead title="Filtre" />
        <PanelBody>
          <div className="sp-row">
            <span style={{ flex: "1 1 260px" }}>Kaldırırsanız yeni iletiler denetlenmez. Karantinadakiler silinmez.</span>
            <Button size="sm" variant="ghost" onClick={onRemove}>Kaldır</Button>
          </div>
        </PanelBody>
      </Panel>
    </>
  );
}

function verdict(score: number, config: SpamConfig) {
  if (score >= config.hold) return <Badge tone="err">Karantina</Badge>;
  return score >= config.mark ? <Badge tone="warn">İşaretlendi</Badge> : <Badge tone="ok">Temiz</Badge>;
}

function Results({ rows, config }: { rows: SpamResult[]; config: SpamConfig }) {
  return (
    <div className="sp-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
      <table className="sp-table sp-table--stack">
        <thead><tr><th>Zaman</th><th>Gönderici</th><th>Alıcı</th><th>Puan</th><th>Sonuç</th><th>Puanı yükselten</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.id}-${row.at}`}>
              <td>{formatDateTime(row.at)}</td>
              <td data-label="Gönderici" style={{ overflowWrap: "anywhere" }}>{row.sender || "-"}</td>
              <td data-label="Alıcı" style={{ overflowWrap: "anywhere" }}>{row.recipients[0] ?? "-"}{row.recipients.length > 1 && ` ve ${row.recipients.length - 1} kişi`}</td>
              <td data-label="Puan">{row.score}</td>
              <td data-label="Sonuç">{verdict(row.score, config)}</td>
              <td data-label="Puanı yükselten" style={{ overflowWrap: "anywhere", maxWidth: 300 }}>{spamReasons(row).slice(0, 4).join(", ") || "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettingsForm({ status, onClose, reload }: { status: SpamStatus; onClose: () => void; reload: () => Promise<void> }) {
  const { config, installed } = status;
  const [mark, setMark] = useState(config.mark);
  const [hold, setHold] = useState(config.hold);
  const [lookups, setLookups] = useState(config.lookups);
  const [allow, setAllow] = useState(config.allow.join("\n"));
  const [deny, setDeny] = useState(config.deny.join("\n"));
  return (
    <FormModal
      title={installed ? "Spam filtresi ayarı" : "Spam filtresini kur"}
      submitLabel={installed ? "Kaydet" : "Kur"}
      onClose={onClose}
      onSubmit={async () => {
        await spamFilter[installed ? "save" : "install"]({ mark, hold, lookups, allow: lines(allow), deny: lines(deny) });
        await reload();
      }}
    >
      <div className="sp-row" style={{ alignItems: "flex-start" }}>
        <Field label="Konuya [SPAM] yaz" hint="Bu puandan sonra. İleti yine teslim edilir.">
          <input className="sp-input" type="number" min={1} max={100} step={0.5} value={mark} onChange={(event) => setMark(Number(event.target.value))} />
        </Field>
        <Field label="Karantinaya al" hint="Bu puandan sonra. Siz bırakana kadar bekler.">
          <input className="sp-input" type="number" min={1} max={100} step={0.5} value={hold} onChange={(event) => setHold(Number(event.target.value))} />
        </Field>
      </div>
      <Field label="Engellenenler" hint="Her satıra bir alan adı veya adres. Bu gönderenlerin iletileri karantinaya alınır.">
        <textarea className="sp-input sp-mono" rows={3} value={deny} onChange={(event) => setDeny(event.target.value)} />
      </Field>
      <Field label="Güvenilen alan adları" hint="Yalnız SPF veya DKIM doğrulaması tutan iletilerde geçerlidir; taklit edilen adresler bundan yararlanamaz.">
        <textarea className="sp-input sp-mono" rows={3} value={allow} onChange={(event) => setAllow(event.target.value)} />
      </Field>
      <label className="sp-row" style={{ alignItems: "flex-start" }}>
        <input type="checkbox" checked={lookups} onChange={(event) => setLookups(event.target.checked)} />
        <span style={{ flex: 1 }}>
          Gönderen sunucuyu dış kara listelerde sorgula
          <br />
          <span className="sp-hint">Yakalama artar, ancak gönderenin IP adresi Spamhaus gibi kuruluşlara iletilir. Bu listeler ticari kullanımda ücretli olabilir; koşullarını siz kontrol edin.</span>
        </span>
      </label>
    </FormModal>
  );
}

function RemoveForm({ onClose, reload }: { onClose: () => void; reload: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  return (
    <FormModal title="Spam filtresini kaldır" submitLabel="Kaldır" onClose={onClose} onSubmit={async () => { await spamFilter.remove(password); await reload(); }}>
      <Note tone="warn">Yeni iletiler denetlenmeden teslim edilir. Listeler ve tarama geçmişi silinir, karantinadaki iletiler kalır.</Note>
      <Field label="Panel parolanız">
        <input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
    </FormModal>
  );
}
