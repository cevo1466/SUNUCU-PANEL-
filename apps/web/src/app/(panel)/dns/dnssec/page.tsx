"use client";

import { useState } from "react";
import type { Domain } from "@/lib/api";
import { dnsServer, type DnssecChain, type DnsZone } from "@/lib/dns";
import { formatDateTime } from "@/lib/format";
import { FormModal } from "@/components/features/docker/shared";
import { DnsDomainPage } from "@/components/features/dns/DomainPage";
import { LiveZone } from "@/components/features/dns/zone";
import { PasswordField } from "@/components/features/security/shared";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

type Action = "enable" | "disable" | "rollover";

const CHAINS: Record<DnssecChain, { tone: "ok" | "warn" | "err" | "info"; text: string }> = {
  off: { tone: "info", text: "DNSSEC kapalı. Açarsanız bölge imzalanır; koruma, DS kaydını alan adı firmanıza ekledikten sonra başlar." },
  stale: { tone: "err", text: "Bölge imzasız, ama alan adı firmanızda bir DS kaydı duruyor. Doğrulama yapan ağlarda alan adınız açılmaz. DS kaydını firmanızda silin." },
  unknown: { tone: "warn", text: "Kontrol edilemedi: üst bölgenin sunucularına ulaşılamadı. Zincirin tamam olup olmadığı bilinmiyor." },
  waiting: { tone: "warn", text: "Bölge imzalı, güven zinciri henüz tamam değil. Aşağıdaki DS kaydını alan adı firmanızın DNSSEC sayfasına ekleyin." },
  partial: { tone: "warn", text: "DS kaydı üst bölgenin sunucularına yayılıyor. Hepsi aynı yanıtı verene kadar bekleyin." },
  mismatch: { tone: "err", text: "Alan adı firmanızdaki DS kaydı bu bölgenin anahtarıyla eşleşmiyor. Doğrulama yapan ağlarda alan adınız açılmaz. Firmanızdaki kaydı aşağıdakiyle değiştirin." },
  complete: { tone: "ok", text: "Güven zinciri tamam: DS kaydı üst bölgede ve bu bölgenin anahtarıyla eşleşiyor." },
};
const DIALOGS: Record<Action, { title: string; submit: string; text: string }> = {
  enable: { title: "DNSSEC'i aç", submit: "Aç", text: "BIND bölgeyi imzalar, anahtarları kendisi üretir ve yeniler. Sitenin çalışması değişmez. Bu sunucuyu taşırsanız anahtarlar da taşınmalıdır; taşımadan önce DS kaydını firmanızdan silin." },
  disable: { title: "DNSSEC'i kapat", submit: "Kapat", text: "Önce DS kaydını alan adı firmanızda silmiş olmanız gerekir. Panel üst bölgeye bakar; kayıt duruyorsa kapatmaz." },
  rollover: { title: "Anahtarı değiştir", submit: "Değiştir", text: "Yeni bir anahtar üretilir. Yeni DS kaydını firmanıza eklersiniz, eski anahtar siz ekleyene kadar geçerli kalır." },
};

export default function DnssecPage() {
  return <DnsDomainPage title="DNSSEC">{(domain) => <LiveZone key={domain.id} domain={domain}>{(zone, reload) => <Dnssec domain={domain} zone={zone} reload={reload} />}</LiveZone>}</DnsDomainPage>;
}

function Dnssec({ domain, zone, reload }: { domain: Domain; zone: DnsZone; reload: () => Promise<void> }) {
  const [asking, setAsking] = useState<Action | null>(null);
  const { enabled, chain, keys, parent_ds } = zone.dnssec;
  const rolling = keys.length > 1;
  return (
    <>
      <Note tone={CHAINS[chain].tone}>{CHAINS[chain].text}</Note>
      {rolling && <Note tone="warn">Anahtar değişimi sürüyor. Yeni DS kaydını ekleyin, üst bölgede göründükten sonra eskisini silin.</Note>}
      <Panel>
        <PanelHead
          title="Bölge imzası"
          actions={enabled ? (
            <>
              <Button size="sm" onClick={() => setAsking("rollover")} disabled={rolling || chain !== "complete"}>Anahtarı değiştir</Button>
              <Button size="sm" variant="ghost" onClick={() => setAsking("disable")}>Kapat</Button>
            </>
          ) : <Button size="sm" variant="primary" onClick={() => setAsking("enable")}>DNSSEC&apos;i aç</Button>}
        />
        <PanelBody>
          {enabled ? keys.map((key) => <KeyRow key={key.tag} item={key} />) : <span className="sp-hint">Bölge imzalanmıyor.</span>}
        </PanelBody>
      </Panel>
      {parent_ds.length > 0 && (
        <Panel>
          <PanelHead title="Üst bölgede görülen DS kayıtları" />
          <PanelBody>{parent_ds.map((text) => <div key={text} className="sp-mono" style={{ overflowWrap: "anywhere", fontSize: 12 }}>{text}</div>)}</PanelBody>
        </Panel>
      )}
      {asking && <Confirm domain={domain} action={asking} onClose={() => setAsking(null)} reload={reload} />}
    </>
  );
}

function KeyRow({ item }: { item: DnsZone["dnssec"]["keys"][number] }) {
  const [tag, algorithm, digestType, digest] = item.ds.split(" ");
  const early = item.ready_at !== null && item.ready_at * 1000 > Date.now();
  return (
    <div className="sp-stack" style={{ gap: 10, paddingBottom: 12 }}>
      <div className="sp-row">
        <strong>Anahtar {item.tag}</strong>
        {item.retiring ? <Badge>Emekliye ayrılıyor</Badge> : item.at_parent ? <Badge tone="ok">DS üst bölgede</Badge> : item.at_parent === null ? <Badge>DS kontrol edilemedi</Badge> : <Badge tone="warn">DS eklenmedi</Badge>}
      </div>
      {!item.retiring && !item.at_parent && early && <Note tone="warn">DS kaydını {formatDateTime(new Date(item.ready_at! * 1000).toISOString())} tarihinden sonra ekleyin. Daha önce eklerseniz imzasız yanıtı hatırlayan ağlarda alan adınız kısa süre açılmayabilir.</Note>}
      {!item.retiring && (
        <dl className="sp-dl" style={{ margin: 0, display: "grid", gridTemplateColumns: "minmax(110px, max-content) 1fr", gap: "4px 14px" }}>
          <dt className="sp-hint">Anahtar etiketi</dt><dd className="sp-mono" style={{ margin: 0 }}>{tag}</dd>
          <dt className="sp-hint">Algoritma</dt><dd className="sp-mono" style={{ margin: 0 }}>{algorithm} (ECDSA P-256 SHA-256)</dd>
          <dt className="sp-hint">Özet türü</dt><dd className="sp-mono" style={{ margin: 0 }}>{digestType} (SHA-256)</dd>
          <dt className="sp-hint">Özet</dt><dd className="sp-mono" style={{ margin: 0, overflowWrap: "anywhere", userSelect: "all" }}>{digest}</dd>
        </dl>
      )}
    </div>
  );
}

function Confirm({ domain, action, onClose, reload }: { domain: Domain; action: Action; onClose: () => void; reload: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const { title, submit, text } = DIALOGS[action];
  return (
    <FormModal title={title} submitLabel={submit} onClose={onClose} onSubmit={async () => { await dnsServer.dnssec(domain.id, action, password); await reload(); }}>
      <p><strong>{domain.domain_name}</strong></p>
      <Note tone={action === "disable" ? "warn" : "info"}>{text}</Note>
      <PasswordField value={password} onChange={setPassword} hint="" />
    </FormModal>
  );
}
