"use client";

import { useCallback, useEffect, useState } from "react";
import { BoltIcon, ClipboardIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type SiteRedis } from "@/lib/api";
import { formatBytes, formatDateTime, percentOf, thresholdOf } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, Field, LoadingRow, Meter, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");

/** wp-config.php'ye eklenecek satırlar; "Redis Object Cache" eklentisinin sabitleri. */
const wordpressConfig = (redis: SiteRedis) =>
  [
    "define('WP_REDIS_SCHEME', 'unix');",
    `define('WP_REDIS_PATH', '${redis.socket}');`,
    `define('WP_REDIS_PASSWORD', '${redis.password ?? "PAROLA"}');`,
  ].join("\n");

export function RedisManager({ domainId }: { domainId: number }) {
  const toast = useToast();
  const [redis, setRedis] = useState<SiteRedis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memory, setMemory] = useState("64");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState<"password" | "remove" | null>(null);

  const apply = useCallback((next: SiteRedis) => {
    setRedis(next);
    setMemory(String(next.memory_mb ?? Math.min(64, next.max_memory_mb)));
  }, []);
  const load = useCallback(async () => {
    try {
      apply((await api.getRedis(domainId)).redis);
      setError(null);
    } catch (err) {
      setError(message(err));
    }
  }, [apply, domainId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<{ redis: SiteRedis }>, done: string) {
    setBusy(true);
    try {
      apply((await work()).redis);
      toast.ok(done);
    } catch (err) {
      toast.error("İşlem tamamlanmadı", message(err));
    } finally {
      setBusy(false);
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.ok("Kopyalandı");
    } catch {
      toast.error("Kopyalanamadı", "Metni seçip elle kopyalayın.");
    }
  }

  const memoryMb = /^\d{2,5}$/.test(memory.trim()) ? Number(memory) : null;
  const total = redis?.stats ? redis.stats.hits + redis.stats.misses : 0;

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <BoltIcon aria-hidden="true" />
            Redis önbelleği
          </>
        }
        actions={
          redis?.enabled ? (
            <Badge tone={redis.stats ? "ok" : "err"}>{redis.stats ? "Çalışıyor" : "Yanıt vermiyor"}</Badge>
          ) : undefined
        }
      />
      <PanelBody>
        {error ? (
          <Note tone="warn">
            Redis bilgisi okunamadı: {error}{" "}
            <Button size="sm" onClick={() => void load()}>
              Yeniden dene
            </Button>
          </Note>
        ) : !redis ? (
          <LoadingRow label="Redis bilgisi okunuyor" />
        ) : (
          <div className="sp-stack">
            <p className="sp-hint">
              Bu siteye özel, parolalı bir önbellek. Başka siteler erişemez. Bellekte tutulur: sunucu yeniden başlayınca boşalır,
              kalıcı veri için kullanmayın.
            </p>

            {redis.shared_files.length > 0 && (
              <Note tone="warn">
                <strong>Site hâlâ ortak Redis&apos;e bağlanıyor olabilir.</strong> Adresi şu dosyalarda geçiyor:{" "}
                <span className="sp-mono">{redis.shared_files.join(", ")}</span>. Buradan siteye özel Redis&apos;i açıp dosyadaki
                bağlantıyı değiştirin. Ortak Redis yönetici kapatana kadar çalışır.
              </Note>
            )}

            {!redis.available && !redis.enabled ? (
              <Note tone="info">
                Redis yalnız kendi sistem kullanıcısıyla çalışan PHP sitelerinde açılır. Önce Runtime sekmesinden PHP&apos;yi seçip
                siteyi yayınlayın.
              </Note>
            ) : (
              <>
                {redis.enabled && redis.stats && (
                  <>
                    <Meter
                      label="Bellek"
                      percent={percentOf(redis.stats.used_bytes, redis.stats.max_bytes)}
                      valueText={`${formatBytes(redis.stats.used_bytes)} / ${formatBytes(redis.stats.max_bytes)}`}
                      threshold={thresholdOf(percentOf(redis.stats.used_bytes, redis.stats.max_bytes))}
                    />
                    <p className="sp-hint">
                      {redis.stats.keys.toLocaleString("tr")} anahtar · {redis.stats.clients} bağlantı ·{" "}
                      {total ? `isabet %${Math.round((redis.stats.hits / total) * 100)}` : "henüz okuma yok"} ·{" "}
                      {redis.stats.evicted.toLocaleString("tr")} anahtar yer açmak için silindi
                    </p>
                  </>
                )}

                {redis.enabled && (
                  <>
                    <Field label="Soket yolu" hint="Kullanıcı adı gerekmez; port yoktur.">
                      <input className="sp-input sp-mono" readOnly value={redis.socket ?? ""} />
                    </Field>
                    <Field
                      label="Parola"
                      hint={
                        redis.password
                          ? `Son değişiklik: ${formatDateTime(redis.rotated_at!)}`
                          : "Redis yedekten kuruldu; panel yalnız parolanın özetini biliyor. Site eski parolayla bağlanır. Görmek için parolayı yenileyin."
                      }
                    >
                      <input
                        className="sp-input sp-mono"
                        readOnly
                        type={shown ? "text" : "password"}
                        value={redis.password ?? ""}
                        autoComplete="off"
                      />
                    </Field>
                    <div className="sp-row">
                      {redis.password && (
                        <>
                          <Button size="sm" onClick={() => setShown(!shown)} aria-pressed={shown}>
                            {shown ? "Parolayı gizle" : "Parolayı göster"}
                          </Button>
                          <Button size="sm" onClick={() => void copy(redis.password!)}>
                            <ClipboardIcon aria-hidden="true" />
                            Parolayı kopyala
                          </Button>
                          <Button size="sm" onClick={() => void copy(wordpressConfig(redis))}>
                            <ClipboardIcon aria-hidden="true" />
                            WordPress ayarını kopyala
                          </Button>
                        </>
                      )}
                      <Button size="sm" onClick={() => setConfirming("password")} disabled={busy}>
                        Parolayı yenile
                      </Button>
                    </div>
                  </>
                )}

                <Field
                  label="Bellek sınırı (MB)"
                  hint={`16 ile ${Math.max(redis.max_memory_mb, redis.memory_mb ?? 0)} arasında. Dolunca en eski kullanılan anahtarlar silinir.`}
                >
                  <input className="sp-input" inputMode="numeric" value={memory} onChange={(event) => setMemory(event.target.value)} />
                </Field>
                <div className="sp-row">
                  {redis.enabled ? (
                    <>
                      <Button
                        variant="primary"
                        loading={busy}
                        disabled={memoryMb === null || memoryMb === redis.memory_mb}
                        onClick={() => void run(() => api.setRedisMemory(domainId, memoryMb!), "Bellek sınırı değişti")}
                      >
                        Sınırı kaydet
                      </Button>
                      <Button variant="danger" disabled={busy} onClick={() => setConfirming("remove")}>
                        Redis&apos;i kapat
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="primary"
                      loading={busy}
                      disabled={memoryMb === null}
                      onClick={() => void run(() => api.enableRedis(domainId, memoryMb!), "Redis açıldı")}
                    >
                      Redis&apos;i aç
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </PanelBody>

      <ConfirmDialog
        open={confirming === "password"}
        onClose={() => setConfirming(null)}
        title="Redis parolasını yenile"
        description="Site yeni parola ayar dosyasına yazılana kadar Redis'e bağlanamaz. Önbellek silinmez."
        confirmLabel="Yenile"
        destructive={false}
        onConfirm={() => run(() => api.rotateRedisPassword(domainId), "Parola yenilendi")}
      />
      <ConfirmDialog
        open={confirming === "remove"}
        onClose={() => setConfirming(null)}
        title="Redis'i kapat"
        description="Önbellekteki veriler silinir ve siteniz Redis'e bağlanamaz. Önce sitenin ayarından Redis'i çıkarın."
        confirmLabel="Kapat"
        onConfirm={() =>
          run(async () => {
            await api.disableRedis(domainId);
            return api.getRedis(domainId);
          }, "Redis kapatıldı")
        }
      />
    </Panel>
  );
}
