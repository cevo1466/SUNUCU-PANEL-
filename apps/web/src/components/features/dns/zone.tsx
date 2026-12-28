"use client";

import Link from "next/link";
import { useCallback, type ReactNode } from "react";
import type { Domain } from "@/lib/api";
import { dnsServer, type DnsZone } from "@/lib/dns";
import { seconds, useGuard } from "@/components/features/security/shared";
import { EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Panel } from "@/components/ui/Panel";

/** Bölgenin yayındaki halini ölçer; bölge bu sunucuda yayında değilse ne yapılacağını söyler. */
export function LiveZone({ domain, children }: { domain: Domain; children: (zone: DnsZone, reload: () => Promise<void>) => ReactNode }) {
  const read = useCallback(() => dnsServer.zone(domain.id), [domain.id]);
  const { data, error, reload } = useGuard(read, seconds(60));
  if (error && !data) return <div role="alert"><Note tone="err">Kontrol edilemedi: {error}</Note></div>;
  if (!data) return <Panel><LoadingRow label="Yetkili sunuculara soruluyor" /></Panel>;
  if (!data.deployed) {
    return (
      <Panel>
        <EmptyState
          title="Bu bölge sunucunuzun DNS'inde yayında değil"
          text="Cloudflare veya başka bir DNS sağlayıcısı kullanıyorsanız burada yapılacak bir şey yok. Bu sunucunun DNS'ini kullanacaksanız önce bölgeyi uygulayın."
          action={<Link className="sp-btn" href={`/dns?domain=${domain.id}`}>DNS bölgesini aç</Link>}
        />
      </Panel>
    );
  }
  return <>{children(data, reload)}</>;
}
