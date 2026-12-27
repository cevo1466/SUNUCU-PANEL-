"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ClipboardIcon, DevicePhoneMobileIcon } from "@heroicons/react/24/outline";
import { encode } from "uqr";
import { api, ApiError, type AccountSecurity } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

type Step =
  | { name: "password" }
  | { name: "scan"; secret: string; uri: string }
  | { name: "codes"; codes: string[] }
  | { name: "confirm"; action: "disable" | "renew" };

const TITLES: Record<Step["name"], string> = {
  password: "İki adımlı girişi aç",
  scan: "Uygulamaya ekle",
  codes: "Kurtarma kodlarını sakla",
  confirm: "Kimliğinizi doğrulayın",
};

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamadı.");

/** Karekod iki temada da beyaz zeminde durur; koyu zeminde telefonlar okuyamaz. */
function QrCode({ text }: { text: string }) {
  const { path, size } = useMemo(() => {
    const qr = encode(text, { border: 2 });
    let d = "";
    qr.data.forEach((row, y) => row.forEach((dark, x) => dark && (d += `M${x} ${y}h1v1h-1z`)));
    return { path: d, size: qr.size };
  }, [text]);
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={196}
      height={196}
      role="img"
      aria-label="Doğrulama uygulaması için karekod"
      shapeRendering="crispEdges"
      style={{ background: "#fff", borderRadius: "var(--sp-radius)", alignSelf: "center" }}
    >
      <path d={path} fill="#000" />
    </svg>
  );
}

export function TwoFactorPanel({
  status,
  onChange,
}: {
  status: AccountSecurity["two_factor"];
  onChange: () => Promise<void>;
}) {
  const toast = useToast();
  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open(next: Step | null) {
    setStep(next);
    setPassword("");
    setCode("");
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!step) return;
    setBusy(true);
    setError(null);
    try {
      if (step.name === "password") {
        open({ name: "scan", ...(await api.setupTwoFactor(password)) });
      } else if (step.name === "scan") {
        open({ name: "codes", codes: (await api.enableTwoFactor(code)).recovery_codes });
        await onChange();
      } else if (step.name === "confirm" && step.action === "renew") {
        open({ name: "codes", codes: (await api.renewRecoveryCodes({ password, code })).recovery_codes });
        await onChange();
      } else if (step.name === "confirm") {
        await api.disableTwoFactor({ password, code });
        open(null);
        toast.ok("İki adımlı giriş kapatıldı", "Hesabınızı artık yalnız parolanız koruyor.");
        await onChange();
      }
    } catch (err) {
      setError(errorText(err));
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.ok("Kopyalandı", what);
    } catch {
      toast.error("Kopyalanamadı", "Tarayıcı izin vermedi; metni elle seçip kopyalayın.");
    }
  }

  const codeField = (
    <Field label="Doğrulama kodu" hint={
        step?.name === "confirm"
          ? "Uygulamanın gösterdiği 6 haneli kod. Telefonunuz yoksa bir kurtarma kodu yazın."
          : "Uygulamanın gösterdiği 6 haneli kod."
      }>
      <input
        className="sp-input sp-mono"
        required
        // Parola alanının yerine geldiğinde; "confirm" adımında odak parolada kalır.
        autoFocus={step?.name === "scan"}
        minLength={6}
        maxLength={24}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        autoComplete="one-time-code"
        spellCheck={false}
      />
    </Field>
  );
  const passwordInput = (
    <Field label="Parolanız">
      <input
        className="sp-input"
        type="password"
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        autoComplete="current-password"
      />
    </Field>
  );

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <DevicePhoneMobileIcon aria-hidden="true" />
            İki adımlı giriş
          </>
        }
        actions={<Badge tone={status.enabled ? "ok" : "warn"}>{status.enabled ? "Açık" : "Kapalı"}</Badge>}
      />
      <PanelBody>
        <div className="sp-stack">
          {status.enabled ? (
            <>
              <p className="sp-hint">
                Girişte parolanızdan sonra telefonunuzdaki kod da sorulur. {formatDate(status.enabled_at)} tarihinde
                açıldı; {status.recovery_codes_left} kurtarma kodunuz kaldı.
              </p>
              {status.recovery_codes_left < 3 && (
                <Note tone="warn">
                  Kurtarma kodlarınız bitmek üzere. Yenilerini oluşturun; telefonunuzu kaybederseniz başka türlü
                  giremezsiniz.
                </Note>
              )}
              <div className="sp-row">
                <Button size="sm" onClick={() => open({ name: "confirm", action: "renew" })}>
                  Kurtarma kodlarını yenile
                </Button>
                <Button size="sm" variant="ghost" onClick={() => open({ name: "confirm", action: "disable" })}>
                  İki adımlı girişi kapat
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="sp-hint">
                Parolanız ele geçse bile telefonunuzdaki kod olmadan panele girilemez. Google Authenticator, Aegis
                veya 1Password gibi bir doğrulama uygulaması yeterlidir.
              </p>
              <div>
                <Button variant="primary" onClick={() => open({ name: "password" })}>
                  İki adımlı girişi aç
                </Button>
              </div>
            </>
          )}
        </div>
      </PanelBody>

      <Modal open={step !== null} onClose={() => open(null)} title={step ? TITLES[step.name] : ""} locked={busy || step?.name === "codes"}>
        {step?.name === "codes" ? (
          <div className="sp-stack">
            <Note tone="warn">
              Bu kodlar yalnız şimdi gösterilir. Telefonunuzu kaybederseniz her biriyle bir kez girebilirsiniz.
            </Note>
            <pre className="sp-code">{step.codes.join("\n")}</pre>
            <div className="sp-row">
              <Button autoFocus onClick={() => copy(step.codes.join("\n"), "Kurtarma kodları")}>
                <ClipboardIcon aria-hidden="true" />
                Kopyala
              </Button>
              <Button variant="primary" onClick={() => open(null)}>
                Sakladım
              </Button>
            </div>
          </div>
        ) : (
          <form className="sp-stack" onSubmit={submit}>
            {error && (
              <div role="alert">
                <Note tone="err">{error}</Note>
              </div>
            )}
            {step?.name === "password" && passwordInput}
            {step?.name === "scan" && (
              <>
                <p className="sp-hint">Doğrulama uygulamanızla karekodu okutun, sonra gösterdiği kodu yazın.</p>
                <QrCode text={step.uri} />
                <div className="sp-row">
                  <span className="sp-hint">Bu telefondan kuruyorsanız veya karekod okunmuyorsa anahtar:</span>
                  <strong className="sp-mono" style={{ overflowWrap: "anywhere" }}>
                    {step.secret}
                  </strong>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => copy(step.secret, "Kurulum anahtarı")}
                    type="button"
                    aria-label="Anahtarı kopyala"
                  >
                    <ClipboardIcon aria-hidden="true" />
                  </Button>
                </div>
                {codeField}
              </>
            )}
            {step?.name === "confirm" && (
              <>
                <p className="sp-hint">
                  {step.action === "disable"
                    ? "Kapattıktan sonra hesabınızı yalnız parolanız korur."
                    : "Yeni kodlar oluşturulunca eskileri geçersiz olur."}
                </p>
                {passwordInput}
                {codeField}
              </>
            )}
            <div>
              <Button
                type="submit"
                variant={step?.name === "confirm" && step.action === "disable" ? "danger" : "primary"}
                loading={busy}
              >
                {step?.name === "password"
                  ? "Devam et"
                  : step?.name === "scan"
                    ? "İki adımlı girişi aç"
                    : step?.name === "confirm" && step.action === "disable"
                      ? "İki adımlı girişi kapat"
                      : "Yeni kodlar oluştur"}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </Panel>
  );
}
