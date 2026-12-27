"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUturnLeftIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type RecoverableDomain, type RestoreResult } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { useShell } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Note } from "@/components/ui/Bits";
import { RestoreOutcome } from "@/components/features/RestoreOutcome";

/** Yedeği duran ama panelde olmayan domainler. Böyle bir yedek yoksa hiçbir şey göstermez. */
export function RecoverDomains() {
  const router = useRouter();
  const { reloadDomains } = useShell();
  const [domains, setDomains] = useState<RecoverableDomain[]>([]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [target, setTarget] = useState<RecoverableDomain | null>(null);
  const [outcome, setOutcome] = useState<(RestoreResult & { domain_id: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDomains((await api.recoverableDomains()).domains);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const archiveOf = (domain: RecoverableDomain) => chosen[domain.domain_name] ?? domain.backups[0].name;

  async function recover() {
    if (!target) return;
    try {
      setOutcome(await api.recoverDomain(target.domain_name, archiveOf(target)));
      setError(null);
    } catch (err) {
      setError(
        `${target.domain_name} açılamadı: ${err instanceof ApiError ? err.message : "işlem tamamlanmadı."}`,
      );
    } finally {
      setTarget(null);
      await load();
    }
  }

  return (
    <>
      {(domains.length > 0 || error) && (
        <Panel>
          <PanelHead title="Panelde olmayan domainler" note="silinmiş veya başka sunucudan taşınmış yedekler" />
          <PanelBody flush={domains.length > 0 && !error}>
            {error && <Note tone="err">{error}</Note>}
            {domains.length > 0 && (
              <div className="sp-table-wrap">
                <table className="sp-table">
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Yedek</th>
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {domains.map((domain) => (
                      <tr key={domain.domain_name}>
                        <td>{domain.domain_name}</td>
                        <td>
                          <select
                            className="sp-input"
                            aria-label={`${domain.domain_name} yedeği`}
                            value={archiveOf(domain)}
                            onChange={(e) =>
                              setChosen((current) => ({ ...current, [domain.domain_name]: e.target.value }))
                            }
                          >
                            {domain.backups.map((backup) => (
                              <option key={backup.name} value={backup.name}>
                                {formatDateTime(backup.created_at)} · {formatBytes(backup.size_bytes)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="sp-cell-actions">
                          <Button size="sm" variant="secondary" onClick={() => setTarget(domain)}>
                            <ArrowUturnLeftIcon aria-hidden="true" />
                            Yeniden aç
                          </Button>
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

      <ConfirmDialog
        open={Boolean(target)}
        title="Domaini yedekten aç"
        description={
          target
            ? `${target.domain_name} dosyaları, veritabanları, posta ve FTP hesapları, DNS kayıtları ve SSL sertifikasıyla yeniden kurulacak. Müşteri girişi yedekte bulunmaz, sonradan yeniden açılır.`
            : ""
        }
        confirmLabel="Yeniden aç"
        destructive={false}
        onConfirm={recover}
        onClose={() => setTarget(null)}
      />

      <RestoreOutcome
        result={outcome}
        onClose={() => {
          if (!outcome) return;
          void reloadDomains();
          router.push(`/domains/${outcome.domain_id}`);
          setOutcome(null);
        }}
      />
    </>
  );
}
