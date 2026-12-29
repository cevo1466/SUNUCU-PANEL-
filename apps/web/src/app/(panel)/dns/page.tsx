"use client";

import { SitePage } from "@/components/domain/DomainPicker";
import { DnsManager } from "@/components/features/DnsManager";

export default function DnsPage() {
  return <SitePage title="DNS kayıtları">{(domain) => <DnsManager domainId={domain.id} domainName={domain.domain_name} />}</SitePage>;
}
