"use client";

import { ToolsCrumb } from "@/components/layout/AppShell";
import "@xterm/xterm/css/xterm.css";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandLineIcon } from "@heroicons/react/24/outline";
import { ApiError } from "@/lib/api";
import { security, type TerminalStatus } from "@/lib/security";
import { errorText, FormModal } from "@/components/features/docker/shared";
import { PasswordField, seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const COMMAND = "sudo bash /opt/studio-panel-installer/security-module.sh terminal on";

export default function TerminalPage() {
  const guard = useGuard(security.terminal, seconds(30));
  const [asking, setAsking] = useState(false);
  const [session, setSession] = useState<{ id: string; secondsLeft: number } | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const { reload } = guard;
  const finish = useCallback((reason: string) => {
    setSession(null);
    setEnded(reason);
    void reload();
  }, [reload]);

  return (
    <SecurityPage title="Web terminali" section={ToolsCrumb} guard={guard}>
      {(status) => (
        <>
          {ended && !session && <Note>{ended}</Note>}
          {session ? <Screen key={session.id} session={session} onEnd={finish} /> : <Closed status={status} onOpen={() => setAsking(true)} onStop={async () => { await security.stopTerminal(); await reload(); }} />}
          {asking && <OpenForm onClose={() => setAsking(false)} onStart={(id, secondsLeft) => { setEnded(null); setSession({ id, secondsLeft }); }} />}
        </>
      )}
    </SecurityPage>
  );
}

function Closed({ status, onOpen, onStop }: { status: TerminalStatus; onOpen: () => void; onStop: () => Promise<void> }) {
  if (!status.enabled) {
    return (
      <Panel>
        <EmptyState
          icon={CommandLineIcon}
          title="Web terminali kapalı"
          text="Panelden açılamaz. Kullanmak istiyorsanız sunucuya SSH ile bağlanıp şu komutu bir kez çalıştırın."
          action={<code className="sp-mono" style={{ overflowWrap: "anywhere", userSelect: "all" }}>{COMMAND}</code>}
        />
      </Panel>
    );
  }
  const blocked = !status.secure ? "Terminal yalnız HTTPS veya SSH tüneliyle açılır. Paneli alan adıyla ve HTTPS üzerinden açın."
    : !status.two_factor ? "Terminal için hesabınızda iki adımlı doğrulama açık olmalı." : null;
  return (
    <Panel>
      <PanelBody>
        <div className="sp-stack">
          <p>
            Kabuk <strong className="sp-mono">{status.user}</strong> hesabıyla açılır. Günlükleri ve servis durumunu okur; sudo ve Docker yetkisi yoktur. root işi için terminalde{" "}
            <code className="sp-mono">su -</code> yazıp root parolasını girin; sunucunuzda root parolası tanımlı değilse root işlerini SSH ile yapın.
          </p>
          <p className="sp-hint">Oturum en çok {status.lifetime / 60} dakika sürer, {status.idle / 60} dakika yazmazsanız kapanır. Kimin ne zaman açtığı işlem geçmişine yazılır, yazdıklarınız kaydedilmez.</p>
          {blocked && <Note tone="warn">{blocked} {status.secure && <Link href="/account">Hesap güvenliği</Link>}</Note>}
          {status.active && <Note tone="warn">Açık bir oturum var. Aynı anda tek oturum açılabilir.</Note>}
          <div className="sp-row">
            <Button variant="primary" onClick={onOpen} disabled={Boolean(blocked) || status.active}>Terminali aç</Button>
            {status.active && <Button onClick={() => void onStop()}>Açık oturumu kapat</Button>}
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}

function OpenForm({ onClose, onStart }: { onClose: () => void; onStart: (id: string, secondsLeft: number) => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  return (
    <FormModal title="Terminali aç" submitLabel="Aç" onClose={onClose} onSubmit={async () => { const started = await security.startTerminal({ password, code: code.trim(), cols: 100, rows: 28 }); onStart(started.id, started.seconds_left); }}>
      <PasswordField value={password} onChange={setPassword} />
      <Field label="Doğrulama kodu" hint="Doğrulama uygulamanızdaki 6 haneli kod.">
        <input className="sp-input sp-mono" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} />
      </Field>
    </FormModal>
  );
}

const encode = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

function Screen({ session, onEnd }: { session: { id: string; secondsLeft: number }; onEnd: (reason: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(session.secondsLeft);
  const [trouble, setTrouble] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const { id } = session;
    let dispose = () => {};

    void (async () => {
      // Sayfa açılana kadar indirilmez; terminal kütüphanesi yalnız burada gerekir.
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (abort.signal.aborted || !box.current) return;
      const terminal = new Terminal({ cols: 100, rows: 28, fontSize: 13, cursorBlink: true, fontFamily: "ui-monospace, Menlo, Consolas, monospace", theme: { background: "#11181f" } });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(box.current);

      // Tuşlar sırayla gider: önceki istek bitmeden yenisi gönderilmez, bu arada yazılanlar birikir.
      let queue = "";
      let sending = false;
      const flush = async () => {
        if (sending) return;
        sending = true;
        while (queue && !abort.signal.aborted) {
          const part = queue.slice(0, 20_000);
          queue = queue.slice(part.length);
          await security.writeTerminal(id, encode(part)).catch((err: unknown) => setTrouble(errorText(err)));
        }
        sending = false;
      };
      terminal.onData((data) => { queue += data; void flush(); });
      terminal.onResize(({ cols, rows }) => void security.resizeTerminal(id, cols, rows).catch(() => undefined));
      const observer = new ResizeObserver(() => fit.fit());
      observer.observe(box.current);
      terminal.focus();
      dispose = () => { observer.disconnect(); terminal.dispose(); };

      let after = 0;
      while (!abort.signal.aborted) {
        try {
          const chunk = await security.readTerminal(id, after, abort.signal);
          after = chunk.next;
          setLeft(chunk.seconds_left);
          setTrouble(null);
          if (chunk.data) terminal.write(decode(chunk.data));
          if (chunk.closed) return onEnd("Terminal oturumu kapandı.");
        } catch (err) {
          if (abort.signal.aborted) return;
          if (err instanceof ApiError && [401, 403, 404].includes(err.status)) return onEnd("Terminal oturumu kapandı.");
          setTrouble("Bağlantı koptu, yeniden deneniyor.");
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
    })();
    return () => {
      abort.abort();
      dispose();
      // Sayfadan çıkınca kabuk arkada açık kalmasın.
      void security.stopTerminal().catch(() => undefined);
    };
  }, [session, onEnd]);

  return (
    <Panel>
      <PanelHead title="studio-terminal" note={`${Math.ceil(left / 60)} dakika kaldı`} actions={<Button size="sm" onClick={() => onEnd("Terminali kapattınız.")}>Kapat</Button>} />
      {trouble && <div role="alert" style={{ padding: "10px 14px 0" }}><Note tone="warn">{trouble}</Note></div>}
      <div style={{ padding: 8, background: "#11181f" }}>
        <div ref={box} style={{ height: "min(62vh, 560px)" }} />
      </div>
    </Panel>
  );
}
