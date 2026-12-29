"use client";

import { useCallback, useState } from "react";
import { api } from "@/lib/api";
import { backups, type AccountSite } from "@/lib/backups";
import { formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

/** Bir müşterinin bütün sitelerini birlikte yedekler veya seçilen ana döndürür. */
export function AccountBackups({ onStarted }: { onStarted: () => Promise<void> }) {
  const data = useResource(useCallback(() => api.customers(), []));
  const [user, setUser] = useState<number | null>(null);
  const [before, setBefore] = useState("");
  const [plan, setPlan] = useState<AccountSite[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const account = data.data?.customers.find((item) => item.id === user);
  const moment = before ? new Date(before).toISOString() : undefined;
  const ready = plan?.filter((site) => site.archive) ?? [];
  return (
    <Panel>
      <PanelHead title="Müşteri hesabı" note="Hesabın bütün siteleri tek işte" />
      <PanelBody>
        <Loaded resource={data} bare>
          {({ customers }) => customers.length === 0 ? <p>Henüz müşteri hesabı yok.</p> : (
            <div className="sp-stack">
              <div className="sp-form-grid">
                <Field label="Hesap"><select className="sp-input" value={user ?? ""} onChange={(event) => { setUser(event.target.value ? Number(event.target.value) : null); setPlan(null); }}><option value="">Hesap seçin</option>{customers.map((item) => <option key={item.id} value={item.id} translate="no">{item.username} ({item.email})</option>)}</select></Field>
                <Field label="Şu andan önceki yedek" hint="Boş bırakılırsa her sitenin en yeni yedeği kullanılır."><input className="sp-input" type="datetime-local" value={before} onChange={(event) => { setBefore(event.target.value); setPlan(null); }} /></Field>
              </div>
              {error && <div role="alert"><Note tone="err">{error}</Note></div>}
              <div className="sp-row">
                <Button variant="primary" disabled={!account || busy !== null} loading={busy === "backup"} onClick={() => void run(() => backups.accountBackup(account!.id), "Hesap yedeği başladı", "backup").then((done) => { if (done) void onStarted(); })}>Hesabı yedekle</Button>
                <Button disabled={!account || busy !== null} loading={busy === "plan"} onClick={() => void run(() => backups.accountPlan(account!.id, moment), undefined, "plan").then((value) => value && setPlan(value.sites))}>Geri yüklenecekleri göster</Button>
              </div>
              {plan && (plan.length === 0 ? <Note>Bu hesabın sitesi veya yedeği bulunamadı.</Note> : (
                <div className="sp-stack">
                  <ul className="sp-rule-list">
                    {plan.map((site) => <li className="sp-rule" key={site.domain_name}><div className="sp-rule-text"><strong translate="no">{site.domain_name}</strong><div className="sp-hint">{site.archive ? `${formatDateTime(site.created_at)} yedeği${site.domain_id === null ? "; panelde yok, yeniden açılacak" : ""}` : "Bu tarihe uygun yedek yok, dokunulmaz"}</div></div></li>)}
                  </ul>
                  <div><Button variant="danger" disabled={ready.length === 0 || busy !== null} onClick={() => setConfirming(true)}>{ready.length} siteyi geri yükle</Button></div>
                </div>
              ))}
            </div>
          )}
        </Loaded>
      </PanelBody>
      {account && <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} title="Hesap geri yüklensin mi?" confirmLabel="Hesabı geri yükle" confirmPhrase={account.email}
        description={<><span translate="no">{account.username}</span> hesabının {ready.length} sitesi dosyaları, veritabanları ve ayarlarıyla yedekteki hâline döner. Yayındaki her sitenin bugünkü hâli önce yedeklenir; yedeklenemeyen siteye dokunulmaz.</>}
        onConfirm={async () => { if (await run(() => backups.accountRestore(account.id, account.email, moment), "Hesap geri yüklemesi başladı", "restore")) { setPlan(null); await onStarted(); } }} />}
    </Panel>
  );
}
