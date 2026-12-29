"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { api } from "@/lib/api";
import { mailHealth, type HealthCheck, type HealthState } from "@/lib/mail-server";
import { errorText } from "@/components/features/docker/shared";
import { SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, LoadingRow, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const STATES: Record<HealthState, { label: string; tone: BadgeTone }> = {
  ok: { label: "Uygun", tone: "ok" },
  warn: { label: "Uyarı", tone: "warn" },
  err: { label: "Sorun var", tone: "err" },
  unknown: { label: "Kontrol edilemedi", tone: "neutral" },
};
const ORDER: HealthState[] = ["err", "warn", "unknown", "ok"];
const worst = (checks: HealthCheck[]) => ORDER.find((state) => checks.some((item) => item.state === state)) ?? "unknown";

export default function MailHealthPage() {
  const read = useCallback(async () => {
    const [server, { domains }] = await Promise.all([mailHealth.server(), api.listDomains()]);
    return { ...server, domains: domains.map(({ id, domain_name }) => ({ id, name: domain_name })) };
  }, []);
  const guard = useGuard(read, 300_000);
  return (
    <SecurityPage title="E-posta sağlığı" section={<Link href="/mail">E-posta</Link>} guard={guard}>
      {(data) => (
        <>
          <Panel>
            <PanelHead title="Sunucu" note={data.ip ?? undefined} />
            <PanelBody flush><Checks rows={data.checks} /></PanelBody>
          </Panel>
          <External ip={data.ip} />
          {data.domains.length === 0 ? <Panel><EmptyState title="Henüz alan adı yok" /></Panel> : data.domains.map((domain) => <Domain key={domain.id} {...domain} />)}
        </>
      )}
    </SecurityPage>
  );
}

function Checks({ rows }: { rows: HealthCheck[] }) {
  return (
    <div className="sp-table-wrap">
      <table className="sp-table sp-table--stack">
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td style={{ width: 230 }}><strong>{row.label}</strong></td>
              <td style={{ width: 150 }}><Badge tone={STATES[row.state].tone}>{STATES[row.state].label}</Badge></td>
              <td style={{ overflowWrap: "anywhere" }}>{row.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Ölçümü kullanıcı ister; sonuç sayfa açık kaldıkça durur. */
function useChecks(run: () => Promise<{ checks: HealthCheck[] }>) {
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      setChecks((await run()).checks);
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  }
  return { checks, error, busy, start };
}

function External({ ip }: { ip: string | null }) {
  const { checks, error, busy, start } = useChecks(mailHealth.external);
  return (
    <Panel>
      <PanelHead title="Dış denetimler" actions={<Button size="sm" loading={busy} onClick={() => void start()}>{checks ? "Yeniden denetle" : "Denetle"}</Button>} />
      {error && <PanelBody><Note tone="err">Kontrol edilemedi: {error}</Note></PanelBody>}
      {checks && <PanelBody flush><Checks rows={checks} /></PanelBody>}
      <PanelBody>
        Sunucunuzun IP adresi SpamCop ve PSBL listelerinde sorgulanır, 25 numaralı porttan dışarı çıkış denenir. Spamhaus ücretsiz sorguya ticari kullanımda izin vermez;{" "}
        <a href={`https://check.spamhaus.org/${ip ? `results/?query=${encodeURIComponent(ip)}` : ""}`} target="_blank" rel="noreferrer">adresinizi kendi sayfasında sorgulayın</a>.
      </PanelBody>
    </Panel>
  );
}

function Domain({ id, name }: { id: number; name: string }) {
  const run = useCallback(() => mailHealth.domain(id), [id]);
  const { checks, error, busy, start } = useChecks(run);
  const state = checks && worst(checks);
  return (
    <Panel>
      <PanelHead
        title={name}
        actions={
          <>
            {state && <Badge tone={STATES[state].tone}>{STATES[state].label}</Badge>}
            <Button size="sm" loading={busy} onClick={() => void start()}>{checks ? "Yeniden denetle" : "Denetle"}</Button>
          </>
        }
      />
      {error && <PanelBody><Note tone="err">Kontrol edilemedi: {error}</Note></PanelBody>}
      {busy && !checks && <LoadingRow label="DNS kayıtları ve sertifikalar okunuyor" />}
      {checks && <PanelBody flush><Checks rows={checks} /></PanelBody>}
      {checks && state !== "ok" && <PanelBody>Eksik kayıtları <Link href={`/domains/${id}?tab=mail`}>alan adının posta sekmesinden</Link> tamamlayabilirsiniz.</PanelBody>}
    </Panel>
  );
}
