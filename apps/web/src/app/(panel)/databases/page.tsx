"use client";

import { useShell } from "@/components/layout/AppShell";
import { SitePage } from "@/components/domain/DomainPicker";
import { AdminerSettings } from "@/components/features/AdminerSettings";
import { DatabaseManager } from "@/components/features/DatabaseManager";

export default function DatabasesPage() {
  const { user } = useShell();
  return <SitePage title="Veritabanları">{(domain) => <><DatabaseManager domainId={domain.id} />{user?.role === "admin" && <AdminerSettings />}</>}</SitePage>;
}
