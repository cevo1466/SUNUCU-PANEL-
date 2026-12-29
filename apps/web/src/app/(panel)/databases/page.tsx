"use client";

import { SitePage } from "@/components/domain/DomainPicker";
import { AdminerSettings } from "@/components/features/AdminerSettings";
import { DatabaseManager } from "@/components/features/DatabaseManager";

export default function DatabasesPage() {
  return <SitePage title="Veritabanları">{(domain) => <><DatabaseManager domainId={domain.id} /><AdminerSettings /></>}</SitePage>;
}
