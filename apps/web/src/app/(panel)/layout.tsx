import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/layout/AppShell";

/** Bütün panel sayfalarının ortak kabuğu. Giriş ekranı ve webmail bu grubun dışındadır. */
export default function PanelLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
