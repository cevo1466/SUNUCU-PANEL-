"use client";

import Link from "next/link";
import { useState } from "react";
import { ServerStackIcon } from "@heroicons/react/24/outline";
import { dnsServer, type DnsServer } from "@/lib/dns";
import { FormModal } from "@/components/features/docker/shared";
import { PasswordField, seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

type Secondary = DnsServer["secondaries"][number];
type Dialog = { kind: "add" | "pairing" | "join" | "leave" | "republish" } | { kind: "remove"; item: Secondary };

export default function SecondaryDnsPage() {
  const guard = useGuard(dnsServer.status, seconds(30));
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const close = () => setDialog(null);
  return (
    <SecurityPage title="İkincil DNS" section={<Link href="/dns">DNS</Link>} guard={guard}>
      {(server) => (
        <>
          {!server.running && <Note tone="err">BIND çalışmıyor; bölgeler yayınlanmıyor.</Note>}
          {server.role === "secondary" ? <AsSecondary server={server} onLeave={() => setDialog({ kind: "leave" })} /> : <AsPrimary server={server} onOpen={setDialog} />}
          {dialog?.kind === "add" && <AddForm server={server} onClose={close} reload={guard.reload} />}
          {dialog?.kind === "remove" && <RemoveForm server={server} item={dialog.item} onClose={close} reload={guard.reload} />}
          {dialog?.kind === "pairing" && <PairingForm onClose={close} onCode={setCode} />}
          {dialog?.kind === "join" && <JoinForm onClose={close} reload={guard.reload} />}
          {dialog?.kind === "leave" && <LeaveForm onClose={close} reload={guard.reload} />}
          {dialog?.kind === "republish" && <RepublishForm onClose={close} reload={guard.reload} />}
          {code && (
            <Modal open onClose={() => setCode(null)} title="Eşleştirme kodu" footer={<Button variant="primary" onClick={() => setCode(null)}>Kapat</Button>}>
              <div className="sp-stack">
                <p>İkinci sunucudaki Studio Panel&apos;de bu sayfayı açın, &quot;Bu sunucuyu ikincil yap&quot; düğmesine basıp kodu yapıştırın.</p>
                <textarea className="sp-input sp-mono" readOnly rows={5} value={code} onFocus={(event) => event.target.select()} aria-label="Eşleştirme kodu" />
                <Note tone="warn">Kod, bölgelerinizi okuyabilen anahtarı içerir. E-posta veya sohbetle göndermeyin.</Note>
              </div>
            </Modal>
          )}
        </>
      )}
    </SecurityPage>
  );
}

function AsPrimary({ server, onOpen }: { server: DnsServer; onOpen: (dialog: Dialog) => void }) {
  const unlisted = Math.max(0, ...server.secondaries.map((item) => item.unlisted));
  return (
    <>
      {unlisted > 0 && (
        <Note tone="warn">
          <div className="sp-row">
            <span style={{ flex: "1 1 260px" }}>{unlisted} bölgenin NS kayıtlarında ikincil sunucu henüz yok.</span>
            <Button size="sm" onClick={() => onOpen({ kind: "republish" })}>Bölgeleri yeniden yaz</Button>
          </div>
        </Note>
      )}
      <Panel>
        <PanelHead
          title="İkincil sunucular"
          note={server.zones.length ? `Bu sunucuda ${server.zones.length} bölge` : undefined}
          actions={server.secondaries.length > 0 && <><Button size="sm" onClick={() => onOpen({ kind: "pairing" })}>Eşleştirme kodu</Button><Button size="sm" variant="primary" onClick={() => onOpen({ kind: "add" })}>Sunucu ekle</Button></>}
        />
        <PanelBody flush>
          {server.secondaries.length === 0 ? (
            <EmptyState
              icon={ServerStackIcon}
              title="İkincil DNS sunucusu yok"
              text="Bu sunucu kapanınca alan adları çözülmez. Studio Panel kurulu ikinci bir sunucu, bölgelerin kopyasını tutar ve yeni alan adlarını kendiliğinden alır."
              action={<div className="sp-row" style={{ justifyContent: "center" }}><Button variant="primary" onClick={() => onOpen({ kind: "add" })}>İkincil sunucu ekle</Button><Button onClick={() => onOpen({ kind: "join" })}>Bu sunucuyu ikincil yap</Button></div>}
            />
          ) : (
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Ad</th><th>IP</th><th>Durum</th><th>Eşit bölge</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {server.secondaries.map((item) => (
                  <tr key={item.ip}>
                    <td className="sp-mono" style={{ overflowWrap: "anywhere" }}>{item.name}</td>
                    <td data-label="IP" className="sp-mono">{item.ip}</td>
                    <td data-label="Durum">{item.total === 0 ? <Badge>Bölge yok</Badge> : !item.reachable ? <Badge tone="err">Bölge yanıtı yok</Badge> : item.in_sync === item.total ? <Badge tone="ok">Güncel</Badge> : <Badge tone="warn">Geride</Badge>}</td>
                    <td data-label="Eşit bölge">{item.in_sync} / {item.total}{item.reachable && item.behind.length > 0 && <span className="sp-hint"> geride: {item.behind.slice(0, 3).join(", ")}</span>}</td>
                    <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => onOpen({ kind: "remove", item })}>Çıkar</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </PanelBody>
      </Panel>
      {server.secondaries.length > 0 && <Note>İkincil sunucunun adını (örneğin ns2) alan adı firmanızda DNS sunucusu olarak da tanımlayın. Aktarım 53 numaralı TCP portunu kullanır ve anahtarla korunur.</Note>}
    </>
  );
}

function AsSecondary({ server, onLeave }: { server: DnsServer; onLeave: () => void }) {
  return (
    <>
      <Note tone={server.primary_reachable ? "ok" : "warn"}>
        {server.primary_reachable ? `Bu sunucu ${server.primary_ip} adresindeki sunucunun ikincil DNS'i.` : `Bu sunucu ${server.primary_ip} adresine bağlı, bölge listesi henüz alınamadı. Birincil sunucuda bu sunucunun IP adresi ekli ve 53 numaralı TCP portu açık olmalı.`}
      </Note>
      <Panel>
        <PanelHead title="Kopyalanan bölgeler" actions={<Button size="sm" variant="ghost" onClick={onLeave}>Bağlantıyı kaldır</Button>} />
        <PanelBody flush>
          {server.received.length === 0 ? <EmptyState title="Henüz bölge alınmadı" /> : (
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Bölge</th><th>Sürüm</th></tr></thead>
              <tbody>{server.received.map((zone) => <tr key={zone.domain}><td className="sp-mono">{zone.domain}</td><td data-label="Sürüm">{zone.serial ?? "Kontrol edilemedi"}</td></tr>)}</tbody>
            </table>
          )}
        </PanelBody>
      </Panel>
    </>
  );
}

interface FormProps { onClose: () => void; reload: () => Promise<void> }
const plain = (server: DnsServer) => server.secondaries.map(({ name, ip }) => ({ name, ip }));

function AddForm({ server, onClose, reload }: FormProps & { server: DnsServer }) {
  const [name, setName] = useState("");
  const [ip, setIp] = useState("");
  const [password, setPassword] = useState("");
  return (
    <FormModal title="İkincil sunucu ekle" submitLabel="Ekle" onClose={onClose} onSubmit={async () => { await dnsServer.secondaries([...plain(server), { name: name.trim(), ip: ip.trim() }], password); await reload(); }}>
      <Field label="Sunucu adı" hint="Bu ad ikinci sunucunun IP adresine çözülmeli."><input className="sp-input sp-mono" required value={name} onChange={(event) => setName(event.target.value)} placeholder="ns2.ornek.com" /></Field>
      <Field label="IPv4 adresi"><input className="sp-input sp-mono" required value={ip} onChange={(event) => setIp(event.target.value)} placeholder="203.0.113.20" /></Field>
      <PasswordField value={password} onChange={setPassword} hint="" />
    </FormModal>
  );
}

function RemoveForm({ server, item, onClose, reload }: FormProps & { server: DnsServer; item: Secondary }) {
  const [password, setPassword] = useState("");
  return (
    <FormModal title="İkincil sunucuyu çıkar" submitLabel="Çıkar" onClose={onClose} onSubmit={async () => { await dnsServer.secondaries(plain(server).filter((other) => other.ip !== item.ip), password); await reload(); }}>
      <Note tone="warn">{item.name} yeni değişiklikleri almaz ve elindeki kopya bir hafta içinde geçersiz olur. Önce bu adı alan adı firmanızdan çıkarın.</Note>
      <PasswordField value={password} onChange={setPassword} hint="" />
    </FormModal>
  );
}

function PairingForm({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const [password, setPassword] = useState("");
  return (
    <FormModal title="Eşleştirme kodunu göster" submitLabel="Göster" onClose={onClose} onSubmit={async () => onCode((await dnsServer.pairing(password)).code)}>
      <PasswordField value={password} onChange={setPassword} hint="Kod, bölgelerinizi okuyabilen anahtarı içerir." />
    </FormModal>
  );
}

function JoinForm({ onClose, reload }: FormProps) {
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  return (
    <FormModal title="Bu sunucuyu ikincil yap" submitLabel="Bağlan" onClose={onClose} onSubmit={async () => { await dnsServer.join(code.trim(), password); await reload(); }}>
      <Field label="Eşleştirme kodu" hint="Birincil sunucunun İkincil DNS sayfasından alınır. Orada önce bu sunucunun IP adresini ekleyin.">
        <textarea className="sp-input sp-mono" rows={4} required spellCheck={false} value={code} onChange={(event) => setCode(event.target.value)} />
      </Field>
      <PasswordField value={password} onChange={setPassword} hint="" />
    </FormModal>
  );
}

function LeaveForm({ onClose, reload }: FormProps) {
  const [password, setPassword] = useState("");
  return (
    <FormModal title="Bağlantıyı kaldır" submitLabel="Kaldır" onClose={onClose} onSubmit={async () => { await dnsServer.leave(password); await reload(); }}>
      <Note tone="warn">Bu sunucudaki kopyalar silinir. Alan adı firmanızda hâlâ DNS sunucusu olarak yazılıysa bazı ziyaretçiler siteye ulaşamaz.</Note>
      <PasswordField value={password} onChange={setPassword} hint="" />
    </FormModal>
  );
}

function RepublishForm({ onClose, reload }: FormProps) {
  const toast = useToast();
  return (
    <FormModal
      title="Bölgeleri yeniden yaz"
      submitLabel="Yeniden yaz"
      onClose={onClose}
      onSubmit={async () => {
        const { applied, failed } = await dnsServer.republish();
        await reload();
        if (failed.length) throw new Error(`${applied} bölge yazıldı, ${failed.length} bölge yazılamadı. ${failed[0].domain}: ${failed[0].error}`);
        toast.ok(`${applied} bölge yeniden yazıldı`);
      }}
    >
      <p>Yayındaki bütün bölgeler paneldeki kayıtlarla yeniden yazılır ve ikincil sunucu NS olarak eklenir. Panelde değiştirip henüz uygulamadığınız kayıtlar da yayına girer.</p>
    </FormModal>
  );
}
