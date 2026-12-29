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
  const [loadError, setLoadError] = useState<string | null>(null);
  // Ayrı durur: liste yeniden okununca başarısız işlemin nedeni silinmesin.
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDomains((await api.recoverableDomains()).domains);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const archiveOf = (domain: RecoverableDomain) => chosen[domain.domain_name] ?? domain.backups[0].name;

  const chosenBackup = target?.backups.find((backup) => backup.name === archiveOf(target));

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
      {(domains.length > 0 || error || loadError) && (
        <Panel>
          <PanelHead
            title="Panelde olmayan alan adları"
            note="silinmiş veya başka sunucudan taşınmış yedekler"
          />
          <PanelBody flush={domains.length > 0 && !error && !loadError}>
            {(error || loadError) && (
              <div role="alert">
                <Note tone="err">
                  {error ?? `Yedekler okunamadı: ${loadError}`}
                  {!error && (
                    <div style={{ marginTop: 10 }}>
                      <Button size="sm" onClick={load}>
                        Yeniden dene
                      </Button>
                    </div>
                  )}
                </Note>
              </div>
            )}
            {domains.length > 0 && (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Alan adı</th>
                      <th>Yedek</th>
                    </tr>
                  </thead>
                  <tbody>
                    {domains.map((domain) => (
                      <tr key={domain.domain_name}>
                        <td data-label="Alan adı">{domain.domain_name}</td>
                        <td data-label="Yedek">
                          <div className="sp-row">
                            <select
                              className="sp-input"
                              style={{ flex: "1 1 200px", minWidth: 0, maxWidth: 320 }}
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
                            <Button size="sm" variant="secondary" onClick={() => setTarget(domain)}>
                              <ArrowUturnLeftIcon aria-hidden="true" />
                              Yeniden aç
                            </Button>
                          </div>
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
        title="Alan adını yedekten aç"
        description={
          target
            ? `${target.domain_name}, ${formatDateTime(chosenBackup?.created_at ?? null)} tarihli yedekten dosyaları, veritabanları, posta ve FTP hesapları, DNS kayıtları ve SSL sertifikasıyla yeniden kurulacak. Müşteri girişi bu yedekte yoktur; ardından “Panel hesapları ve ayarları” yedeğinden geri yükleyin veya yeniden açın. Büyük sitelerde dakikalar sürebilir.`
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
