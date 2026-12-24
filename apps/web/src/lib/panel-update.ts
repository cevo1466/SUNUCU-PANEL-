import type { PanelUpdateInfo } from "./api";

export type PanelUpdateView =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "not-installed" }
  | { kind: "busy"; label: string }
  | { kind: "restarting" }
  | { kind: "ready" };

/**
 * Sunucu yanıtından ekranda ne gösterileceği.
 *
 * Panel güncellenirken kendisi de kapanır; o sıradaki ulaşılamama hata değil,
 * sürecin bir adımıdır. Güncelleme sürmüyorken ulaşılamıyorsa gerçek hatadır.
 */
export function panelUpdateView(info: PanelUpdateInfo | null, unreachable: boolean): PanelUpdateView {
  const updating = info?.status?.state === "updating";
  if (unreachable) return updating || info?.pending ? { kind: "restarting" } : { kind: "error" };
  if (!info) return { kind: "loading" };
  if (!info.available || !info.status) return { kind: "not-installed" };
  if (updating) return { kind: "busy", label: info.status.step ?? "Güncelleniyor" };
  if (info.pending) return { kind: "busy", label: "İstek sunucuya iletildi" };
  return { kind: "ready" };
}
