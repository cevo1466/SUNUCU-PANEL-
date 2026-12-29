"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRightIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { ApiError } from "@/lib/api";
import {
  ruleDiff,
  security,
  type FirewallChange,
  type FirewallPreview,
  type PendingChange,
} from "@/lib/security";
import { errorText } from "@/components/features/docker/shared";
import { ModuleInlineInstall } from "@/components/features/modules/ModuleInlineInstall";
import { PageHeader, ToolsCrumb, useShell } from "@/components/layout/AppShell";
import { EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

export const seconds = (value: number) => value * 1000;

/** Açık kaldıkça yenilenen veri; servis kurulu değilse `absent` olur. */
export function useGuard<T>(read: () => Promise<T>, everyMs = 15_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [absent, setAbsent] = useState(false);

  const reload = useCallback(async () => {
    try {
      setData(await read());
      setError(null);
      setAbsent(false);
    } catch (err) {
      setAbsent(err instanceof ApiError && err.status === 503);
      setError(errorText(err));
    }
  }, [read]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, everyMs);
    return () => window.clearInterval(timer);
  }, [reload, everyMs]);

  return { data, error, absent, reload };
}

/** Sunucu genelindeki (yalnız yöneticinin gördüğü) sayfaların ortak kabuğu: yetki, kurulu değil ve okunamadı durumları. */
export function SecurityPage<T>({
  title,
  section,
  guard,
  actions,
  installPrompt,
  children,
}: {
  title: string;
  /** Başka bölüme ait sayfanın üst bağlantısı; verilmezse Güvenlik Merkezi. */
  section?: ReactNode;
  guard: { data: T | null; error: string | null; absent: boolean; reload?: () => Promise<void> };
  actions?: ReactNode;
  installPrompt?: { title?: string; description?: string; installLabel?: string };
  children: (data: T) => ReactNode;
}) {
  return (
    <>
      <PageHeader title={title} breadcrumb={section ?? <>{ToolsCrumb}<ChevronRightIcon aria-hidden="true" /><Link href="/security">Güvenlik Merkezi</Link></>} actions={guard.data && !guard.absent ? actions : undefined} />
      <Guarded guard={guard} installPrompt={installPrompt}>{children}</Guarded>
    </>
  );
}

function Guarded<T>({
  guard,
  installPrompt,
  children,
}: {
  guard: { data: T | null; error: string | null; absent: boolean; reload?: () => Promise<void> };
  installPrompt?: { title?: string; description?: string; installLabel?: string };
  children: (data: T) => ReactNode;
}) {
  const { user } = useShell();
  if (user && user.role !== "admin") {
    return (
      <Panel>
        <EmptyState icon={LockClosedIcon} title="Bu sayfa yalnız yöneticiye açık" />
      </Panel>
    );
  }
  if (guard.absent) return <NotInstalled onReady={guard.reload} {...installPrompt} />;
  if (!guard.data) {
    return <Panel>{guard.error ? <div style={{ padding: 14 }} role="alert"><Note tone="err">Kontrol edilemedi: {guard.error}</Note></div> : <LoadingRow label="Sunucudan okunuyor" />}</Panel>;
  }
  return (
    <div className="sp-stack">
      {guard.error && (
        <div role="alert">
          <Note tone="warn">Yenilenemedi, son okunan bilgi görünüyor: {guard.error}</Note>
        </div>
      )}
      {children(guard.data)}
    </div>
  );
}

export function NotInstalled({
  onReady,
  title,
  description,
  installLabel,
}: {
  onReady?: () => void | Promise<void>;
  title?: string;
  description?: string;
  installLabel?: string;
} = {}) {
  return (
    <ModuleInlineInstall
      moduleId="security-guard"
      onReady={onReady}
      title={title ?? "Güvenlik servisi bu sunucuda kurulu değil"}
      description={
        description ??
        "Güvenlik duvarı, SSH güvenliği ve saldırı korumalarını tek tıkla kurun. Hiçbir açık portu kapatmaz; web terminali kendiliğinden açılmaz."
      }
      installLabel={installLabel ?? "Güvenlik servisini kur"}
    />
  );
}

/** Onay bekleyen değişiklik: süre dolarsa sunucu eski kurallara kendisi döner. */
export function PendingBanner({ pending, reload }: { pending: PendingChange | null; reload: () => Promise<void> }) {
  const toast = useToast();
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const token = pending?.token;
  const start = pending?.seconds ?? 0;

  useEffect(() => {
    if (!token) return;
    const end = Date.now() + start * 1000;
    const tick = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 500);
    // Süre dolunca geri dönülmüş durumu göster.
    const refresh = window.setTimeout(() => void reload(), start * 1000 + 3_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(refresh);
    };
  }, [token, start, reload]);

  if (!pending) return null;

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.ok(done);
    } catch (err) {
      toast.error("İşlem yapılamadı", errorText(err));
    }
    await reload();
    setBusy(false);
  }

  return (
    <div role="alert">
      <Note tone="warn">
        <div className="sp-stack" style={{ gap: 10 }}>
          <div>
            <strong>{pending.summary}, onayınızı bekliyor.</strong> Siteniz ve SSH bağlantınız çalışıyorsa kalıcı yapın.{" "}
            {left > 0 ? `${left} saniye içinde onaylamazsanız sunucu eski kurallara kendisi döner.` : "Süre doldu, eski kurallara dönülüyor."}
          </div>
          <div className="sp-row">
            <Button variant="primary" size="sm" loading={busy} disabled={left === 0} onClick={() => run(() => security.confirm(pending.token), "Değişiklik kalıcı oldu")}>
              Erişimim var, kalıcı yap
            </Button>
            <Button size="sm" disabled={busy} onClick={() => run(security.rollback, "Eski kurallara dönüldü")}>
              Şimdi geri al
            </Button>
          </div>
        </div>
      </Note>
    </div>
  );
}

/** Uygulamadan önce ne değişeceğini gösterir. */
export function useFirewallChange(reload: () => Promise<void>) {
  const toast = useToast();
  const [waiting, setWaiting] = useState<{ change: FirewallChange; preview: FirewallPreview } | null>(null);

  /** Önizlemeyi açar; kural geçersizse hatayı fırlatır, form onu gösterir. */
  const propose = useCallback(async (change: FirewallChange) => setWaiting({ change, preview: await security.preview(change) }), []);
  const proposeNow = useCallback(
    (change: FirewallChange) => propose(change).catch((err: unknown) => toast.error("Bu değişiklik yapılamaz", errorText(err))),
    [propose, toast],
  );
  const dialog = waiting && (
    <ChangeDialog {...waiting} onClose={() => setWaiting(null)} reload={reload} />
  );
  return { propose, proposeNow, dialog };
}

function ChangeDialog({ change, preview, onClose, reload }: { change: FirewallChange; preview: FirewallPreview; onClose: () => void; reload: () => Promise<void> }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsPassword = change.kind === "disable";
  const diff = ruleDiff(preview.before, preview.after);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const result = await security.apply(change, preview.revision, needsPassword ? password : undefined);
      if (!result.pending) toast.ok(result.summary);
      onClose();
      await reload();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Değişikliği uygula"
      locked={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button variant={needsPassword ? "danger" : "primary"} type="submit" form="firewall-change" loading={busy} disabled={needsPassword && !password}>
            Uygula
          </Button>
        </>
      }
    >
      <form
        id="firewall-change"
        className="sp-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void apply();
        }}
      >
        {error && (
          <div role="alert">
            <Note tone="err">{error}</Note>
          </div>
        )}
        <p>
          Uygulanacak değişiklik: <strong>{preview.summary}</strong>
        </p>
        {preview.warnings.map((text) => (
          <Note key={text} tone="warn">
            {text}
          </Note>
        ))}
        {preview.needs_confirm && (
          <Note>Kural hemen uygulanır ve 2 dakika içinde sizden onay beklenir. Onay gelmezse sunucu eski kurallara kendisi döner.</Note>
        )}
        {diff.length > 0 && (
          <details>
            <summary className="sp-hint" style={{ cursor: "pointer" }}>
              Kurallardaki fark ({diff.length} satır)
            </summary>
            <pre className="sp-mono" style={{ maxHeight: 220, overflow: "auto", fontSize: 11, margin: "8px 0 0" }}>
              {diff.map((line) => `${line.sign} ${line.text}`).join("\n")}
            </pre>
          </details>
        )}
        {needsPassword && (
          <Field label="Panel parolanız">
            <input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
        )}
      </form>
    </Modal>
  );
}

/** Parola isteyen SSH işlemleri için tek alan. */
export function PasswordField({ value, onChange, hint = "Sunucuya erişim verdiği için yeniden sorulur." }: { value: string; onChange: (value: string) => void; hint?: string }) {
  return (
    <Field label="Panel parolanız" hint={hint}>
      <input className="sp-input" type="password" autoComplete="current-password" value={value} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}
