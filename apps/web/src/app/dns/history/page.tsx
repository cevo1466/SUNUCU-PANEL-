"use client";

import { useCallback, useEffect, useState } from "react";
import { ClockIcon } from "@heroicons/react/24/outline";
import { dnsChanges, recordValue, type DnsChange, type DnsChangeRequest, type DnsHistoryEntry } from "@/lib/dns";
import { formatDateTime } from "@/lib/format";
import { errorText } from "@/components/features/docker/shared";
import { ChangeDialog } from "@/components/features/dns/changes";
import { DnsDomainPage } from "@/components/features/dns/DomainPage";
import { EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const PAGE = 50;

export default function DnsHistoryPage() {
  return <DnsDomainPage title="DNS geçmişi">{(domain) => <History key={domain.id} domainId={domain.id} />}</DnsDomainPage>;
}

function line({ before, after }: DnsChange) {
  const record = (after ?? before)!;
  const label = `${record.record_type} ${record.name}`;
  if (!before) return `Eklendi: ${label}, ${recordValue(record)}`;
  if (!after) return `Silindi: ${label}, ${recordValue(record)}`;
  const parts = [
    recordValue(before) !== recordValue(after) && `${recordValue(before)} yerine ${recordValue(after)}`,
    before.ttl !== after.ttl && `TTL ${before.ttl} yerine ${after.ttl}`,
    before.name !== after.name && `adı ${before.name} idi`,
    before.proxied !== after.proxied && `Cloudflare proxy ${after.proxied ? "açıldı" : "kapandı"}`,
  ].filter(Boolean);
  return `Değişti: ${label}, ${parts.join(", ")}`;
}

function History({ domainId }: { domainId: number }) {
  const [entries, setEntries] = useState<DnsHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [undo, setUndo] = useState<DnsChangeRequest | null>(null);

  const load = useCallback(async (before?: number) => {
    try {
      const found = (await dnsChanges.history(domainId, before)).entries;
      setEntries((old) => (before ? [...(old ?? []), ...found] : found));
      setMore(found.length === PAGE);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [domainId]);
  useEffect(() => void load(), [load]);

  return (
    <Panel>
      <PanelHead title="Kayıt değişiklikleri" />
      <PanelBody flush>
        {error && <div role="alert" style={{ padding: 14 }}><Note tone="err">{error}</Note></div>}
        {!entries && !error && <LoadingRow label="Geçmiş okunuyor" />}
        {entries?.length === 0 && <EmptyState icon={ClockIcon} title="Henüz değişiklik yok" text="Geçmiş v2.2.0 ile başlar. Bundan sonraki her ekleme, düzenleme ve silme burada görünür." />}
        {entries && entries.length > 0 && (
          <table className="sp-table sp-table--stack">
            <thead><tr><th style={{ width: 170 }}>Zaman</th><th>Değişiklik</th><th className="sp-cell-actions">İşlem</th></tr></thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatDateTime(entry.at)}</td>
                  <td style={{ overflowWrap: "anywhere" }}>
                    {entry.changes.slice(0, 5).map((change, index) => <div key={index}>{line(change)}</div>)}
                    {entry.changes.length > 5 && <div className="sp-hint">ve {entry.changes.length - 5} kayıt daha</div>}
                  </td>
                  <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => setUndo({ kind: "undo", id: entry.id })}>Geri al</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {more && <div style={{ padding: 14 }}><Button size="sm" onClick={() => void load(entries!.at(-1)!.id)}>Daha eskileri göster</Button></div>}
      </PanelBody>
      {undo && <ChangeDialog domainId={domainId} title="Değişikliği geri al" change={undo} onClose={() => setUndo(null)} onDone={() => load()} />}
    </Panel>
  );
}
