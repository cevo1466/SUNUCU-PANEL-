"use client";

import { useState } from "react";
import { CheckIcon, ClipboardDocumentIcon } from "@heroicons/react/24/outline";
import { Button, type ButtonProps } from "./button";
import { useToast } from "./Toast";

/** Panoya yazma izni yoksa sessiz kalmaz; metni elle kopyalamayı söyler. */
export function CopyButton({ text, label = "Kopyala", ...rest }: { text: string | (() => Promise<string>); label?: string } & Omit<ButtonProps, "children" | "onClick">) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  return (
    <Button
      {...rest}
      loading={state === "busy"}
      onClick={async () => {
        setState("busy");
        try {
          await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
          setState("done");
          setTimeout(() => setState("idle"), 2000);
        } catch {
          setState("idle");
          toast.error("Kopyalanamadı", "Tarayıcı panoya yazmaya izin vermedi. Metni seçip elle kopyalayın.");
        }
      }}
    >
      {state === "done" ? <CheckIcon aria-hidden="true" /> : <ClipboardDocumentIcon aria-hidden="true" />}
      {state === "done" ? "Kopyalandı" : label}
    </Button>
  );
}
