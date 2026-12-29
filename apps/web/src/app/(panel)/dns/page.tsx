"use client";

import { DnsDomainPage } from "@/components/features/dns/DomainPage";
import { DnsManager } from "@/components/features/DnsManager";

export default function DnsPage() {
  return <DnsDomainPage title="DNS bölgeleri">{(domain) => <DnsManager key={domain.id} domainId={domain.id} />}</DnsDomainPage>;
}
