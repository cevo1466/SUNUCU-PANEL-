"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowPathIcon, ClipboardDocumentListIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type AuditEvent, type AuditOutcome } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { PageHeader, ToolsCrumb } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelFoot } from "@/components/ui/Panel";
import { Badge, EmptyState, LoadingRow, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/Toast";
import { TabPanel, Tabs, type TabDef } from "@/components/ui/Tabs";

type View = "all" | "change" | "auth" | "problems";

const VIEWS: TabDef<View>[] = [
  { id: "all", label: "Tümü" },
  { id: "change", label: "Değişiklikler" },
  { id: "auth", label: "Girişler" },
  { id: "problems", label: "Sorunlar" },
];

const OUTCOMES: Record<AuditOutcome, { tone: BadgeTone; label: string }> = {
  ok: { tone: "ok", label: "Başarılı" },
  denied: { tone: "warn", label: "Reddedildi" },
  error: { tone: "err", label: "Tamamlanmadı" },
};

export default function AuditPage() {
  const toast = useToast();
  const [view, setView] = useState<View>("all");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  // Sekme hızla değişince geç gelen eski yanıt yeni listeyi ezmesin.
  const latest = useRef(0);

  const load = useCallback(async (target: View, before?: number) => {
    const ticket = ++latest.current;
    setBusy(true);
    try {
      const page = await api.audit({
        kind: target === "change" || target === "auth" ? target : undefined,
        problems: target === "problems",
        before,
      });
      if (ticket !== latest.current) return;
      setEvents((current) => (before && current ? [...current, ...page.events] : page.events));
      setHasMore(page.has_more);
      setError(null);
    } catch (err) {
      if (ticket !== latest.current) return;
      const message = err instanceof ApiError ? err.message : "Panele ulaşılamadı.";
      setDenied(err instanceof ApiError && err.status === 403);
      // Düğme listenin altında; üstteki not o sırada görünmüyor olabilir.
      if (before) toast.error("Eski kayıtlar okunamadı", message);
      else setError(message);
    } finally {
      if (ticket === latest.current) setBusy(false);
    }
  }, [toast]);

  useEffect(() => {
    setEvents(null);
    setError(null);
    void load(view);
  }, [load, view]);

  if (denied) {
    return (
      <>
        <PageHeader title="İşlem geçmişi" breadcrumb={ToolsCrumb} />
        <Panel>
          <EmptyState
            icon={LockClosedIcon}
            title="Bu sayfa yalnız yöneticiye açık"
            text="Kendi giriş kayıtlarınızı Hesap güvenliği sayfasında görebilirsiniz."
          />
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="İşlem geçmişi"
        breadcrumb={ToolsCrumb}
        actions={
          <Button size="sm" onClick={() => load(view)} loading={busy}>
            <ArrowPathIcon aria-hidden="true" />
            Yenile
          </Button>
        }
      />
      <div className="sp-stack">
        <Tabs tabs={VIEWS} active={view} onChange={setView} label="Kayıt türü" />
        <TabPanel id={view} active>
          <div className="sp-stack">
            {error && (
              <div role="alert">
                <Note tone="err">İşlem geçmişi okunamadı: {error}</Note>
              </div>
            )}
            <Panel>
              <PanelBody flush>
                {!events ? (
                  !error && <LoadingRow label="Kayıtlar okunuyor" />
                ) : events.length === 0 ? (
                  <EmptyState
                    icon={ClipboardDocumentListIcon}
                    title={view === "problems" ? "Sorunlu işlem yok" : "Henüz kayıt yok"}
                    text="Panelde yapılan değişiklikler ve girişler 180 gün saklanır."
                  />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Zaman</th>
                          <th>İşlem</th>
                          <th>Hedef</th>
                          <th>Kullanıcı</th>
                          <th>IP adresi</th>
                          <th>Sonuç</th>
                        </tr>
                      </thead>
                      <tbody>
                        {events.map((event) => (
                          <tr key={event.id}>
                            <td data-label="Zaman" style={{ whiteSpace: "nowrap" }}>{formatDateTime(event.created_at)}</td>
                            <td data-label="İşlem">
                              <strong>{event.label}</strong>
                            </td>
                            <td data-label="Hedef" className="sp-mono">{event.target ?? "—"}</td>
                            <td data-label="Kullanıcı">{event.actor}</td>
                            <td data-label="IP adresi" className="sp-mono">{event.ip ?? "Sunucu"}</td>
                            <td data-label="Sonuç">
                              <Badge tone={OUTCOMES[event.outcome].tone}>{OUTCOMES[event.outcome].label}</Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
              {hasMore && events && (
                <PanelFoot>
                  <Button size="sm" onClick={() => load(view, events[events.length - 1].id)} loading={busy}>
                    Daha eski kayıtlar
                  </Button>
                </PanelFoot>
              )}
            </Panel>
          </div>
        </TabPanel>
      </div>
    </>
  );
}
