"use client";

import { useState } from "react";
import { security, type AccessPolicy, type AccessStatus } from "@/lib/security";
import { countryName } from "@/lib/countries";
import { formatDateTime } from "@/lib/format";
import { errorText, FormModal, useAction } from "@/components/features/docker/shared";
import { CountryPicker, GeoCredit } from "@/components/features/security/CountryPicker";
import { PasswordField, seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

/** Kural düzenlenen yer: bir site veya panel girişi. */
type Target = { domain: string | null; policy: AccessPolicy | null };
const EMPTY: AccessPolicy = { countries: "any", codes: [], allow: [], deny: [] };

function summary(policy: AccessPolicy | null): string {
  if (!policy) return "Herkese açık";
  const names = policy.codes.map(countryName).join(", ");
  const parts = {
    any: "Herkese açık",
    only: policy.codes.length ? `Yalnız ${names}` : "Yalnız yazılı adresler",
    except: `${names} dışında herkese açık`,
  };
  return [
    parts[policy.countries],
    policy.allow.length > 0 && policy.countries !== "any" && policy.codes.length > 0 && `${policy.allow.length} adrese ayrıca izin var`,
    policy.deny.length > 0 && `${policy.deny.length} adres engelli`,
  ].filter(Boolean).join("; ");
}

export default function AccessPage() {
  const guard = useGuard(security.access, seconds(30));
  const stats = useGuard(security.accessStats, seconds(30));
  const act = useAction(guard.reload);
  const [target, setTarget] = useState<Target | null>(null);
  const refused = stats.data?.sites ?? {};

  return (
    <SecurityPage title="Erişim kuralları" guard={guard}>
      {(status) => (
        <>
          <GeoData status={status} onUpdate={() => act(security.updateCountries, "Ülke verisi indirildi", "Ülke verisi indirilemedi", "Artık ülke seçebilirsiniz.")} />
          <Panel>
            <PanelHead title="Panel girişi" actions={<Button size="sm" onClick={() => setTarget({ domain: null, policy: status.panel })}>Ayarla</Button>} />
            <PanelBody>
              <p>{summary(status.panel)}</p>
              <p className="sp-hint">Yönetici, bayi ve müşteri girişlerine uygulanır. Açık oturumlar ve webmail etkilenmez.</p>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHead title="Siteler" note={stats.data?.since ? `Sayım ${formatDateTime(stats.data.since)} tarihinden beri` : undefined} />
            <PanelBody flush>
              {status.sites.length === 0 ? (
                <EmptyState title="Henüz alan adı yok" />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Site</th>
                        <th>Kimler girebilir</th>
                        <th>Geri çevrilen</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {status.sites.map((site) => (
                        <tr key={site.domain}>
                          <td><strong>{site.domain}</strong></td>
                          <td data-label="Kimler girebilir">{summary(site.policy)}</td>
                          <td data-label="Geri çevrilen">{refused[site.domain] ?? (site.policy ? 0 : "-")}</td>
                          <td className="sp-cell-actions">
                            <Button size="sm" variant="ghost" onClick={() => setTarget(site)}>Ayarla</Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>
          {stats.data && stats.data.top.length > 0 && (
            <Panel>
              <PanelHead title="En çok geri çevrilen adresler" />
              <PanelBody flush>
                <div className="sp-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Adres</th>
                        <th>Ülke</th>
                        <th>Site</th>
                        <th>İstek</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.data.top.map((row) => (
                        <tr key={`${row.domain} ${row.ip}`}>
                          <td className="sp-mono">{row.ip}</td>
                          <td data-label="Ülke">{row.country ? countryName(row.country) : "Bilinmiyor"}</td>
                          <td data-label="Site">{row.domain}</td>
                          <td data-label="İstek">{row.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </PanelBody>
            </Panel>
          )}
          <p className="sp-hint">FTP ve posta kutusu portlarını ülkeye göre sınırlamak için Güvenlik duvarı sayfasında ilgili portu seçin.</p>
          <GeoCredit />
          {target && <PolicyForm target={target} hasData={status.geo !== null} onClose={() => setTarget(null)} reload={guard.reload} />}
        </>
      )}
    </SecurityPage>
  );
}

function GeoData({ status, onUpdate }: { status: AccessStatus; onUpdate: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const update = async () => {
    setBusy(true);
    await onUpdate();
    setBusy(false);
  };
  return (
    <Note tone={status.geo ? undefined : "warn"}>
      <div className="sp-row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <span>
          {status.geo
            ? `Ülke verisi ${formatDateTime(new Date(status.geo.at * 1000).toISOString())} tarihinde yüklendi. Ülke kuralı varken ayda bir kendiliğinden yenilenir.`
            : "Ülke seçebilmek için ülke verisi gerekir (DB-IP, ücretsiz, yaklaşık 15 MB). IP adresi kuralları onsuz da çalışır."}
        </span>
        <Button size="sm" disabled={busy} onClick={() => void update()}>{busy ? "İndiriliyor" : status.geo ? "Şimdi yenile" : "Ülke verisini indir"}</Button>
      </div>
    </Note>
  );
}

const lines = (text: string) => text.split(/[\s,]+/).filter(Boolean);

function PolicyForm({ target, hasData, onClose, reload }: { target: Target; hasData: boolean; onClose: () => void; reload: () => Promise<void> }) {
  const start = target.policy ?? EMPTY;
  const [countries, setCountries] = useState(start.countries);
  const [codes, setCodes] = useState(start.codes);
  const [allow, setAllow] = useState(start.allow.join("\n"));
  const [deny, setDeny] = useState(start.deny.join("\n"));
  const [password, setPassword] = useState("");
  const [ip, setIp] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const policy: AccessPolicy = { countries, codes: countries === "any" ? [] : codes, allow: lines(allow), deny: lines(deny) };
  const open = countries === "any" && policy.deny.length === 0;

  async function ask() {
    try {
      const { allowed, country } = await security.testAccess(policy, ip.trim());
      setAnswer(`${ip.trim()} (${country ? countryName(country) : "ülkesi bilinmiyor"}): ${allowed ? "girebilir" : "geri çevrilir"}`);
    } catch (err) {
      setAnswer(errorText(err));
    }
  }

  return (
    <FormModal
      title={target.domain ? `${target.domain} için erişim` : "Panel girişi için erişim"}
      submitLabel="Kaydet"
      onClose={onClose}
      onSubmit={async () => {
        await (target.domain ? security.saveSiteAccess(target.domain, open ? null : policy) : security.savePanelAccess(open ? null : policy, password));
        await reload();
      }}
    >
      <Field label="Kimler girebilir">
        <select className="sp-select" value={countries} onChange={(event) => setCountries(event.target.value as AccessPolicy["countries"])}>
          <option value="any">Herkes</option>
          <option value="only">Yalnız seçilenler</option>
          <option value="except">Seçilen ülkeler dışında herkes</option>
        </select>
      </Field>
      {countries !== "any" &&
        (hasData ? (
          <CountryPicker label={countries === "only" ? "İzin verilen ülkeler" : "Kapatılan ülkeler"} value={codes} onChange={setCodes} />
        ) : (
          <Note>Ülke seçmek için önce bu sayfadan ülke verisini indirin.</Note>
        ))}
      {countries !== "any" && (
        <Field label="Her durumda izin verilen adresler" hint="Her satıra bir IP adresi veya 203.0.113.0/24 gibi bir aralık">
          <textarea className="sp-input sp-mono" rows={3} style={{ height: "auto" }} value={allow} onChange={(event) => setAllow(event.target.value)} />
        </Field>
      )}
      <Field label="Engellenen adresler" hint="Yalnız burası için geçerlidir. Bütün sunucuda engellemek için IP yönetimi sayfasını kullanın.">
        <textarea className="sp-input sp-mono" rows={2} style={{ height: "auto" }} value={deny} onChange={(event) => setDeny(event.target.value)} />
      </Field>
      {countries === "only" && target.domain && codes.length > 0 && (
        <Note tone="warn">Arama motorları ve ödeme bildirimleri çoğunlukla başka ülkelerden gelir; bu kuralla siteye ulaşamazlar. Sertifika yenileme etkilenmez.</Note>
      )}
      {!open && (
        <Field label="Adresi dene" hint={answer ?? "Kaydetmeden, bir adresin girip giremeyeceğini gösterir."}>
          <div className="sp-row">
            <input className="sp-input sp-mono" value={ip} autoComplete="off" spellCheck={false} onChange={(event) => { setIp(event.target.value); setAnswer(null); }} />
            <Button type="button" onClick={() => void ask()} disabled={!ip.trim()}>Dene</Button>
          </div>
        </Field>
      )}
      {!target.domain && (
        <>
          {!open && (
            <Note tone="warn">
              SSH tüneliyle ve IPv6 ile gelenler sunucuda aynı iç adresle görünür; tüneli kullanıyorsanız o adresi de ekleyin. Dışarıda kalırsanız sunucuda şu komut kuralı kaldırır:{" "}
              <code className="sp-mono" style={{ overflowWrap: "anywhere" }}>sudo docker exec core-panel /opt/panel-template/ops/scripts/access-ctl.py panel-off</code>
            </Note>
          )}
          <PasswordField value={password} onChange={setPassword} />
        </>
      )}
    </FormModal>
  );
}
