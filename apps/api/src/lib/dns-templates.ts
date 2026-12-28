import { createDnsRecordInputSchema } from "@studio-panel/shared";
import { z } from "zod";
import type { NewRecord } from "./dns-plan.js";

/** Değerlerde kullanılabilen yer tutucular: {domain}, {ip} ve Microsoft 365'in istediği {domain-tire}. */
const templateRecord = z.object({
  record_type: z.enum(["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA", "NS"]),
  name: z.string().trim().min(1).max(255),
  content: z.string().trim().min(1).max(4096),
  ttl: z.number().int().min(60).max(86_400).default(3600),
  priority: z.number().int().min(0).max(65_535).optional(),
  weight: z.number().int().min(0).max(65_535).optional(),
  port: z.number().int().min(1).max(65_535).optional(),
});
export const templateSchema = z.object({ name: z.string().trim().min(1).max(80), records: z.array(templateRecord).min(1).max(100) });
export type TemplateRecord = z.input<typeof templateRecord>;

export interface DnsTemplate {
  id: string;
  name: string;
  builtin: boolean;
  /** Uygulayanın bilmesi gereken sonraki adım. */
  note?: string;
  records: TemplateRecord[];
}

export const BUILTIN_TEMPLATES: DnsTemplate[] = [
  {
    id: "web",
    name: "Bu sunucuda web sitesi",
    builtin: true,
    records: [
      { record_type: "A", name: "@", content: "{ip}" },
      { record_type: "CNAME", name: "www", content: "{domain}" },
    ],
  },
  {
    // https://support.google.com/a/answer/174125
    id: "google",
    name: "Google Workspace e-posta",
    builtin: true,
    note: "DKIM kaydını Google Yönetici konsolundan ayrıca eklemeniz gerekir.",
    records: [
      { record_type: "MX", name: "@", content: "smtp.google.com", priority: 1 },
      { record_type: "TXT", name: "@", content: "v=spf1 include:_spf.google.com ~all" },
    ],
  },
  {
    // https://learn.microsoft.com/microsoft-365/enterprise/external-domain-name-system-records
    id: "microsoft",
    name: "Microsoft 365 e-posta",
    builtin: true,
    note: "MX adresini Microsoft 365 yönetim merkezindeki değerle karşılaştırın; DKIM kayıtları orada ayrıca verilir.",
    records: [
      { record_type: "MX", name: "@", content: "{domain-tire}.mail.protection.outlook.com", priority: 0 },
      { record_type: "TXT", name: "@", content: "v=spf1 include:spf.protection.outlook.com -all" },
      { record_type: "CNAME", name: "autodiscover", content: "autodiscover.outlook.com" },
    ],
  },
  {
    id: "no-mail",
    name: "Bu alan adından e-posta gönderilmez",
    builtin: true,
    note: "Alan adınız adına gönderilen sahte iletiler reddedilir. E-posta kullanıyorsanız uygulamayın.",
    records: [
      { record_type: "TXT", name: "@", content: "v=spf1 -all" },
      { record_type: "TXT", name: "_dmarc", content: "v=DMARC1; p=reject" },
    ],
  },
  {
    id: "letsencrypt-only",
    name: "Sertifikayı yalnız Let's Encrypt versin",
    builtin: true,
    records: [{ record_type: "CAA", name: "@", content: '0 issue "letsencrypt.org"' }],
  },
];

/** Yer tutucuları doldurur; sonucu normal bir kayıt gibi doğrular. */
export function fillTemplate(records: TemplateRecord[], domain: string, ip: string | undefined): NewRecord[] {
  return records.map((record) => {
    const fill = (text: string) =>
      text.replace(/\{(domain|ip|domain-tire)\}/g, (_, key: string) => {
        if (key === "domain") return domain;
        if (key === "domain-tire") return domain.replaceAll(".", "-");
        if (!ip) throw new Error("Sunucunun genel IP adresi tanımlı değil; bu şablon uygulanamaz.");
        return ip;
      });
    const parsed = createDnsRecordInputSchema.safeParse({ ...record, name: fill(record.name), content: fill(record.content) });
    if (!parsed.success) throw new Error(`Şablondaki ${record.record_type} ${record.name} kaydı geçersiz: ${parsed.error.issues[0].message}`);
    return parsed.data;
  });
}
