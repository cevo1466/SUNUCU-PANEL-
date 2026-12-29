"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import {
  windowsApi,
  type MssqlExpressLimit,
  type WindowsMssqlDatabase,
  type WindowsMssqlInstance,
  type WindowsServerSummary,
  type WindowsSiteRow,
} from "@/lib/windows";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

/**
 * Yalnızca eşleştirilmiş bir Windows Server seçildiğinde /servers sayfasında gösterilir.
 * Windows Hosting kurulu değilken sol menüde veya ekranlarda hiçbir Windows öğesi görünmez.
 */
export function WindowsServerWorkspace({ server }: { server: WindowsServerSummary }) {
  const toast = useToast();
  const [sites, setSites] = useState<WindowsSiteRow[]>([]);
  const [instances, setInstances] = useState<WindowsMssqlInstance[]>([]);
  const [databases, setDatabases] = useState<WindowsMssqlDatabase[]>([]);
  const [limits, setLimits] = useState<Record<"2022" | "2025", MssqlExpressLimit> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Yeni IIS sitesi formu
  const [siteName, setSiteName] = useState("");
  const [hostname, setHostname] = useState("");
  const [siteKind, setSiteKind] = useState<"static" | "aspnet_core" | "aspnet_framework" | "classic_asp">("aspnet_framework");
  const [port, setPort] = useState("80");
  const [enable32, setEnable32] = useState(false);

  // Mevcut SQL örneği bağla
  const [sqlInstance, setSqlInstance] = useState(".\\SQLEXPRESS");
  const [trustCert, setTrustCert] = useState(false);

  // Yeni MSSQL DB
  const [selectedInstId, setSelectedInstId] = useState("");
  const [dbName, setDbName] = useState("");
  const [dbUser, setDbUser] = useState("");
  const [dbPass, setDbPass] = useState("");

  // Yedek & ayrı DB'ye geri yükleme
  const [lastBackupId, setLastBackupId] = useState<number | null>(null);
  const [restoreTargetDb, setRestoreTargetDb] = useState("");

  const load = useCallback(async () => {
    const [sRes, iRes, dRes] = await Promise.all([
      windowsApi.listSites().catch(() => ({ sites: [] })),
      windowsApi.listMssqlInstances().catch(() => ({ instances: [], express_limits: null })),
      windowsApi.listMssqlDatabases().catch(() => ({ databases: [] })),
    ]);
    setSites(sRes.sites.filter((s) => s.server_id === server.id));
    const srvInst = iRes.instances.filter((i) => i.server_id === server.id);
    setInstances(srvInst);
    if (iRes.express_limits) setLimits(iRes.express_limits);
    if (srvInst.length && !selectedInstId) setSelectedInstId(String(srvInst[0].id));
    setDatabases(dRes.databases.filter((d) => d.server_name === server.name));
  }, [server.id, server.name, selectedInstId]);

  useEffect(() => {
    void load();
  }, [load]);

  const errMsg = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : "İşlem başarısız.");

  async function createIisSite() {
    setBusy("create-site");
    try {
      const cleanName = siteName.trim() || hostname.trim();
      await windowsApi.createSite({
        server_id: server.id,
        site_name: cleanName,
        app_pool_name: `pool-${cleanName.replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 60),
        site_kind: siteKind,
        hostname: hostname.trim(),
        port: Number(port) || 80,
        https: false,
        clr_version: siteKind === "aspnet_framework" ? "v4.0" : "",
        pipeline_mode: "Integrated",
        enable_32bit: enable32,
        default_doc: siteKind === "aspnet_framework" ? "Default.aspx" : "index.html",
      });
      setSiteName("");
      setHostname("");
      toast.ok("IIS sitesi ve izole uygulama havuzu oluşturuldu", cleanName);
      await load();
    } catch (err) {
      toast.error("IIS sitesi açılamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function attachSql() {
    setBusy("attach-sql");
    try {
      await windowsApi.attachMssqlInstance({
        server_id: server.id,
        instance_name: sqlInstance.trim(),
        trust_server_certificate: trustCert,
      });
      toast.ok("SQL Server örneği bağlandı", sqlInstance.trim());
      await load();
    } catch (err) {
      toast.error("SQL Server bağlanamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function createSqlDb() {
    if (!selectedInstId) return;
    setBusy("create-db");
    try {
      await windowsApi.createMssqlDatabase({
        instance_id: Number(selectedInstId),
        db_name: dbName.trim(),
        login_name: dbUser.trim(),
        password: dbPass,
        collation: "Turkish_CI_AS",
      });
      setDbName("");
      setDbUser("");
      setDbPass("");
      toast.ok("MSSQL veritabanı ve kısıtlı kullanıcı oluşturuldu");
      await load();
    } catch (err) {
      toast.error("Veritabanı oluşturulamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function backupDb(id: number, name: string) {
    setBusy(`bak-${id}`);
    try {
      const res = await windowsApi.backupMssqlDatabase(id);
      setLastBackupId(res.backup.id);
      setRestoreTargetDb(`${name}_Dogrulama`);
      toast.ok("SQL Server .bak yedeği alındı", res.backup.backup_file);
    } catch (err) {
      toast.error("Yedek alınamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function verifyRestore() {
    if (!lastBackupId || !restoreTargetDb.trim()) return;
    setBusy("restore");
    try {
      const res = await windowsApi.restoreVerifyBackup(lastBackupId, { target_db_name: restoreTargetDb.trim() });
      toast.ok("Ayrı veritabanına geri yükleme doğrulandı", `${res.restored_database} (${res.table_count} tablo)`);
    } catch (err) {
      toast.error("Geri yükleme doğrulanamadı", errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="sp-stack">
      {server.status !== "online" && (
        <Note tone="warn">
          Windows ajanı şu an çevrimdışı (son ölçüm gösteriliyor). Bağlantı sağlandığında önce gerçek durum okunur; süresi geçmiş işlemler
          kendiliğinden çalıştırılmaz.
        </Note>
      )}

      <Panel>
        <PanelHead title="IIS Siteleri ve Uygulama Havuzları" note="Her site kendi Application Pool kimliği ve NTFS izniyle izoledir" />
        <PanelBody>
          <div className="sp-stack">
            <div className="sp-grid-2">
              <Field label="Alan adı (Host/SNI)">
                <input className="sp-input sp-mono" placeholder="site.ornek.com" value={hostname} onChange={(e) => setHostname(e.target.value)} />
              </Field>
              <Field label="Yayın türü">
                <select className="sp-input" value={siteKind} onChange={(e) => setSiteKind(e.target.value as typeof siteKind)}>
                  <option value="static">Statik IIS sitesi</option>
                  <option value="aspnet_core">ASP.NET Core (ANCM V2)</option>
                  <option value="aspnet_framework">ASP.NET Framework 4.x (.aspx / MVC 5)</option>
                  <option value="classic_asp">Classic ASP (.asp — isteğe bağlı)</option>
                </select>
              </Field>
              <Field label="IIS site adı (isteğe bağlı)">
                <input className="sp-input sp-mono" placeholder="site.ornek.com" value={siteName} onChange={(e) => setSiteName(e.target.value)} />
              </Field>
              <Field label="Port">
                <input className="sp-input sp-mono" type="number" value={port} onChange={(e) => setPort(e.target.value)} />
              </Field>
            </div>
            <label className="sp-row">
              <input type="checkbox" checked={enable32} onChange={(e) => setEnable32(e.target.checked)} />
              32-bit uygulamaları etkinleştir (yalnız eski 32-bit bileşenler için)
            </label>
            <div>
              <Button size="sm" variant="primary" loading={busy === "create-site"} disabled={!hostname.trim()} onClick={() => void createIisSite()}>
                IIS sitesi oluştur
              </Button>
            </div>

            {sites.length === 0 ? (
              <EmptyState title="Henüz yönetilen IIS sitesi yok" text="Yeni site oluşturabilir veya mevcut IIS sitesini açık seçimle içe aktarabilirsiniz." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Site</th>
                      <th>Tür</th>
                      <th>Uygulama Havuzu</th>
                      <th>Durum</th>
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sites.map((site) => (
                      <tr key={site.id}>
                        <td className="sp-mono">{site.site_name}</td>
                        <td data-label="Tür">{site.site_kind}</td>
                        <td data-label="Uygulama Havuzu" className="sp-mono">{site.app_pool_name} ({site.clr_version || "No Managed"})</td>
                        <td data-label="Durum">
                          <Badge tone={site.status === "active" ? "ok" : "warn"}>{site.status === "active" ? "Aktif" : "Durduruldu"}</Badge>
                        </td>
                        <td className="sp-cell-actions">
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busy === `recycle-${site.id}`}
                            onClick={async () => {
                              setBusy(`recycle-${site.id}`);
                              try {
                                await windowsApi.siteAction(site.id, "recycle");
                                toast.ok("Yalnızca bu havuz geri dönüştürüldü", site.app_pool_name);
                              } catch (err) {
                                toast.error("Havuz geri dönüştürülemedi", errMsg(err));
                              } finally {
                                setBusy(null);
                              }
                            }}
                          >
                            Havuzu yenile
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              try {
                                const res = await windowsApi.detachSite(site.id);
                                toast.ok("Yönetimden ayrıldı", res.note);
                                await load();
                              } catch (err) {
                                toast.error("Ayrılamadı", errMsg(err));
                              }
                            }}
                          >
                            Yönetimden ayır
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHead title="Microsoft SQL Server (İsteğe Bağlı)" note="Uygulamalara asla sa / sysadmin verilmez" />
        <PanelBody>
          <div className="sp-stack">
            {limits && (
              <Note tone="info">
                Express sınırları: 2022 sürümünde {limits["2022"].max_db_size_gb} GB, 2025 sürümünde {limits["2025"].max_db_size_gb} GB azami
                veritabanı boyutu ({limits["2022"].max_buffer_pool_mb} MB tampon, {limits["2022"].max_compute}).
              </Note>
            )}
            <div className="sp-grid-2">
              <Field label="Mevcut yetkili SQL Server örneğini bağla">
                <input className="sp-input sp-mono" value={sqlInstance} onChange={(e) => setSqlInstance(e.target.value)} />
              </Field>
              <div className="sp-row" style={{ alignSelf: "end" }}>
                <label className="sp-row">
                  <input type="checkbox" checked={trustCert} onChange={(e) => setTrustCert(e.target.checked)} />
                  Yerel sertifikaya güven
                </label>
                <Button size="sm" loading={busy === "attach-sql"} disabled={!sqlInstance.trim()} onClick={() => void attachSql()}>
                  Örneği bağla
                </Button>
              </div>
            </div>

            {instances.length > 0 && (
              <>
                <div className="sp-grid-2">
                  <Field label="SQL Server örneği">
                    <select className="sp-input" value={selectedInstId} onChange={(e) => setSelectedInstId(e.target.value)}>
                      {instances.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.instance_name} ({i.edition})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Veritabanı adı">
                    <input className="sp-input sp-mono" placeholder="KurumsalDb" value={dbName} onChange={(e) => setDbName(e.target.value)} />
                  </Field>
                  <Field label="Kısıtlı SQL kullanıcısı (db_owner)">
                    <input className="sp-input sp-mono" placeholder="kurumsal_app" value={dbUser} onChange={(e) => setDbUser(e.target.value)} />
                  </Field>
                  <Field label="Parola (en az 12 karakter)">
                    <input className="sp-input sp-mono" type="password" value={dbPass} onChange={(e) => setDbPass(e.target.value)} />
                  </Field>
                </div>
                <div>
                  <Button size="sm" variant="primary" loading={busy === "create-db"} disabled={!dbName.trim() || !dbUser.trim() || dbPass.length < 12} onClick={() => void createSqlDb()}>
                    MSSQL veritabanı oluştur
                  </Button>
                </div>
              </>
            )}

            {databases.length > 0 && (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Veritabanı</th>
                      <th>Kullanıcı</th>
                      <th>Örnek</th>
                      <th className="sp-cell-actions">Yedek</th>
                    </tr>
                  </thead>
                  <tbody>
                    {databases.map((db) => (
                      <tr key={db.id}>
                        <td className="sp-mono">{db.db_name}</td>
                        <td data-label="Kullanıcı" className="sp-mono">{db.login_name}</td>
                        <td data-label="Örnek">{db.instance_name}</td>
                        <td className="sp-cell-actions">
                          <Button size="sm" variant="secondary" loading={busy === `bak-${db.id}`} onClick={() => void backupDb(db.id, db.db_name)}>
                            .bak yedeği al
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {lastBackupId && (
              <div className="sp-row">
                <input
                  className="sp-input sp-mono"
                  value={restoreTargetDb}
                  placeholder="FarkliHedefDb"
                  onChange={(e) => setRestoreTargetDb(e.target.value)}
                />
                <Button size="sm" variant="primary" loading={busy === "restore"} onClick={() => void verifyRestore()}>
                  Ayrı veritabanına geri yükle ve doğrula
                </Button>
              </div>
            )}
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}
