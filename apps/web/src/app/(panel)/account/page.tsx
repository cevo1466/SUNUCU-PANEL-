"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ClockIcon, CloudIcon, ComputerDesktopIcon, KeyIcon } from "@heroicons/react/24/outline";
import { PASSWORD_HINT, passwordProblem } from "@studio-panel/shared";
import { api, ApiError, type AccountSecurity, type AccountSession, type CustomerCloudflareMeta } from "@/lib/api";
import { describeUserAgent, formatDateTime } from "@/lib/format";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { ApiKeysPanel } from "@/components/features/ApiKeysPanel";
import { TwoFactorPanel } from "@/components/features/TwoFactorPanel";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { useToast } from "@/components/ui/Toast";

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamadı.");

function SessionsPanel({ sessions, onChange }: { sessions: AccountSession[]; onChange: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const pages = usePages(sessions, 10);

  async function close(id: string | "others") {
    setBusy(id);
    try {
      if (id === "others") {
        const { closed_sessions } = await api.closeOtherSessions();
        toast.ok("Diğer oturumlar kapatıldı", `${closed_sessions} cihazın yeniden giriş yapması gerekir.`);
      } else {
        await api.closeSession(id);
        toast.ok("Oturum kapatıldı", "O cihazın yeniden giriş yapması gerekir.");
      }
    } catch (err) {
      toast.error("Oturum kapatılamadı", errorText(err));
    } finally {
      await onChange();
      setBusy(null);
    }
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <ComputerDesktopIcon aria-hidden="true" />
            Açık oturumlar
          </>
        }
        actions={
          sessions.length > 1 && (
            <Button size="sm" variant="ghost" onClick={() => close("others")} loading={busy === "others"} disabled={busy !== null}>
              Diğerlerini kapat
            </Button>
          )
        }
      />
      <PanelBody flush>
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead>
              <tr>
                <th>Cihaz</th>
                <th>IP adresi</th>
                <th>Son kullanım</th>
                <th>
                  <span className="sr-only">İşlem</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {pages.items.map((session) => (
                <tr key={session.id}>
                  <td data-label="Cihaz" title={session.user_agent ?? undefined}>{describeUserAgent(session.user_agent)}</td>
                  <td data-label="IP adresi" className="sp-mono" style={{ overflowWrap: "anywhere", minWidth: 110 }}>
                    {session.ip ?? "Bilinmiyor"}
                  </td>
                  <td data-label="Son kullanım">{formatDateTime(session.last_seen_at ?? session.created_at)}</td>
                  <td className="sp-cell-actions">
                    {session.current ? (
                      <Badge tone="ok">Bu cihaz</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => close(session.id)}
                        loading={busy === session.id}
                        disabled={busy !== null}
                        aria-label={`${describeUserAgent(session.user_agent)} oturumunu kapat`}
                      >
                        Kapat
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager {...pages} />
      </PanelBody>
    </Panel>
  );
}

function PasswordPanel({ onChange }: { onChange: () => Promise<void> }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [next, setNext] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const found = passwordProblem(next);
    setProblem(found);
    setError(null);
    if (found) return;
    setBusy(true);
    try {
      const { closed_sessions } = await api.changePassword({ password, new_password: next });
      setPassword("");
      setNext("");
      toast.ok(
        "Parola değişti",
        closed_sessions > 0 ? `${closed_sessions} başka oturum kapatıldı.` : "Sonraki girişte yeni parolayı kullanın.",
      );
      await onChange();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <KeyIcon aria-hidden="true" />
            Parola
          </>
        }
      />
      <PanelBody>
        <form className="sp-stack" onSubmit={save} style={{ maxWidth: 420 }}>
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}
          <Field label="Şimdiki parola">
            <input
              className="sp-input"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </Field>
          <Field label="Yeni parola" hint={PASSWORD_HINT} error={problem}>
            <input
              className="sp-input"
              type="password"
              required
              value={next}
              onChange={(event) => {
                setNext(event.target.value);
                setProblem(null);
              }}
              autoComplete="new-password"
            />
          </Field>
          <div>
            <Button type="submit" loading={busy}>
              Parolayı değiştir
            </Button>
          </div>
        </form>
      </PanelBody>
    </Panel>
  );
}

function CustomerCloudflarePanel() {
  const toast = useToast();
  const [meta, setMeta] = useState<CustomerCloudflareMeta | null>(null);
  const [token, setToken] = useState("");
  const [label, setLabel] = useState("");
  const [zonesText, setZonesText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.accountCloudflare();
      setMeta(res.cloudflare);
      setLabel(res.cloudflare.label);
      setZonesText(res.cloudflare.allowed_zones.join(", "));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy("save");
    try {
      const allowed_zones = zonesText
        .split(/[,\n\s]+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      const res = await api.saveAccountCloudflare({ api_token: token.trim(), label: label.trim(), allowed_zones });
      setMeta(res.cloudflare);
      setToken("");
      toast.ok("Cloudflare anahtarı kaydedildi", "Anahtar şifrelenerek yalnızca sizin hesabınız için saklandı.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setError(null);
    setBusy("delete");
    try {
      await api.deleteAccountCloudflare();
      setMeta({ configured: false, label: "", allowed_zones: [], updated_at: null });
      setLabel("");
      setZonesText("");
      setToken("");
      toast.ok("Cloudflare anahtarı kaldırıldı");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <CloudIcon aria-hidden="true" />
            Cloudflare bağlantısı
          </>
        }
        note={meta?.configured ? "Bağlı" : "Bağlı değil"}
      />
      <PanelBody>
        <form className="sp-stack" onSubmit={save} style={{ maxWidth: 520 }}>
          <p className="sp-hint">
            Kendi alan adlarınızın DNS kayıtlarını Cloudflare ile yönetmek için Cloudflare hesabınızdan yalnız <strong>Zone / DNS / Edit</strong> iznine sahip bir API anahtarı ekleyin. Anahtar şifreli saklanır ve başka hiçbir hesap tarafından kullanılmaz.
          </p>
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}
          {meta?.configured && (
            <Note tone="info">
              Kayıtlı anahtar{meta.label ? ` (${meta.label})` : ""} aktif{meta.allowed_zones.length ? ` — izinli alan adları: ${meta.allowed_zones.join(", ")}` : " — yalnız kendi alan adlarınızla sınırlı"}.
            </Note>
          )}
          <Field label={meta?.configured ? "Yeni Cloudflare API anahtarı" : "Cloudflare API anahtarı"} hint="Güvenlik nedeniyle mevcut anahtar tekrar gösterilmez.">
            <input
              className="sp-input sp-mono"
              type="password"
              required
              minLength={20}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Etiket (isteğe bağlı)" hint="Örneğin: Şirket Cloudflare hesabı">
            <input className="sp-input" maxLength={80} value={label} onChange={(event) => setLabel(event.target.value)} />
          </Field>
          <Field label="İzinli alan adları (isteğe bağlı)" hint="Virgülle ayırın (örn: ornek.com, diger.net). Boş bırakırsanız yalnız bu panelde size ait alan adlarında kullanılır.">
            <input className="sp-input sp-mono" value={zonesText} onChange={(event) => setZonesText(event.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <div className="sp-row">
            <Button type="submit" variant="primary" loading={busy === "save"} disabled={busy !== null}>
              {meta?.configured ? "Anahtarı güncelle" : "Anahtarı kaydet"}
            </Button>
            {meta?.configured && (
              <Button type="button" variant="ghost" loading={busy === "delete"} disabled={busy !== null} onClick={() => void remove()}>
                Bağlantıyı kaldır
              </Button>
            )}
          </div>
        </form>
      </PanelBody>
    </Panel>
  );
}

export default function AccountPage() {
  const { user } = useShell();
  const [data, setData] = useState<AccountSecurity | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.accountSecurity());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <PageHeader title="Hesap güvenliği" />
      <div className="sp-stack">
        {error && (
          <div role="alert">
            <Note tone="err">
              Hesap bilgileri okunamadı: {error}
              <div style={{ marginTop: 10 }}>
                <Button size="sm" onClick={load}>
                  Yeniden dene
                </Button>
              </div>
            </Note>
          </div>
        )}
        {!data ? (
          !error && (
            <Panel>
              <LoadingRow label="Hesap bilgileri okunuyor" />
            </Panel>
          )
        ) : (
          <>
            <TwoFactorPanel status={data.two_factor} onChange={load} />
            <SessionsPanel sessions={data.sessions} onChange={load} />
            <PasswordPanel onChange={load} />
            {!user?.member && user?.role !== "admin" && user?.rights?.dns !== false && <CustomerCloudflarePanel />}
            {!user?.member && <ApiKeysPanel />}
            <Panel>
              <PanelHead
                title={
                  <>
                    <ClockIcon aria-hidden="true" />
                    Son hesap olayları
                  </>
                }
              />
              <PanelBody flush>
                {data.events.length === 0 ? (
                  <EmptyState icon={ClockIcon} title="Henüz olay yok" text="Girişler ve güvenlik değişiklikleri burada görünür." />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Olay</th>
                          <th>IP adresi</th>
                          <th>Zaman</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.events.map((event) => (
                          <tr key={event.id}>
                            <td data-label="Olay">{event.outcome === "ok" ? event.label : <Badge tone="warn">{event.label}</Badge>}</td>
                            <td data-label="IP adresi" className="sp-mono">{event.ip ?? "Sunucu"}</td>
                            <td data-label="Zaman">{formatDateTime(event.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </>
        )}
      </div>
    </>
  );
}
