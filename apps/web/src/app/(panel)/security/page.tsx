"use client";

import Link from "next/link";
import { security, type SecurityOverview } from "@/lib/security";
import { ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { MetricValue } from "@/components/chart/ResourceCharts";
import { PendingBanner, seconds, SecurityPage, useGuard } from "@/components/features/security/shared";

type Overview = Extract<SecurityOverview, { installed: true }>;

const KINDS: Record<string, string> = { panel: "Panel girişi", wordpress: "WordPress girişi", web: "Web taraması" };

async function read(): Promise<Overview> {
  const result = await security.overview();
  if (!result.installed) throw new ApiError("Güvenlik servisi çalışmıyor.", 503, {});
  return result;
}

function Tile({ title, href, value, sub }: { title: string; href: string; value: string; sub: string }) {
  return (
    <Panel>
      <PanelHead title={title} actions={<Link className="sp-link" href={href}>Yönet</Link>} />
      <PanelBody>
        <MetricValue value={value} sub={sub} />
      </PanelBody>
    </Panel>
  );
}

export default function SecurityPageRoute() {
  const guard = useGuard(read);
  return (
    <SecurityPage title="Genel bakış" guard={guard}>
      {({ firewall, fail2ban, logins }) => {
        const bans = fail2ban.jails.flatMap((jail) => jail.banned.map((row) => ({ ...row, jail: jail.label })));
        const broken = fail2ban.jails.filter((jail) => jail.unenforced.length > 0);
        const running = fail2ban.jails.filter((jail) => jail.active);
        return (
          <>
            <PendingBanner pending={firewall.pending} reload={guard.reload} />
            {firewall.enabled && !firewall.active && (
              <Note tone="err">Güvenlik duvarı açık görünüyor ama kuralları çekirdekte yok. Servis birkaç saniye içinde yeniden yükler; sürerse sunucuda journalctl -u studio-panel-guard çıktısına bakın.</Note>
            )}
            {broken.length > 0 && (
              <Note tone="err">Fail2ban engellediğini söylüyor ama kural çekirdekte yok: {broken.map((jail) => jail.label).join(", ")}.</Note>
            )}
            <div className="sp-metric-grid">
              <Tile
                title="Güvenlik duvarı"
                href="/security/firewall"
                value={firewall.enabled ? "Açık" : "Kapalı"}
                sub={firewall.enabled ? (firewall.strict ? "Yalnız gerekli portlar açık" : "Bütün portlar açık, engeller uygulanıyor") : "Kurallar uygulanmıyor"}
              />
              <Tile
                title="Fail2ban"
                href="/security/fail2ban"
                value={!fail2ban.installed ? "Kurulu değil" : fail2ban.running ? "Çalışıyor" : "Durdu"}
                sub={fail2ban.running ? `${running.length} servis izleniyor` : "Hatalı girişler engellenmiyor"}
              />
              <Tile title="Engelli adres" href="/security/addresses" value={String(firewall.blocks + bans.length)} sub={`${firewall.blocks} elle, ${bans.length} Fail2ban ile`} />
            </div>
            <Panel>
              <PanelHead title="Şu an engelli adresler" note="Fail2ban" />
              <PanelBody flush>
                {bans.length === 0 ? (
                  <EmptyState title="Engelli adres yok" />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Adres</th>
                          <th>Neden</th>
                          <th>Engellendi</th>
                          <th>Açılacak</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bans.slice(0, 20).map((row) => (
                          <tr key={`${row.jail}-${row.address}`}>
                            <td className="sp-mono">{row.address}</td>
                            <td data-label="Neden">{row.jail}: çok fazla hatalı giriş</td>
                            <td data-label="Engellendi">{formatDateTime(seconds(row.since))}</td>
                            <td data-label="Açılacak">{row.until ? formatDateTime(seconds(row.until)) : "Süresiz"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
            <Panel>
              <PanelHead title="Son hatalı web girişleri" note="Servis başladığından beri" />
              <PanelBody flush>
                {logins.length === 0 ? (
                  <EmptyState title="Hatalı giriş görülmedi" text="Panel ve WordPress girişleri izlenir." />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Zaman</th>
                          <th>Nerede</th>
                          <th>Adres</th>
                        </tr>
                      </thead>
                      <tbody>
                        {logins.map((row, index) => (
                          <tr key={`${row.at}-${index}`}>
                            <td>{formatDateTime(seconds(row.at))}</td>
                            <td data-label="Nerede">
                              <Badge>{KINDS[row.kind] ?? row.kind}</Badge> {row.site}
                            </td>
                            <td data-label="Adres" className="sp-mono">{row.address}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </>
        );
      }}
    </SecurityPage>
  );
}
