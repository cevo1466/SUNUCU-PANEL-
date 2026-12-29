"use client";

import type { ReactNode } from "react";
import { LockClosedIcon } from "@heroicons/react/24/outline";
import type { AppRelease, AppReleaseStatus } from "@/lib/api";
import { ModuleInlineInstall } from "@/components/features/modules/ModuleInlineInstall";
import { Badge, EmptyState } from "@/components/ui/Bits";
import { Panel } from "@/components/ui/Panel";

const STEPS: Record<Exclude<AppReleaseStatus, "live" | "failed">, string> = {
  queued: "Sırada",
  cloning: "Kaynak alınıyor",
  pulling: "İndiriliyor",
  copying: "Veri kopyalanıyor",
  building: "Derleniyor",
  starting: "Başlatılıyor",
  checking: "Kontrol ediliyor",
};

export const isUnfinished = (release: Pick<AppRelease, "status"> | null | undefined): boolean =>
  !!release && release.status !== "live" && release.status !== "failed";

/** `active`: şu an trafiği alan sürümün numarası; bilinmiyorsa undefined. */
export function ReleaseBadge({ release, active }: { release: AppRelease; active?: number | null }) {
  if (release.status === "failed") return <Badge tone="err">Başarısız</Badge>;
  if (release.status !== "live") return <Badge tone="info">{STEPS[release.status] ?? "Sürüyor"}</Badge>;
  if (active === undefined || active === release.id) return <Badge tone="ok">Yayında</Badge>;
  return <Badge>{release.trigger === "rollback" ? "Geri dönüldü" : "Önceki sürüm"}</Badge>;
}

export const KIND_LABELS: Record<string, string> = {
  dockerfile: "Dockerfile",
  next: "Next.js",
  nuxt: "Nuxt",
  node: "Node.js",
  spa: "Tek sayfa uygulaması (Vite, React, Vue)",
  static: "Statik site",
  django: "Django",
  fastapi: "FastAPI",
  python: "Python",
  laravel: "Laravel",
  php: "PHP",
  dotnet: "ASP.NET Core",
  "dotnet-publish": "ASP.NET Core (hazır yayın paketi)",
  "blazor-wasm": "Blazor WebAssembly (statik)",
  compose: "Docker Compose",
  package: "Mağaza uygulaması",
};

export const TRIGGER_LABELS: Record<AppRelease["trigger"], string> = {
  manual: "Elle",
  webhook: "GitHub",
  rollback: "Geri dönüş",
};

export function AccessNotice({ denied, reason, onReady }: { denied: boolean; reason?: string | null; onReady?: () => void | Promise<void> }): ReactNode {
  if (denied) {
    return (
      <Panel>
        <EmptyState icon={LockClosedIcon} title="Uygulama yayınlama kapalı" text={reason ?? "Uygulama işlemleri için yöneticinize başvurun."} />
      </Panel>
    );
  }
  return (
    <ModuleInlineInstall
      moduleId="apps-runtime"
      onReady={onReady}
      title="Uygulamalar modülü kurulu değil"
      description="ASP.NET Core, Node.js, Python, PHP, Docker Compose ve mağaza uygulamalarını yayınlamak için yetkisiz rootless Docker tabanlı Uygulamalar modülünü tek tıkla kurun. Mevcut siteleriniz kesilmez."
      installLabel="Uygulamalar modülünü kur"
    />
  );
}
