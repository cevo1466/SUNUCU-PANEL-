"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheckIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type Domain, type IsolationCheck, type IsolationStatus } from "@/lib/api";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, LoadingRow, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

/** Geçişten sonra farklı davranabilecek şeyler; hiçbiri yoksa liste boştur. */
function findings(check: IsolationCheck): string[] {
  const list: string[] = [];
  if (check.other_paths > 0)
    list.push(`PHP kodunda başka bir domainin klasörü geçiyor (${check.other_paths} yol). Site o klasörleri artık okuyamaz.`);
  if (check.outside_links > 0)
    list.push(`${check.outside_links} sembolik bağ domain klasörünün dışını gösteriyor. Bu bağlar artık açılmaz.`);
  if (check.shell_calls > 0)
    list.push(`${check.shell_calls} PHP dosyası sunucu komutu çalıştırıyor. Komutlar yalnız sitenin kendi yetkisiyle çalışır.`);
  if (check.foreign > 0)
    list.push(`${check.foreign} dosya başka bir sistem kullanıcısına ait. Bunların sahibi değişmez; site onlara yazamayabilir.`);
  return list;
}

/** Yayındaki PHP sitesini kendi kullanıcısına geçirme — yalnız yönetici görür. */
export function SiteIsolation({ domain, onChange }: { domain: Domain; onChange: () => void | Promise<void> }) {
  const toast = useToast();
  const [status, setStatus] = useState<IsolationStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<boolean | null>(null);
  const [repairing, setRepairing] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api.getIsolation(domain.id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
  }, [domain.id]);

  // Yayın türü değişince durum da değişir.
  useEffect(() => {
    void load();
  }, [load, domain.runtime_type, domain.isolated, domain.shared_php]);

  async function change(enabled: boolean) {
    try {
      await api.setIsolation(domain.id, enabled);
      toast.ok(enabled ? "Site ayrıldı" : "Değişiklik geri alındı", `${domain.domain_name} yanıt veriyor.`);
    } catch (err) {
      toast.error("Site değişmedi", err instanceof ApiError ? err.message : "İşlem tamamlanmadı.");
    }
    await Promise.all([load(), onChange()]);
  }

  async function repair() {
    setRepairing(true);
    try {
      const { check } = await api.repairPermissions(domain.id);
      if (check.unreadable > 0) toast.info("İzinler kısmen düzeldi", `${check.unreadable} öğe hâlâ kapalı.`);
      else toast.ok("İzinler düzeltildi", "Nginx sitenin dosyalarını okuyabiliyor.");
      await load();
    } catch (err) {
      toast.error("İzinler düzeltilemedi", err instanceof ApiError ? err.message : "İşlem tamamlanmadı.");
    } finally {
      setRepairing(false);
    }
  }

  const check = status && !("error" in status.check) ? status.check : null;
  const notes = check ? findings(check) : [];

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <ShieldCheckIcon aria-hidden="true" />
            Site güvenliği
          </>
        }
        actions={
          status && (
            <Badge tone={status.isolated ? "ok" : status.shared_php ? "warn" : "neutral"}>
              {status.isolated ? "Ayrı kullanıcı" : status.shared_php ? "Ortak kullanıcı" : "PHP kullanmıyor"}
            </Badge>
          )
        }
      />
      <PanelBody>
        {error ? (
          <div className="sp-stack">
            <Note tone="err">Site güvenliği okunamadı: {error}</Note>
            <div>
              <Button size="sm" onClick={load}>
                Yeniden dene
              </Button>
            </div>
          </div>
        ) : !status ? (
          <LoadingRow label="Site denetleniyor" />
        ) : (
          <div className="sp-stack">
            {"error" in status.check && <Note tone="warn">Ön kontrol yapılamadı: {status.check.error}</Note>}

            {check && check.unreadable > 0 && (
              <Note tone="warn">
                Nginx bu sitedeki {check.unreadable} dosya veya klasörü okuyamıyor; ziyaretçiler bu içeriği açamaz.
                Düzeltme yalnız okuma iznini açar. PHP kaynakları, anahtarlar, dökümler ve gizli dosyalar kapalı kalır.
                <div style={{ marginTop: 10 }}>
                  <Button size="sm" onClick={repair} loading={repairing}>
                    İzinleri düzelt
                  </Button>
                </div>
              </Note>
            )}

            {status.isolated ? (
              <p className="sp-hint">
                PHP bu sitede kendi yetkisiz kullanıcısıyla çalışıyor. Diğer sitelerin dosyalarına, posta
                kutularına ve panele erişemez.
              </p>
            ) : status.shared_php ? (
              <>
                <Note tone="warn">
                  Bu sitenin PHP kodu, diğer eski PHP siteleriyle aynı kullanıcıyla ve panelin yetkisiyle
                  çalışıyor. Siteye sızan biri bütün sunucuya erişebilir.
                </Note>
                {check && !check.acl ? (
                  <Note tone="err">
                    Sunucunun dosya sistemi gerekli izin türünü (ACL) desteklemiyor. Site bu sunucuda ayrılamaz.
                  </Note>
                ) : (
                  <>
                    {notes.length > 0 && (
                      <div>
                        <p className="sp-hint">Geçişten sonra değişecekler:</p>
                        <ul className="sp-hint" style={{ margin: "6px 0 0", paddingLeft: 18, listStyle: "disc" }}>
                          {notes.map((note) => (
                            <li key={note}>{note}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {check && notes.length === 0 && (
                      <p className="sp-hint">Ön kontrol {check.files} dosyada engel bulmadı.</p>
                    )}
                  </>
                )}
              </>
            ) : (
              <p className="sp-hint">PHP seçtiğinizde site kendi yetkisiz kullanıcısıyla açılır.</p>
            )}

            {status.shared_php && check?.acl && !status.isolated && (
              <div>
                <Button variant="primary" onClick={() => setConfirming(true)} disabled={domain.publish_paused}>
                  Siteyi ayır
                </Button>
              </div>
            )}
            {status.isolated && domain.runtime_type === "php" && (
              <div>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={domain.publish_paused}>
                  Ortak kullanıcıya geri al
                </Button>
              </div>
            )}
          </div>
        )}
      </PanelBody>

      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={() => change(confirming === true)}
        title={confirming ? "Site ayrılsın mı?" : "Ortak kullanıcıya dönülsün mü?"}
        description={
          confirming
            ? `${domain.domain_name} işlem sırasında kısa süre yanıt vermeyebilir. Ana sayfa geçişten sonra bozulursa panel değişikliği kendisi geri alır. Nginx'in okuyamadığı site dosyalarının okuma izni açılır. FTP ile posta klasörü artık görünmez.`
            : `${domain.domain_name} yeniden panelin yetkisiyle çalışır ve diğer sitelere erişebilir. Bunu yalnız site ayrı kullanıcıyla çalışamıyorsa yapın.`
        }
        confirmLabel={confirming ? "Siteyi ayır" : "Geri al"}
        destructive={confirming === false}
      />
    </Panel>
  );
}
