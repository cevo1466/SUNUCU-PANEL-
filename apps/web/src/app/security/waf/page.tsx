"use client";

import { useState } from "react";
import { BugAntIcon } from "@heroicons/react/24/outline";
import { security, type WafEvent, type WafMode, type WafSite, type WafStatus } from "@/lib/security";
import { formatDateTime } from "@/lib/format";
import { FormModal, useAction } from "@/components/features/docker/shared";
import { SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, LoadingRow, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const MODES: Record<WafMode, { label: string; tone: BadgeTone; hint: string }> = {
  off: { label: "Kapalı", tone: "neutral", hint: "İstekler incelenmez." },
  monitor: { label: "İzliyor", tone: "info", hint: "Kurala takılan istekler yazılır, hiçbiri engellenmez." },
  block: { label: "Engelliyor", tone: "ok", hint: "Saldırıya benzeyen istek siteye ulaşmaz, ziyaretçi 403 görür." },
};

export default function WafPage() {
  const guard = useGuard(security.waf, 10_000);
  const act = useAction(guard.reload);
  const [editing, setEditing] = useState<WafSite | null>(null);
  const [event, setEvent] = useState<WafEvent | null>(null);
  const [removing, setRemoving] = useState(false);
  const [password, setPassword] = useState("");
  const install = () => act(security.installWaf, "Kurulum başladı", "Kurulum başlatılamadı", "Siteleriniz bu sırada açık kalır.");

  return (
    <SecurityPage
      title="WAF"
      guard={guard}
      actions={guard.data?.installed && <Button size="sm" onClick={() => setRemoving(true)}>WAF&apos;ı kaldır</Button>}
    >
      {(status) => (
        <>
          {!status.installed ? (
            <NotReady status={status} onInstall={install} />
          ) : (
            <>
              {status.outdated && status.job?.state !== "running" && (
                <Note tone="warn">
                  <div className="sp-row">
                    <span>Bu panel sürümüyle yeni kurallar geldi.</span>
                    <Button size="sm" onClick={install}>Kuralları güncelle</Button>
                  </div>
                </Note>
              )}
              {status.job?.state === "running" && <Note>Kurallar güncelleniyor. Siteler eski kurallarla açık kalır.</Note>}
              {status.job?.state === "failed" && <Note tone="err">Kurallar güncellenemedi, eskileri geçerli: {status.job.error}</Note>}
              <SiteTable status={status} onEdit={setEditing} />
              <EventTable events={status.events} onOpen={setEvent} />
            </>
          )}
          {editing && <SiteForm site={editing} onClose={() => setEditing(null)} reload={guard.reload} />}
          {event && (
            <EventDetail
              event={event}
              site={status.sites.find((site) => site.domain.toLowerCase() === event.domain)}
              onClose={() => setEvent(null)}
              reload={guard.reload}
            />
          )}
          {removing && (
            <FormModal
              title="WAF'ı kaldır"
              submitLabel="Kaldır"
              onClose={() => setRemoving(false)}
              onSubmit={async () => {
                await security.removeWaf(password);
                setPassword("");
                await guard.reload();
              }}
            >
              <Note tone="warn">Bütün sitelerde inceleme durur. Site ayarları saklanır; yeniden kurarsanız geri gelir.</Note>
              <Field label="Panel parolanız">
                <input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </FormModal>
          )}
        </>
      )}
    </SecurityPage>
  );
}

function NotReady({ status, onInstall }: { status: WafStatus; onInstall: () => void }) {
  return (
    <Panel>
      {status.job?.state === "running" ? (
        <LoadingRow label="WAF hazırlanıyor; birkaç dakika sürebilir. Siteleriniz açık kalır" />
      ) : (
        <>
          {status.job?.state === "failed" && <div style={{ padding: 14 }} role="alert"><Note tone="err">Kurulamadı: {status.job.error}</Note></div>}
          <EmptyState
            icon={BugAntIcon}
            title={status.enabled ? "WAF kurulu olmalı ama Nginx'te bulunamadı" : "WAF kurulu değil"}
            text="ModSecurity ve OWASP kuralları, sitelere gelen istekleri SQL enjeksiyonu ve XSS gibi saldırılara karşı inceler. Kurulum hiçbir sitede incelemeyi açmaz; siteleri sonra tek tek seçersiniz."
            action={<Button variant="primary" onClick={onInstall}>WAF&apos;ı kur</Button>}
          />
        </>
      )}
    </Panel>
  );
}

function SiteTable({ status, onEdit }: { status: WafStatus; onEdit: (site: WafSite) => void }) {
  return (
    <Panel>
      <PanelHead title="Siteler" note={status.crs ? `OWASP CRS ${status.crs}` : undefined} />
      <PanelBody flush>
        {status.sites.length === 0 ? (
          <EmptyState title="Henüz alan adı yok" />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Durum</th>
                  <th>Takılan istek</th>
                  <th>İstisna</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {status.sites.map((site) => (
                  <tr key={site.domain}>
                    <td><strong>{site.domain}</strong></td>
                    <td data-label="Durum"><Badge tone={MODES[site.mode].tone}>{MODES[site.mode].label}</Badge></td>
                    <td data-label="Takılan istek">{site.mode === "off" ? "-" : site.caught}</td>
                    <td data-label="İstisna">{site.exceptions.length || "-"}</td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" onClick={() => onEdit(site)}>Ayarla</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

function EventTable({ events, onOpen }: { events: WafEvent[]; onOpen: (event: WafEvent) => void }) {
  return (
    <Panel>
      <PanelHead title="Kurala takılan istekler" note={events.length ? `Son ${events.length}` : undefined} />
      <PanelBody flush>
        {events.length === 0 ? (
          <EmptyState title="Kurala takılan istek yok" text="İzleme veya engelleme açık olan sitelerin istekleri burada görünür." />
        ) : (
          <div className="sp-table-wrap" style={{ maxHeight: 620, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Zaman</th>
                  <th>Site</th>
                  <th>Adres</th>
                  <th>Neden</th>
                  <th>İstek</th>
                  <th>Sonuç</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{event.at ? formatDateTime(event.at) : "-"}</td>
                    <td data-label="Site">{event.domain}</td>
                    <td data-label="Adres" className="sp-mono">{event.address}</td>
                    <td data-label="Neden">{event.rules[0].kind}</td>
                    <td data-label="İstek" className="sp-mono" style={{ overflowWrap: "anywhere" }}>{event.method} {event.path}</td>
                    <td data-label="Sonuç"><Badge tone={event.blocked ? "err" : "info"}>{event.blocked ? "Engellendi" : "Geçti"}</Badge></td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" onClick={() => onOpen(event)}>İncele</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

function SiteForm({ site, onClose, reload }: { site: WafSite; onClose: () => void; reload: () => Promise<void> }) {
  const [mode, setMode] = useState(site.mode);
  const [exceptions, setExceptions] = useState(site.exceptions);
  const [rule, setRule] = useState("");
  const [path, setPath] = useState("");
  const act = useAction(reload);
  return (
    <FormModal
      title={`${site.domain} için WAF`}
      submitLabel="Kaydet"
      onClose={onClose}
      onSubmit={async () => {
        // Eklemeye basmadan yazılmış istisna sessizce kaybolmasın.
        const typed = rule.trim() ? [{ rule: rule.trim(), path: path.trim() }] : [];
        await security.saveWafSite(site.domain, { mode, exceptions: [...exceptions, ...typed] });
        await reload();
      }}
    >
      {(Object.keys(MODES) as WafMode[]).map((key) => (
        <label className="sp-check" key={key}>
          <input type="radio" name="waf-mode" checked={mode === key} onChange={() => setMode(key)} />
          <span>
            <strong>{MODES[key].label}</strong>
            <br />
            {MODES[key].hint}
          </span>
        </label>
      ))}
      {mode === "block" && site.mode === "off" && (
        <Note tone="warn">Önce birkaç gün İzliyor kipinde bırakın. Kurallar bazı formları ve eklentileri saldırı sanabilir; doğrudan engellerseniz gerçek ziyaretçi 403 görebilir.</Note>
      )}
      <Field label="Kapatılan kurallar" hint="Yol boşsa kural bütün sitede kapanır. Mümkünse yalnız sorun çıkan yolu yazın.">
        <div className="sp-stack" style={{ gap: 8 }}>
          {exceptions.map((item, index) => (
            <div className="sp-row" key={`${item.rule}-${item.path}`}>
              <span className="sp-mono" style={{ flex: 1, overflowWrap: "anywhere" }}>{item.rule} {item.path || "bütün site"}</span>
              <Button size="sm" variant="ghost" onClick={() => setExceptions(exceptions.filter((_, at) => at !== index))}>Kaldır</Button>
            </div>
          ))}
          <div className="sp-row">
            <input className="sp-input sp-mono" style={{ flex: "1 1 90px", width: 90 }} aria-label="Kural numarası" placeholder="942100" inputMode="numeric" value={rule} onChange={(event) => setRule(event.target.value)} />
            <input className="sp-input sp-mono" style={{ flex: "3 1 140px", width: 140 }} aria-label="Yol" placeholder="/iletisim" value={path} onChange={(event) => setPath(event.target.value)} />
          </div>
        </div>
      </Field>
      {site.undo && (
        <div>
          <Button size="sm" onClick={() => { onClose(); void act(() => security.undoWafSite(site.domain), "Önceki ayara dönüldü", "Dönülemedi", site.domain); }}>
            Önceki ayara dön
          </Button>
        </div>
      )}
    </FormModal>
  );
}

function EventDetail({ event, site, onClose, reload }: { event: WafEvent; site?: WafSite; onClose: () => void; reload: () => Promise<void> }) {
  const known = (rule: string) => site?.exceptions.some((item) => item.rule === rule && (!item.path || event.path.startsWith(item.path)));
  const candidates = event.rules.filter((rule, index, all) => !known(rule.id) && all.findIndex((other) => other.id === rule.id) === index);
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <FormModal
      title="Kurala takılan istek"
      submitLabel="Seçilenleri bu yolda kapat"
      onClose={onClose}
      onSubmit={async () => {
        if (!site) throw new Error("Bu istek paneldeki bir siteye ait değil.");
        if (chosen.length === 0) throw new Error("Kapatılacak kuralı seçin.");
        await security.saveWafSite(site.domain, { mode: site.mode, exceptions: [...site.exceptions, ...chosen.map((rule) => ({ rule, path: event.path }))] });
        await reload();
      }}
    >
      <p style={{ overflowWrap: "anywhere" }}>
        <span className="sp-mono">{event.address}</span> adresinden <strong>{event.domain}</strong> sitesine{" "}
        <span className="sp-mono">{event.method} {event.path}</span>. {event.blocked ? "İstek engellendi." : "İstek siteye geçti."}
      </p>
      {event.rules.map((rule, index) => (
        <label className="sp-check" key={`${rule.id}-${index}`}>
          <input
            type="checkbox"
            disabled={!candidates.includes(rule)}
            checked={chosen.includes(rule.id)}
            onChange={(e) => setChosen(e.target.checked ? [...chosen, rule.id] : chosen.filter((id) => id !== rule.id))}
          />
          <span style={{ overflowWrap: "anywhere" }}>
            <strong>{rule.kind}</strong> (kural {rule.id}){known(rule.id) && ", artık kapalı"}
            <br />
            {rule.message}
            {rule.match && <><br /><span className="sp-mono sp-hint">{rule.match}</span></>}
          </span>
        </label>
      ))}
      <Note>Bu istek size ya da bir müşterinize aitse kural yanılmıştır: yalnız bu yolda kapatın. Tanımıyorsanız olduğu gibi bırakın.</Note>
    </FormModal>
  );
}
