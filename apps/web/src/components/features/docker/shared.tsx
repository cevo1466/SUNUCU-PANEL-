"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, type DockerKind } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Field, Note } from "@/components/ui/Bits";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

export function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : "Panele ulaşılamadı.";
}

/** Listeyi okur, açık kaldıkça yeniler. Hata olursa son okunan liste ekranda kalır. */
export function usePolled<T>(read: () => Promise<T>, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = await read();
      if (ticket !== latest.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (ticket === latest.current) setError(errorText(err));
    }
  }, [read]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) await reload();
      if (!stopped) timer = setTimeout(tick, everyMs);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [reload, everyMs]);

  return { data, error, reload };
}

export function ListError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div style={{ padding: "12px 14px 0" }} role="alert">
      <Note tone="warn">Liste yenilenemedi: {error}</Note>
    </div>
  );
}

/** İşlemi yapar, sonucunu bildirir, listeyi yeniler. */
export function useAction(reload: () => Promise<void>) {
  const toast = useToast();
  return useCallback(
    async (run: () => Promise<unknown>, done: string, failed: string, detail: string) => {
      try {
        await run();
        toast.ok(done, detail);
      } catch (error) {
        toast.error(failed, errorText(error));
      }
      await reload();
    },
    [reload, toast],
  );
}

export const removeResource = (kind: DockerKind, id: string, serverId?: number | null) => () =>
  api.deleteDockerResource(kind, id, serverId);

export function FormModal({
  title,
  submitLabel,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  submitLabel: string;
  onClose: () => void;
  /** Hata fırlatırsa pencere açık kalır ve ileti formda görünür. */
  onSubmit: () => Promise<void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      onClose();
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      locked={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button variant="primary" type="submit" form="docker-form" loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id="docker-form" className="sp-stack" onSubmit={submit} noValidate>
        {error && (
          <div role="alert">
            <Note tone="warn">{error}</Note>
          </div>
        )}
        {children}
      </form>
    </Modal>
  );
}

/** Tek alanlı ad formu: veri alanı ve ağ. */
export function NameForm({
  title,
  hint,
  onClose,
  onSave,
}: {
  title: string;
  hint: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  return (
    <FormModal title={title} submitLabel="Oluştur" onClose={onClose} onSubmit={() => onSave(name.trim())}>
      <Field label="Ad" hint={hint}>
        <input
          className="sp-input sp-mono"
          value={name}
          maxLength={41}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </FormModal>
  );
}
