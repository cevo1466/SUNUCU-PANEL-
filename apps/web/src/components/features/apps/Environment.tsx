"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type AccountRuntime, type AppDetail } from "@/lib/api";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useAction } from "@/components/features/docker/shared";
import { isUnfinished } from "./shared";

export const accountCommand = (id: number) => `sudo bash /opt/studio-panel-installer/apps-accounts.sh enable ${id}`;

/** Yalnız yönetici: uygulamayı ortak ortam ile müşterinin kendi ortamı arasında taşır. */
export function Environment({ app, reload }: { app: AppDetail; reload: () => Promise<void> }) {
  const act = useAction(reload);
  const [account, setAccount] = useState<AccountRuntime | null>(null);
  const [asking, setAsking] = useState<"move" | "undo" | "drop" | null>(null);
  useEffect(() => {
    if (app.user_id === null) return;
    api.accountRuntimes().then((result) => setAccount(result.accounts.find((item) => item.id === app.user_id) ?? null), () => undefined);
  }, [app.user_id]);
  if (app.server_id) return null;

  const own = app.runtime !== null;
  const to = own ? ("shared" as const) : ("account" as const);
  const name = (runtime: boolean) => (runtime ? "müşterinin ayrı ortamı" : "ortak ortam");
  const busy = app.move_pending || isUnfinished(app.releases[0]);
  const blocked = own
    ? null
    : app.user_id === null
      ? "Yöneticinin uygulamaları ortak ortamda çalışır. Ayrı ortam için uygulamayı önce bir müşteriye verin."
      : account?.state === "off"
        ? "Bu müşterinin ayrı ortamı açık değil."
        : null;

  return (
    <Panel>
      <PanelHead title="Çalışma ortamı" actions={<Badge tone={own ? "ok" : "neutral"}>{own ? "Ayrı ortam" : "Ortak ortam"}</Badge>} />
      <PanelBody>
        <div className="sp-stack">
          {app.move_pending ? (
            <Note>Uygulama taşınıyor. Yeni ortamda sağlıklı açılmazsa eski kopyası kendiliğinden geri açılır.</Note>
          ) : app.moved_from !== null ? (
            <>
              <Note tone="warn">
                Taşımadan önceki kopya {name(app.moved_from !== 0)} içinde kapalı duruyor ve diskte yer tutuyor. Uygulamanın düzgün çalıştığını gördükten sonra silin.
              </Note>
              <div className="sp-row">
                <Button size="sm" disabled={busy} onClick={() => setAsking("undo")}>
                  Eski kopyaya dön
                </Button>
                <Button size="sm" variant="danger" onClick={() => setAsking("drop")}>
                  Eski kopyayı sil
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="sp-hint">
                {own
                  ? "Uygulama müşterinin kendi Linux kullanıcısında ve kendi Docker'ında çalışıyor."
                  : "Uygulama, bu sunucudaki diğer uygulamalarla aynı Docker'da çalışıyor. Ayrı ortamda müşterinin kendi Linux kullanıcısı ve Docker'ı olur."}
              </p>
              {blocked && (
                <Note>
                  {blocked} {account?.state === "off" && <Link href="/apps/environments">Nasıl açılır?</Link>}
                </Note>
              )}
              <div>
                <Button disabled={busy || blocked !== null} onClick={() => setAsking("move")}>
                  {own ? "Ortak ortama taşı" : "Ayrı ortama taşı"}
                </Button>
              </div>
            </>
          )}
        </div>
      </PanelBody>
      <ConfirmDialog
        open={asking === "move"}
        onClose={() => setAsking(null)}
        title={`${app.name} taşınsın mı?`}
        destructive={false}
        confirmLabel="Taşı"
        busyText="Veri kopyalanıyor. Büyük veride uzun sürebilir; bu pencereyi kapatmanız taşımayı durdurmaz."
        description={
          app.has_data
            ? "Uygulama kapanır, verisi yeni ortama kopyalanır ve orada yeniden yayınlanır. Yeni sürüm açılana kadar uygulama kapalı kalır. Eski kopya ve verisi silinmez."
            : "Uygulama yeni ortamda yeniden yayınlanır. Yeni sürüm açılınca ziyaretçiler ona çevrilir; o ana kadar eskisi çalışır. Eski kopya silinmez."
        }
        onConfirm={() => act(() => api.moveApp(app.id, to), "Taşıma başladı", "Uygulama taşınamadı", app.name)}
      />
      <ConfirmDialog
        open={asking === "undo"}
        onClose={() => setAsking(null)}
        title="Eski kopyaya dönülsün mü?"
        confirmLabel="Eski kopyaya dön"
        description={`Ziyaretçiler ${name((app.moved_from ?? 0) !== 0)} içindeki eski kopyaya çevrilir.${app.has_data ? " Taşımadan sonra eklenen kayıtlar orada görünmez." : ""} Şimdiki kopya silinmez, kapalı bekler.`}
        onConfirm={() => act(() => api.undoAppMove(app.id), "Eski kopya yayında", "Eski kopyaya dönülemedi", app.name)}
      />
      <ConfirmDialog
        open={asking === "drop"}
        onClose={() => setAsking(null)}
        title="Eski kopya silinsin mi?"
        confirmPhrase={app.name}
        description={`Eski kopyanın sürümleri${app.has_data ? ", verisi" : ""}${app.store ? " ve oradaki yedekleri" : ""} kalıcı olarak silinir. Yayındaki uygulama etkilenmez.`}
        onConfirm={() => act(() => api.dropOldAppCopy(app.id, app.name), "Eski kopya silindi", "Eski kopya silinemedi", app.name)}
      />
    </Panel>
  );
}
