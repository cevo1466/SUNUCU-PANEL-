"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowPathIcon, CircleStackIcon, CodeBracketIcon, Cog6ToothIcon, DocumentTextIcon, FolderIcon } from "@heroicons/react/24/outline";
import { ApiError, type Domain } from "@/lib/api";
import { windowsApi, type DomainWindowsWorkspace } from "@/lib/windows";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

export type WindowsSection = "iis" | "webconfig" | "mssql" | "files" | "logs";

export function WindowsDomainWorkspace({ domain, section }: { domain: Domain; section: WindowsSection }) {
  const toast = useToast();
  const [data, setData] = useState<DomainWindowsWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // AppPool & Runtime form
  const [siteKind, setSiteKind] = useState<"static" | "aspnet_core" | "aspnet_framework" | "classic_asp">("static");
  const [clrVersion, setClrVersion] = useState<"" | "v4.0">("");
  const [pipelineMode, setPipelineMode] = useState<"Integrated" | "Classic">("Integrated");
  const [enable32Bit, setEnable32Bit] = useState(false);
  const [idleTimeout, setIdleTimeout] = useState("20");
  const [recycleMinutes, setRecycleMinutes] = useState("1740");

  // Site settings form
  const [httpsRedirect, setHttpsRedirect] = useState(false);
  const [defaultDoc, setDefaultDoc] = useState("index.html");
  const [ftpEnabled, setFtpEnabled] = useState(false);
  const [err404, setErr404] = useState("");
  const [err500, setErr500] = useState("");

  // web.config
  const [webConfig, setWebConfig] = useState("");
  const [webConfigLoaded, setWebConfigLoaded] = useState(false);
  const [webConfigNote, setWebConfigNote] = useState<string | null>(null);

  // Logs & files
  const [logs, setLogs] = useState<{ access_lines: string[]; stdout_lines: string[] }>({ access_lines: [], stdout_lines: [] });
  const [files, setFiles] = useState<Array<{ name: string; type: "dir" | "file"; size: number; modified_at: string }>>([]);
  const [subPath, setSubPath] = useState("");

  // MSSQL create form
  const [sqlInstanceId, setSqlInstanceId] = useState("");
  const [sqlDbName, setSqlDbName] = useState("");
  const [sqlLogin, setSqlLogin] = useState("");
  const [sqlPass, setSqlPass] = useState("");

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ws = await windowsApi.domainWorkspace(domain.id);
      setData(ws);
      if (ws.site) {
        setSiteKind(ws.site.site_kind);
        setClrVersion(ws.site.clr_version === "v4.0" ? "v4.0" : "");
        setPipelineMode(ws.site.pipeline_mode === "Classic" ? "Classic" : "Integrated");
        setEnable32Bit(Boolean(ws.site.enable_32bit));
        setIdleTimeout(String(ws.site.idle_timeout_minutes ?? 20));
        setRecycleMinutes(String(ws.site.recycle_minutes ?? 1740));
        setHttpsRedirect(Boolean(ws.site.https_redirect));
        setDefaultDoc(ws.site.default_doc ?? "index.html");
        setFtpEnabled(Boolean(ws.site.ftp_enabled));
        setErr404(ws.site.custom_error_pages?.["404"] ?? "");
        setErr500(ws.site.custom_error_pages?.["500"] ?? "");
      }
      if (ws.mssql_instances.length > 0 && !sqlInstanceId) {
        setSqlInstanceId(String(ws.mssql_instances[0].id));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Windows hosting bilgileri okunamadı.");
    } finally {
      setLoading(false);
    }
  }, [domain.id, sqlInstanceId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!data?.site) return;
    if (section === "webconfig") {
      windowsApi
        .getWebConfig(domain.id)
        .then((res) => {
          setWebConfig(res.content || '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <system.webServer>\n  </system.webServer>\n</configuration>');
          setWebConfigNote(res.note ?? (res.valid ? null : res.error ?? "web.config XML doğrulama hatası"));
          setWebConfigLoaded(true);
        })
        .catch((err) => setWebConfigNote(err instanceof ApiError ? err.message : "web.config okunamadı."));
    } else if (section === "logs") {
      windowsApi
        .getDomainLogs(domain.id)
        .then((res) => setLogs({ access_lines: res.access_lines ?? [], stdout_lines: res.stdout_lines ?? [] }))
        .catch(() => setLogs({ access_lines: [], stdout_lines: [] }));
    } else if (section === "files") {
      windowsApi
        .getDomainFiles(domain.id, subPath)
        .then((res) => setFiles(res.entries ?? []))
        .catch(() => setFiles([]));
    }
  }, [domain.id, section, subPath, data?.site]);

  const errMsg = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : "İşlem başarısız.");

  async function runAction(key: string, fn: () => Promise<void>, okTitle: string) {
    setBusy(key);
    try {
      await fn();
      toast.ok(okTitle, domain.domain_name);
      await loadWorkspace();
    } catch (err) {
      toast.error("İşlem tamamlanamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <Panel>
        <LoadingRow label="Windows IIS bilgileri okunuyor" />
      </Panel>
    );
  }

  if (error || !data) {
    return <Note tone="err">{error ?? "Windows hosting verisi okunamadı."}</Note>;
  }

  const site = data.site;
  const tech = data.allowed_technologies;

  if (section === "iis") {
    return (
      <div className="sp-stack">
        <Panel>
          <PanelHead
            title="IIS Web Sitesi ve Application Pool"
            note={site ? `${site.site_name} · Havuz: ${site.app_pool_name}` : "IIS sitesi eşleştirilmedi"}
            actions={
              <Button size="sm" variant="secondary" onClick={() => void loadWorkspace()}>
                <ArrowPathIcon aria-hidden="true" />
                Yenile
              </Button>
            }
          />
          <PanelBody>
            {!site ? (
              <EmptyState
                icon={Cog6ToothIcon}
                title="IIS sitesi henüz oluşturulmamış"
                text="Bu alan adı Windows Hosting olarak kayıtlı, ancak hedef Windows sunucusunda IIS site kaydı bulunamadı."
              />
            ) : (
              <div className="sp-stack">
                <div className="sp-row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <Badge tone={site.status === "active" ? "ok" : "warn"}>
                    {site.status === "active" ? "IIS Çalışıyor" : "Durduruldu"}
                  </Badge>
                  <Badge tone="info">Havuz: {site.app_pool_name}</Badge>
                  <Badge tone="neutral">{site.pipeline_mode} Pipeline</Badge>
                  <Badge tone="neutral">{site.clr_version ? `.NET ${site.clr_version}` : "No Managed Code"}</Badge>
                  {data.live && (
                    <Badge tone={data.live.ntfs_ok !== false ? "ok" : "err"}>
                      {data.live.ntfs_ok !== false ? "NTFS izinleri izole" : "NTFS izin uyarısı"}
                    </Badge>
                  )}
                </div>

                <div className="sp-row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === "start"}
                    disabled={busy !== null}
                    onClick={() => void runAction("start", async () => { await windowsApi.siteAction(site.id, "start"); }, "IIS sitesi başlatıldı")}
                  >
                    Başlat
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === "stop"}
                    disabled={busy !== null}
                    onClick={() => void runAction("stop", async () => { await windowsApi.siteAction(site.id, "stop"); }, "IIS sitesi durduruldu")}
                  >
                    Durdur
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busy === "recycle"}
                    disabled={busy !== null}
                    onClick={() => void runAction("recycle", async () => { await windowsApi.siteAction(site.id, "recycle"); }, "Application Pool yenilendi")}
                  >
                    Application Pool&apos;u Yenile
                  </Button>
                </div>

                <div className="sp-form-grid">
                  <Field label="Uygulama türü / çalışma zamanı">
                    <select
                      className="sp-select"
                      value={siteKind}
                      onChange={(e) => {
                        const v = e.target.value as typeof siteKind;
                        setSiteKind(v);
                        setClrVersion(v === "aspnet_framework" ? "v4.0" : "");
                      }}
                    >
                      <option value="static">Statik HTML / IIS</option>
                      {tech.aspnet_core && <option value="aspnet_core">ASP.NET Core (.NET 8 / 9 / 10)</option>}
                      {tech.aspnet_framework && <option value="aspnet_framework">ASP.NET Framework 4.x (Web Forms / MVC 5)</option>}
                      {tech.classic_asp && <option value="classic_asp">Classic ASP (.asp)</option>}
                    </select>
                  </Field>
                  <Field label=".NET CLR sürümü">
                    <select className="sp-select" value={clrVersion} onChange={(e) => setClrVersion(e.target.value as "" | "v4.0")}>
                      <option value="">No Managed Code (ASP.NET Core / Statik)</option>
                      {tech.aspnet_framework && <option value="v4.0">.NET Framework v4.0</option>}
                    </select>
                  </Field>
                  <Field label="Managed Pipeline Mode">
                    <select className="sp-select" value={pipelineMode} onChange={(e) => setPipelineMode(e.target.value as "Integrated" | "Classic")}>
                      <option value="Integrated">Integrated (önerilen)</option>
                      <option value="Classic">Classic</option>
                    </select>
                  </Field>
                  <Field label="Boşta zaman aşımı (dakika)">
                    <input className="sp-input sp-mono" type="number" min={1} max={1440} value={idleTimeout} onChange={(e) => setIdleTimeout(e.target.value)} />
                  </Field>
                  <Field label="Düzenli geri dönüşüm (dakika)">
                    <input className="sp-input sp-mono" type="number" min={5} max={43200} value={recycleMinutes} onChange={(e) => setRecycleMinutes(e.target.value)} />
                  </Field>
                </div>

                <label className="sp-check">
                  <input type="checkbox" checked={enable32Bit} onChange={(e) => setEnable32Bit(e.target.checked)} />
                  <span>32-bit uygulama desteği (Enable 32-Bit Applications)</span>
                </label>

                <div className="sp-row">
                  <Button
                    variant="primary"
                    loading={busy === "pool"}
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction(
                        "pool",
                        async () => {
                          await windowsApi.updateDomainAppPool(domain.id, {
                            site_kind: siteKind,
                            clr_version: clrVersion,
                            pipeline_mode: pipelineMode,
                            enable_32bit: enable32Bit,
                            idle_timeout_minutes: Number(idleTimeout) || 20,
                            recycle_minutes: Number(recycleMinutes) || 1740,
                          });
                        },
                        "Application Pool ayarları kaydedildi",
                      )
                    }
                  >
                    Application Pool ayarlarını kaydet
                  </Button>
                </div>
              </div>
            )}
          </PanelBody>
        </Panel>
      </div>
    );
  }

  if (section === "webconfig") {
    return (
      <div className="sp-stack">
        <Panel>
          <PanelHead title="HTTP/HTTPS Yönlendirme, Varsayılan Belge ve Özel Hata Sayfaları" />
          <PanelBody>
            <div className="sp-stack">
              <div className="sp-form-grid">
                <Field label="Varsayılan belge">
                  <input className="sp-input sp-mono" value={defaultDoc} onChange={(e) => setDefaultDoc(e.target.value)} placeholder="index.html" />
                </Field>
                <Field label="Özel 404 hata sayfası (isteğe bağlı)">
                  <input className="sp-input sp-mono" value={err404} onChange={(e) => setErr404(e.target.value)} placeholder="/404.html" />
                </Field>
                <Field label="Özel 500 hata sayfası (isteğe bağlı)">
                  <input className="sp-input sp-mono" value={err500} onChange={(e) => setErr500(e.target.value)} placeholder="/500.html" />
                </Field>
              </div>
              <label className="sp-check">
                <input type="checkbox" checked={httpsRedirect} onChange={(e) => setHttpsRedirect(e.target.checked)} />
                <span>HTTP isteklerini otomatik HTTPS&apos;e yönlendir</span>
              </label>
              <label className="sp-check">
                <input type="checkbox" checked={ftpEnabled} onChange={(e) => setFtpEnabled(e.target.checked)} />
                <span>Bu Windows sitesi için FTP/FTPS erişimi etkin</span>
              </label>
              <div>
                <Button
                  variant="primary"
                  loading={busy === "settings"}
                  disabled={!site || busy !== null}
                  onClick={() =>
                    void runAction(
                      "settings",
                      async () => {
                        const custom_error_pages: Record<string, string> = {};
                        if (err404.trim()) custom_error_pages["404"] = err404.trim();
                        if (err500.trim()) custom_error_pages["500"] = err500.trim();
                        await windowsApi.updateDomainSettings(domain.id, {
                          https_redirect: httpsRedirect,
                          default_doc: defaultDoc.trim() || "index.html",
                          ftp_enabled: ftpEnabled,
                          custom_error_pages,
                        });
                      },
                      "IIS site ayarları kaydedildi",
                    )
                  }
                >
                  Site ayarlarını kaydet
                </Button>
              </div>
            </div>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHead title="web.config Yönetimi" note="Kayıt öncesinde XML sözdizimi doğrulanır ve otomatik yedek alınır" />
          <PanelBody>
            <div className="sp-stack">
              {webConfigNote && <Note tone="warn">{webConfigNote}</Note>}
              <Field label="web.config (XML)">
                <textarea
                  className="sp-textarea sp-mono"
                  rows={14}
                  spellCheck={false}
                  value={webConfig}
                  onChange={(e) => setWebConfig(e.target.value)}
                />
              </Field>
              <div className="sp-row">
                <Button
                  variant="primary"
                  loading={busy === "webconfig"}
                  disabled={!site || !webConfigLoaded || busy !== null}
                  onClick={() =>
                    void runAction(
                      "webconfig",
                      async () => {
                        await windowsApi.saveWebConfig(domain.id, webConfig);
                      },
                      "web.config doğrulandı ve kaydedildi",
                    )
                  }
                >
                  <CodeBracketIcon aria-hidden="true" />
                  web.config kaydet
                </Button>
              </div>
            </div>
          </PanelBody>
        </Panel>
      </div>
    );
  }

  if (section === "mssql") {
    return (
      <div className="sp-stack">
        <Panel>
          <PanelHead title="Microsoft SQL Server (MSSQL) Veritabanları" note={`${data.databases.length} veritabanı`} />
          <PanelBody>
            {!tech.mssql ? (
              <Note tone="warn">Hosting paketinizde Microsoft SQL Server (MSSQL) desteği kapalı.</Note>
            ) : (
              <div className="sp-stack">
                {data.databases.length === 0 ? (
                  <EmptyState
                    icon={CircleStackIcon}
                    title="Henüz MSSQL veritabanı yok"
                    text="Bu Windows sitesine bağlı izole bir Microsoft SQL Server veritabanı ve kullanıcı oluşturabilirsiniz."
                  />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Veritabanı</th>
                          <th>SQL Kullanıcısı</th>
                          <th>Örnek</th>
                          <th>Collation</th>
                          <th className="sp-cell-actions">İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.databases.map((db) => (
                          <tr key={db.id}>
                            <td className="sp-mono"><strong>{db.db_name}</strong></td>
                            <td className="sp-mono">{db.login_name}</td>
                            <td className="sp-mono">{db.instance_name}</td>
                            <td className="sp-mono">{db.collation}</td>
                            <td className="sp-cell-actions">
                              <Button
                                size="sm"
                                variant="secondary"
                                loading={busy === `bak-${db.id}`}
                                onClick={() =>
                                  void runAction(
                                    `bak-${db.id}`,
                                    async () => {
                                      await windowsApi.backupMssqlDatabase(db.id);
                                    },
                                    "MSSQL yedeği (.bak) alındı",
                                  )
                                }
                              >
                                Yedek al (.bak)
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.mssql_instances.length > 0 ? (
                  <div className="sp-stack" style={{ paddingTop: 12, borderTop: "1px solid var(--sp-line)" }}>
                    <strong>Yeni MSSQL veritabanı oluştur</strong>
                    <p className="sp-hint">Oluşturulan SQL kullanıcısı yalnızca kendi veritabanında db_owner yetkisine sahiptir (sysadmin verilmez).</p>
                    <div className="sp-form-grid">
                      <Field label="SQL Server örneği">
                        <select className="sp-select" value={sqlInstanceId} onChange={(e) => setSqlInstanceId(e.target.value)}>
                          {data.mssql_instances.map((inst) => (
                            <option key={inst.id} value={inst.id}>
                              {inst.instance_name} ({inst.edition})
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Veritabanı adı">
                        <input className="sp-input sp-mono" placeholder="ornek_db" value={sqlDbName} onChange={(e) => setSqlDbName(e.target.value)} />
                      </Field>
                      <Field label="SQL kullanıcı adı">
                        <input className="sp-input sp-mono" placeholder="ornek_user" value={sqlLogin} onChange={(e) => setSqlLogin(e.target.value)} />
                      </Field>
                      <Field label="Parola (en az 12 karakter)">
                        <input className="sp-input" type="password" value={sqlPass} onChange={(e) => setSqlPass(e.target.value)} />
                      </Field>
                    </div>
                    <div>
                      <Button
                        variant="primary"
                        loading={busy === "create-mssql"}
                        disabled={!sqlInstanceId || !sqlDbName.trim() || !sqlLogin.trim() || sqlPass.length < 12 || busy !== null}
                        onClick={() =>
                          void runAction(
                            "create-mssql",
                            async () => {
                              await windowsApi.createMssqlDatabase({
                                instance_id: Number(sqlInstanceId),
                                db_name: sqlDbName.trim(),
                                login_name: sqlLogin.trim(),
                                password: sqlPass,
                                collation: "Turkish_CI_AS",
                                domain_id: domain.id,
                              });
                              setSqlDbName("");
                              setSqlLogin("");
                              setSqlPass("");
                            },
                            "MSSQL veritabanı oluşturuldu",
                          )
                        }
                      >
                        MSSQL veritabanı oluştur
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Note tone="info">Bu Windows sunucusuna henüz bağlı bir SQL Server örneği tanımlanmamış.</Note>
                )}
              </div>
            )}
          </PanelBody>
        </Panel>
      </div>
    );
  }

  if (section === "files") {
    return (
      <Panel>
        <PanelHead
          title="Windows Site Dosyaları ve NTFS İzinleri"
          note={site ? site.physical_path : undefined}
          actions={
            subPath ? (
              <Button size="sm" variant="secondary" onClick={() => setSubPath(subPath.split("/").slice(0, -1).join("/"))}>
                Üst klasör
              </Button>
            ) : undefined
          }
        />
        <PanelBody>
          <div className="sp-stack">
            <Note tone={data.live?.ntfs_ok === false ? "err" : "ok"}>
              {data.live?.ntfs_ok === false
                ? String(data.live.ntfs_error ?? "NTFS izin uyumsuzluğu tespit edildi.")
                : "Site klasörü kendi Application Pool kimliği (IIS AppPool) ile izole NTFS izinleriyle korunmaktadır."}
            </Note>
            {files.length === 0 ? (
              <EmptyState icon={FolderIcon} title="Klasör boş veya okunamadı" text="Windows sunucu ajanı çevrimiçiyken site dosyaları burada listelenir." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table">
                  <thead>
                    <tr>
                      <th>Ad</th>
                      <th>Tür</th>
                      <th className="sp-num">Boyut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((entry) => (
                      <tr key={entry.name}>
                        <td className="sp-mono">
                          {entry.type === "dir" ? (
                            <button
                              type="button"
                              className="sp-link"
                              onClick={() => setSubPath(subPath ? `${subPath}/${entry.name}` : entry.name)}
                            >
                              {entry.name}/
                            </button>
                          ) : (
                            entry.name
                          )}
                        </td>
                        <td>{entry.type === "dir" ? "Klasör" : "Dosya"}</td>
                        <td className="sp-num sp-mono">{entry.type === "dir" ? "—" : `${entry.size} B`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </PanelBody>
      </Panel>
    );
  }

  // section === "logs"
  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title="IIS Erişim Günlükleri (W3SVC)" />
        <PanelBody>
          {logs.access_lines.length > 0 ? (
            <pre className="sp-code">{logs.access_lines.join("\n")}</pre>
          ) : (
            <EmptyState icon={DocumentTextIcon} title="IIS erişim günlüğü bulunamadı" text="Siteye gelen HTTP istekleri burada görünür." />
          )}
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead title="Uygulama / stdout Günlükleri" />
        <PanelBody>
          {logs.stdout_lines.length > 0 ? (
            <pre className="sp-code">{logs.stdout_lines.join("\n")}</pre>
          ) : (
            <EmptyState icon={DocumentTextIcon} title="stdout günlüğü yok" text="ASP.NET Core veya uygulama hata çıktıları burada görünür." />
          )}
        </PanelBody>
      </Panel>
    </div>
  );
}
