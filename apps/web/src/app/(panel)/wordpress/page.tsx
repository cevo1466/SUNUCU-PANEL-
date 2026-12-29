"use client";

import { useCallback, useState } from "react";
import { formatBytes } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { wp } from "@/lib/wordpress";
import { WordPressSites } from "@/components/features/wordpress/WordPressSites";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function WordPressPage() {
  const { user } = useShell();
  return (
    <>
      <PageHeader title="WordPress Merkezi" sub="Güncellemeler önce kapalı bir kopyada denenir, sonra canlıya alınır." />
      <div className="sp-stack">
        <WordPressSites />
        {user?.role === "admin" && <Browser />}
      </div>
    </>
  );
}

/** İsteğe bağlı: güncelleme öncesi ve sonrası sayfa görüntüsünü karşılaştıran tarayıcı. */
function Browser() {
  const data = useResource(useCallback(() => wp.browser(), []));
  const { busy, run } = useAction();
  const [removing, setRemoving] = useState(false);
  return (
    <Panel>
      <PanelHead title="Görüntü karşılaştırma" />
      <PanelBody>
        <Loaded resource={data} rows={2} bare>
          {(state) => (
            <div className="sp-row" style={{ justifyContent: "space-between" }}>
              <div>
                <p>{state.installed ? <Badge tone="ok">Kurulu, {formatBytes(state.bytes)}</Badge> : <Badge>Kurulu değil</Badge>}</p>
                <p className="sp-hint">Güncellemenin sayfa görünümünü bozup bozmadığını ekran görüntüsüyle denetler. Kurulu değilse yalnız yanıt ve hata denetimi yapılır.</p>
              </div>
              {state.installed ? (
                <Button disabled={busy !== null} onClick={() => setRemoving(true)}>Kaldır</Button>
              ) : (
                <Button loading={busy !== null} onClick={async () => { const next = await run(() => wp.installBrowser(), "Görüntü karşılaştırma kuruldu"); if (next) data.setData(next); }}>Kur (yaklaşık 600 MB)</Button>
              )}
            </div>
          )}
        </Loaded>
        {busy && <p className="sp-hint" role="status">Paketler indiriliyor; birkaç dakika sürebilir. Sayfadan ayrılabilirsiniz.</p>}
      </PanelBody>
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title="Görüntü karşılaştırma kaldırılsın mı?" confirmLabel="Kaldır" description="Güncellemeler çalışmaya devam eder; yalnız görünüm denetimi yapılmaz." onConfirm={async () => { const next = await run(() => wp.removeBrowser(), "Görüntü karşılaştırma kaldırıldı"); if (next) data.setData(next); }} />
    </Panel>
  );
}
