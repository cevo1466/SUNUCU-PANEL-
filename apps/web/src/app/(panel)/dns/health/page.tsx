"use client";

import type { DnsZone } from "@/lib/dns";
import { DnsDomainPage } from "@/components/features/dns/DomainPage";
import { LiveZone } from "@/components/features/dns/zone";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function DnsHealthPage() {
  return <DnsDomainPage title="DNS sağlığı">{(domain) => <LiveZone key={domain.id} domain={domain}>{(zone, reload) => <Health zone={zone} reload={reload} />}</LiveZone>}</DnsDomainPage>;
}

/** Bulgular ölçülen değerlerden çıkar; ölçülemeyen durum sorun yok diye yazılmaz. */
function findings(zone: DnsZone) {
  const found: Array<{ tone: "ok" | "warn" | "err"; text: string }> = [];
  const add = (tone: "ok" | "warn" | "err", text: string) => found.push({ tone, text });
  if (zone.serial === null) add("err", "Bu sunucunun BIND servisi bölgeye yanıt vermiyor.");
  if (!zone.parent_reachable) add("warn", "Üst bölgenin sunucularına ulaşılamadı; alan adının hangi DNS sunucularına yönlendiği kontrol edilemedi.");
  else {
    if (!zone.servers.some((server) => server.delegated)) add("err", "Alan adı üst bölgede hiçbir DNS sunucusuna yönlendirilmemiş. Alan adı firmanızda bu sunucunun NS adlarını tanımlayın.");
    for (const server of zone.servers.filter((item) => item.delegated && !item.published)) add("warn", `${server.name} alan adı firmanızda yazılı, bölgenin kendi NS kayıtlarında yok.`);
    for (const server of zone.servers.filter((item) => item.published && !item.delegated)) add("warn", `${server.name} bölgede yazılı, alan adı firmanızda yok. Çözümleyiciler bu sunucuya sormaz.`);
  }
  for (const server of zone.servers) {
    if (!server.ip) add("err", `${server.name} adı bir IP adresine çözülmüyor. Bu ad için A kaydı ekleyin.`);
    else if (server.serial === null) add("err", `${server.name} (${server.ip}) bu bölge için yanıt vermiyor. 53 numaralı port UDP ve TCP'de açık olmalı.`);
    else if (zone.serial !== null && server.serial !== zone.serial) add("warn", `${server.name} farklı bir sürüm yayınlıyor (${server.serial}, bu sunucuda ${zone.serial}).`);
  }
  if (zone.servers.length === 1) add("warn", "Tek DNS sunucusu var. O kapanırsa site, e-posta ve bütün alt alan adları birlikte ulaşılamaz olur. İkincil DNS ekleyin.");
  if (found.length === 0) add("ok", "Üst bölge, bu bölgenin NS kayıtları ve yetkili sunucular birbiriyle uyumlu.");
  return found;
}

function Health({ zone, reload }: { zone: DnsZone; reload: () => Promise<void> }) {
  const mark = (value: boolean | null) => (value === null ? "Kontrol edilemedi" : value ? "Var" : "Yok");
  return (
    <>
      {findings(zone).map((item) => <Note key={item.text} tone={item.tone}>{item.text}</Note>)}
      <Panel>
        <PanelHead title="Yetkili sunucular" note={zone.serial === null ? undefined : `Bölge sürümü ${zone.serial}`} actions={<Button size="sm" onClick={() => void reload()}>Yeniden ölç</Button>} />
        <PanelBody flush>
          <table className="sp-table sp-table--stack">
            <thead><tr><th>Sunucu</th><th>IP</th><th>Firmada yazılı</th><th>Bölgede yazılı</th><th>Sürüm</th></tr></thead>
            <tbody>
              {zone.servers.map((server) => (
                <tr key={server.name}>
                  <td className="sp-mono" style={{ overflowWrap: "anywhere" }}>{server.name}</td>
                  <td data-label="IP" className="sp-mono">{server.ip ?? "Çözülmüyor"}</td>
                  <td data-label="Firmada yazılı">{mark(server.delegated)}</td>
                  <td data-label="Bölgede yazılı">{mark(server.published)}</td>
                  <td data-label="Sürüm">{!server.ip ? <Badge>Kontrol edilemedi</Badge> : server.serial === null ? <Badge tone="err">Yanıt yok</Badge> : <Badge tone={server.serial === zone.serial ? "ok" : "warn"}>{server.serial}</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </PanelBody>
      </Panel>
    </>
  );
}
