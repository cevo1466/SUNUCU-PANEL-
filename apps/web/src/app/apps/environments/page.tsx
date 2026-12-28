"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { api, type AccountRuntime } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { AppShell, PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { accountCommand } from "@/components/features/apps/Environment";
import { AccessNotice } from "@/components/features/apps/shared";
import { ListError, usePolled } from "@/components/features/docker/shared";

const STATES: Record<AccountRuntime["state"], { label: string; tone: "ok" | "neutral" | "err" }> = {
  on: { label: "Açık", tone: "ok" },
  off: { label: "Kapalı", tone: "neutral" },
  unreachable: { label: "Yanıt vermiyor", tone: "err" },
};

function Disk({ account }: { account: AccountRuntime }) {
  const { disk } = account;
  if (!disk) return <>—</>;
  const note = {
    enforced: disk.limit_mb ? `Çekirdek ${formatBytes(disk.limit_mb * 1024 * 1024)} sınırını uyguluyor` : "Pakette disk sınırı yok",
    off: "Yalnız ölçülüyor: dosya sisteminde proje kotası kapalı",
    error: `Sınır konamadı: ${disk.error ?? "bilinmeyen hata"}`,
  };
  return (
    <>
      {disk.bytes === null ? "Kontrol edilemedi" : formatBytes(disk.bytes)}
      <div className="sp-hint">{disk.quota ? note[disk.quota] : "İlk denetim birkaç dakika içinde yapılır"}</div>
    </>
  );
}

export default function EnvironmentsPage() {
  const read = useCallback(() => api.accountRuntimes(), []);
  const { data, error } = usePolled(read, 15_000);
  const [help, setHelp] = useState<AccountRuntime | null>(null);

  return (
    <AppShell>
      <PageHeader title="Çalışma ortamları" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
      {data && !data.module_enabled ? (
        <AccessNotice denied={false} />
      ) : (
        <Panel>
          <PanelHead title="Müşteriler" note="Ayrı ortamda müşterinin kendi Linux kullanıcısı, Docker'ı ve disk sınırı olur" />
          <ListError error={error} />
          <PanelBody flush>
            {!data ? (
              !error && <LoadingRow label="Ortamlar okunuyor" />
            ) : data.accounts.length === 0 ? (
              <EmptyState title="Henüz müşteri yok" text="Yöneticinin uygulamaları ortak ortamda çalışır." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Müşteri</th>
                      <th>Ayrı ortam</th>
                      <th>Uygulamalar</th>
                      <th>Ortamın diski</th>
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.accounts.map((account) => (
                      <tr key={account.id}>
                        <td>
                          <strong>{account.username}</strong>
                          <div className="sp-hint">Hesap no {account.id}</div>
                        </td>
                        <td data-label="Ayrı ortam">
                          <Badge tone={STATES[account.state].tone}>{STATES[account.state].label}</Badge>
                        </td>
                        <td data-label="Uygulamalar">
                          {account.apps === 0 ? "Yok" : `${account.isolated} ayrı, ${account.apps - account.isolated} ortak`}
                        </td>
                        <td data-label="Ortamın diski">
                          <Disk account={account} />
                        </td>
                        <td className="sp-cell-actions">
                          {account.state !== "on" && (
                            <Button size="sm" variant="ghost" aria-label={`${account.username} için ayrı ortam nasıl açılır`} onClick={() => setHelp(account)}>
                              Nasıl açılır?
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>
      )}
      <Modal open={help !== null} onClose={() => setHelp(null)} title="Ayrı ortamı açma">
        {help && (
          <div className="sp-stack">
            <p>Ortam yeni bir Linux kullanıcısı ve Docker servisi kurduğu için sunucuda root ile açılır. Bu komutu sunucuda çalıştırın:</p>
            <pre className="sp-mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{accountCommand(help.id)}</pre>
            <p>
              {help.username} hesabının yeni uygulamaları bundan sonra kendi ortamında kurulur. Var olan uygulamalar yerinde kalır; her birini kendi Ayarlar
              sekmesinden taşırsınız.
            </p>
            <Note>Her ayrı ortam, uygulamalardan bağımsız olarak sunucuda ek bellek kullanır.</Note>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
