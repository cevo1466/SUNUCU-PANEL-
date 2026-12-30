import type { BackupVersion, CurrentUser, Domain } from "@/lib/api";
import { DOMAIN_GROUPS, domainHref, toolsFor, type DomainTab } from "@/lib/domain-tabs";
import { formatBytes, formatDate, relativeDays } from "@/lib/format";
import { runtimeText } from "./DomainStatus";
import type { ToolSection } from "./ToolGrid";

export interface ToolCounts {
  dns?: number;
  databases?: number;
  mail?: number;
  /** null: hiç yedek yok, undefined: henüz okunmadı. */
  backup?: BackupVersion | null;
}

/** Kutucuk notları gerçek veriden gelir; okunmamış bilgi için not yazılmaz, sıfır uydurulmaz. */
function note(tab: DomainTab, domain: Domain, counts: ToolCounts): string | undefined {
  const count = (value: number | undefined, unit: string) => (value === undefined ? undefined : `${value} ${unit}`);
  switch (tab) {
    case "nginx":
      return domain.publish_paused ? "Yayın durduruldu" : domain.nginx_deployed ? "Yayında" : "Yayına alınmadı";
    case "runtime":
      return runtimeText(domain);
    case "ssl":
      return !domain.ssl_status ? "Sertifika yok" : domain.ssl_expiry ? `Bitiş: ${relativeDays(domain.ssl_expiry) ?? formatDate(domain.ssl_expiry)}` : "Geçerli";
    case "dns":
      return count(counts.dns, "kayıt");
    case "mail":
      return count(counts.mail, "posta kutusu");
    case "databases":
      return count(counts.databases, "veritabanı");
    case "backups":
      if (counts.backup === undefined) return undefined;
      if (counts.backup === null) return "Yedek alınmadı";
      return `${formatBytes(counts.backup.size_bytes)}, ${counts.backup.verify_status === "ok" ? "doğrulandı" : counts.backup.verify_status === "failed" ? "doğrulama başarısız" : "doğrulanmadı"}`;
    case "access":
      return domain.has_customer_account ? (domain.customer_email ?? "Tanımlı") : "Tanımlı değil";
    default:
      return undefined;
  }
}

/** Bir alan adının araç kutucukları, sayfadaki sekme gruplarıyla aynı sırada. */
export const buildDomainTools = (domain: Domain, user: CurrentUser | null, counts: ToolCounts = {}): ToolSection[] => {
  const tools = toolsFor(user, domain).filter((tool) => tool.id !== "panel");
  const rows = DOMAIN_GROUPS.map((group) => ({
    title: group.label,
    tools: tools.filter((tool) => tool.group === group.id).map((tool) => ({ key: tool.id, name: tool.label, note: note(tool.id, domain, counts), icon: tool.icon, href: domainHref(domain.id, tool.id) })),
  }));
  return rows.filter((row) => row.tools.length > 0);
};
