"use client";

import type { ReactNode } from "react";
import { CubeIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import type { AppRelease, AppReleaseStatus } from "@/lib/api";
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
  compose: "Docker Compose",
  package: "Mağaza uygulaması",
};

export const TRIGGER_LABELS: Record<AppRelease["trigger"], string> = {
  manual: "Elle",
  webhook: "GitHub",
  rollback: "Geri dönüş",
};

export function AccessNotice({ denied, reason }: { denied: boolean; reason?: string | null }): ReactNode {
  return (
    <Panel>
      {denied ? (
        <EmptyState icon={LockClosedIcon} title="Uygulama yayınlama kapalı" text={reason ?? "Uygulama işlemleri için yöneticinize başvurun."} />
      ) : (
        <EmptyState
          icon={CubeIcon}
          title="Uygulamalar modülü kapalı"
          text="Açmak için sunucuda panelin kurulu olduğu klasörde şu komutu çalıştırın: sudo bash apps-module.sh enable"
        />
      )}
    </Panel>
  );
}
