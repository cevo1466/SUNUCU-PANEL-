"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CubeIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  ShieldCheckIcon,
  SignalSlashIcon,
} from "@heroicons/react/24/outline";
import {
  ACTION_LABELS,
  isJobActive,
  modulesApi,
  STATE_LABELS,
  type ModuleAction,
  type ModuleItem,
  type ModuleJob,
} from "@/lib/modules";
import { errorText } from "@/components/features/docker/shared";
import { Badge, EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";
import { ModuleJobProgress } from "./ModuleJobProgress";

interface Props {
  moduleId: string;
  /** Kurulum tamamlandığında üst ekranı yeniler. */
  onReady?: () => void | Promise<void>;
  /** Sayfaya özel başlık (ör. "SSH güvenliğini yönetmek için güvenlik servisini kurun."). */
  title?: string;
  /** Sayfaya özel açıklama. */
  description?: string;
  /** Ana kurulum düğmesi etiketi (ör. "Güvenlik servisini kur"). */
  installLabel?: string;
  /** İsteğe bağlı hesap numarası (apps-account-runtime). */
  accountId?: number;
}

/**
 * Eksik veya durmuş bir modülün ilgili sayfasından (SSH, Güvenlik duvarı, Uygulamalar vb.)
 * terminal açmadan tek tıkla kurulmasını veya onarılmasını sağlar.
 * Sayfa yenilense veya başka sayfaya geçilse de sunucudaki aynı işi izlemeye devam eder.
 */
export function ModuleInlineInstall({ moduleId, onReady, title, description, installLabel, accountId }: Props) {
  const toast = useToast();
  const [item, setItem] = useState<ModuleItem | null>(null);
  const [runnerOk, setRunnerOk] = useState(true);
  const [job, setJob] = useState<ModuleJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withFail2ban, setWithFail2ban] = useState(false);
  const notifiedDone = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await modulesApi.detail(moduleId);
      setItem(res.module);
      setRunnerOk(res.runner.available);
      const latest = res.module.active_job ?? res.jobs[0] ?? null;
      if (latest && (isJobActive(latest) || latest.status === "partial" || latest.status === "failed" || latest.status === "rolled_back")) {
        setJob(latest);
      } else if (latest && latest.status === "succeeded" && job && isJobActive(job)) {
        setJob(latest);
      }
      setError(null);
      if (res.module.state === "installed_running" && onReady && notifiedDone.current !== "ready") {
        notifiedDone.current = "ready";
        await onReady();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [moduleId, onReady, job]);

  useEffect(() => {
    void load();
  }, [load]);

  // İş sürerken 2 saniyede bir gerçek durumu izle (sayfa yenilense de sürer).
  useEffect(() => {
    if (!job || !isJobActive(job)) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await modulesApi.job(job.id);
        setJob(res.job);
        if (!isJobActive(res.job)) {
          if (res.job.status === "succeeded") {
            toast.ok("Modül hazır", item?.name ?? moduleId);
            await load();
            if (onReady) await onReady();
          } else if (res.job.status === "partial") {
            toast.info("Kısmi kurulum", res.job.error ?? "Ana servis çalışıyor, ek bileşen tamamlanamadı.");
            await load();
            if (onReady) await onReady();
          } else {
            await load();
          }
        }
      } catch {
        /* geçici ağ hatasında polling sürer */
      }
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [job, item?.name, moduleId, load, onReady, toast]);

  async function trigger(action: ModuleAction) {
    setBusy(true);
    setError(null);
    try {
      const key = `${moduleId}:${action}:${accountId ?? "local"}:${Math.floor(Date.now() / 10_000)}`;
      const res = await modulesApi.act(moduleId, {
        action,
        options: {
          ...(moduleId === "security-guard" ? { with_fail2ban: withFail2ban } : {}),
          ...(accountId ? { account_id: accountId } : {}),
        },
        idempotency_key: key,
      });
      setJob(res.job);
      toast.info(res.deduplicated ? "Kurulum zaten sürüyor" : "İşlem başlatıldı", "Başka sayfaya geçebilirsiniz; işlem sunucuda sürer.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <Panel>
        <LoadingRow label="Modül durumu denetleniyor" />
      </Panel>
    );
  }

  if (!item) {
    return (
      <Panel>
        <PanelBody>
          <Note tone="err">{error ?? "Modül durumu okunamadı."}</Note>
        </PanelBody>
      </Panel>
    );
  }

  const stateMeta = STATE_LABELS[item.state];
  const active = isJobActive(job);
  const Icon =
    item.state === "disconnected"
      ? SignalSlashIcon
      : item.state === "unauthorized"
        ? LockClosedIcon
        : item.state === "partial" || item.state === "installed_stopped"
          ? ExclamationTriangleIcon
          : moduleId.startsWith("apps")
            ? CubeIcon
            : ShieldCheckIcon;

  const primaryAction = item.primary_action;
  const primaryText =
    primaryAction === "install" && installLabel
      ? installLabel
      : primaryAction
        ? ACTION_LABELS[primaryAction]
        : null;

  const heading =
    item.state === "not_installed"
      ? (title ?? `${item.name} kurulu değil`)
      : item.state === "installed_stopped"
        ? `${item.name} kurulu ama durmuş`
        : item.state === "disconnected"
          ? `${item.name} bağlantısı kesildi`
          : item.state === "partial"
            ? `${item.name} kısmi kurulum durumunda`
            : item.state === "insufficient_resources"
              ? `${item.name} için sunucu kaynakları yetersiz`
              : item.state === "unauthorized"
                ? `${item.name} için yetki yok`
                : `${item.name}: ${stateMeta.label}`;

  return (
    <Panel>
      <PanelBody>
        <div className="sp-stack" style={{ gap: 12 }}>
          <EmptyState
            icon={Icon}
            title={heading}
            text={item.state_detail || description || item.description}
            action={
              <div className="sp-stack" style={{ gap: 10, alignItems: "center", width: "100%", maxWidth: 520 }}>
                <div className="sp-row" style={{ gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                  <Badge tone={stateMeta.tone}>{stateMeta.label}</Badge>
                  <Badge tone="neutral">{item.target_label}</Badge>
                </div>

                {item.state === "disconnected" && (
                  <Note tone="warn">
                    Bağlantı hatasında otomatik yeniden kurulum yapılmaz. Önce servis durumunu denetleyin veya onarımı başlatın.
                  </Note>
                )}

                {item.target === "linux-host" && !runnerOk && !active && (
                  <Note tone="warn">
                    Sunucu modül yürütücüsü henüz yanıt vermiyor. Temiz kurulum veya v3.1.0 güncellemesi sonrası otomatik olarak hazır hale gelir.
                  </Note>
                )}

                {moduleId === "security-guard" && item.state === "not_installed" && !active && (
                  <label className="sp-check" style={{ textAlign: "left", maxWidth: 460 }}>
                    <input
                      type="checkbox"
                      checked={withFail2ban}
                      onChange={(event) => setWithFail2ban(event.target.checked)}
                    />
                    <span>
                      <strong>Fail2ban saldırı engellemeyi de kur (isteğe bağlı)</strong>
                      <br />
                      <span className="sp-hint">
                        Güvenlik duvarı kuralları ve web terminali otomatik açılmaz; SSH portu ve mevcut siteler korunur.
                      </span>
                    </span>
                  </label>
                )}

                {error && (
                  <div role="alert" style={{ width: "100%" }}>
                    <Note tone="err">{error}</Note>
                  </div>
                )}

                {job && (
                  <div style={{ width: "100%", textAlign: "left" }}>
                    <ModuleJobProgress job={job} />
                  </div>
                )}

                <div className="sp-row" style={{ gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                  {primaryAction && primaryText && (
                    <Button
                      variant="primary"
                      loading={busy}
                      disabled={active || (item.target === "linux-host" && !runnerOk)}
                      aria-busy={active || busy}
                      onClick={() => void trigger(primaryAction)}
                    >
                      {active ? "Kurulum sürüyor..." : primaryText}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>
                    Durumu yenile
                  </Button>
                  <Link href="/tools/modules" className="sp-btn sp-btn--ghost sp-btn--sm">
                    Modül Merkezi
                  </Link>
                </div>
              </div>
            }
          />
        </div>
      </PanelBody>
    </Panel>
  );
}
