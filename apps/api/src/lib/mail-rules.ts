import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { MailError } from "./mail.js";

/**
 * Yönlendirme, takma ad, tatil yanıtı ve filtreler. Kurallar veritabanında yapı
 * olarak durur; sunucu bunlardan Sieve betiği üretir. Kullanıcı hiçbir yerde
 * Sieve yazmaz, bu yüzden metinler betiğin dışına çıkamaz (bkz. quote).
 */
const LOCAL = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export const mailTarget = z
  .string()
  .trim()
  .toLowerCase()
  .regex(ADDRESS, "Geçerli bir e-posta adresi yazın.");
// eslint-disable-next-line no-control-regex
const line = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/, "Tek satır olmalı.");
/** IMAP klasör adı; "/" alt klasördür. */
const folder = line(200).refine((name) => name !== "" && !/^\/|\/$|\/\/|[%*\\]/.test(name) && !name.split("/").some((part) => part.startsWith(".") || part.length > 80), "Klasör adı geçersiz.");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-AA-GG biçiminde olmalı.").refine((value) => !Number.isNaN(Date.parse(value)), "Böyle bir tarih yok.");

export const filterSchema = z.object({
  name: line(80).default(""),
  enabled: z.boolean().default(true),
  match: z.enum(["all", "any"]).default("all"),
  conditions: z
    .array(
      z.discriminatedUnion("field", [
        z.object({
          field: z.enum(["from", "to", "subject", "header", "body"]),
          /** Yalnız field "header" iken. */
          header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,60}$/).optional(),
          op: z.enum(["contains", "not_contains", "is", "starts", "ends"]),
          value: line(300).refine((value) => value !== "", "Aranacak metni yazın."),
        }),
        z.object({ field: z.literal("size"), op: z.enum(["over", "under"]), value: z.coerce.number().int().min(1).max(1024) }),
      ]),
    )
    .min(1, "En az bir koşul ekleyin.")
    .max(20),
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("move"), folder }),
    z.object({ type: z.literal("copy"), folder }),
    z.object({ type: z.literal("forward"), address: mailTarget }),
    z.object({ type: z.literal("read") }),
    z.object({ type: z.literal("flag") }),
    /** İletiyi siler; arayüz ayrıca uyarır. */
    z.object({ type: z.literal("discard") }),
  ]),
  /** Eşleşince sonraki kurallara bakılmaz. */
  stop: z.boolean().default(true),
});

export const accountRulesSchema = z.object({
  forward: z.array(mailTarget).max(10).default([]),
  keep_copy: z.boolean().default(true),
  vacation: z
    .object({
      enabled: z.boolean(),
      subject: line(200).default(""),
      message: z.string().trim().min(1, "Yanıt metnini yazın.").max(4000),
      from: day.nullable().default(null),
      until: day.nullable().default(null),
      /** Aynı kişiye kaç günde bir yanıt verilir. */
      interval_days: z.number().int().min(1).max(30).default(3),
    })
    .refine((value) => !value.from || !value.until || value.from <= value.until, "Bitiş tarihi başlangıçtan önce olamaz.")
    .nullable()
    .default(null),
  filters: z.array(filterSchema).max(50).default([]),
});
export type AccountRules = z.infer<typeof accountRulesSchema>;

export const domainFiltersSchema = z.object({
  /** Spam filtresinin işaretlediği ileti gelen kutusunda mı kalsın, Junk klasörüne mi gitsin? */
  spam: z.enum(["inbox", "junk"]).default("junk"),
  filters: z.array(filterSchema).max(50).default([]),
});
export type DomainFilters = z.infer<typeof domainFiltersSchema>;

export const aliasSchema = z.object({
  local_part: z.string().trim().toLowerCase().refine((value) => value === "*" || (LOCAL.test(value) && !value.includes("..")), "Adresin @ öncesi geçersiz."),
  targets: z.array(mailTarget).min(1, "En az bir hedef adres yazın.").max(50).transform((list) => [...new Set(list)]),
  enabled: z.boolean().default(true),
});

/** Bozuk kayıt teslimatı durdurmaz: okunamayan kural yok sayılır, posta kutuya düşer. */
export const parseAccountRules = (value: unknown): AccountRules => accountRulesSchema.safeParse(value ?? {}).data ?? accountRulesSchema.parse({});
export const parseDomainFilters = (value: unknown): DomainFilters => domainFiltersSchema.safeParse(value ?? {}).data ?? domainFiltersSchema.parse({});

// --- Sieve ---

const quote = (text: string) => `"${text.replace(/\r\n?/g, "\n").replace(/[\\"]/g, "\\$&")}"`;
const list = (values: string[]) => `[${values.map(quote).join(", ")}]`;
/** :matches kalıbındaki özel karakterler. */
const literal = (text: string) => text.replace(/[\\*?]/g, "\\$&");

function test(condition: z.infer<typeof filterSchema>["conditions"][number]): string {
  if (condition.field === "size") return `size :${condition.op} ${condition.value}M`;
  const { op, value } = condition;
  const matcher = op === "is" ? `:is` : op === "contains" || op === "not_contains" ? ":contains" : ":matches";
  const text = quote(op === "starts" ? `${literal(value)}*` : op === "ends" ? `*${literal(value)}` : value);
  const not = op === "not_contains" ? "not " : "";
  if (condition.field === "body") return `${not}body :text ${matcher} ${text}`;
  if (condition.field === "from" || condition.field === "to") {
    return `${not}address ${matcher} ${condition.field === "from" ? '"from"' : '["to", "cc"]'} ${text}`;
  }
  return `${not}header ${matcher} ${quote(condition.field === "header" ? (condition.header ?? "Subject") : "subject")} ${text}`;
}

function filterText(filter: z.infer<typeof filterSchema>): string {
  const { action } = filter;
  const act = {
    move: () => `fileinto :create ${quote((action as { folder: string }).folder)};`,
    copy: () => `fileinto :copy :create ${quote((action as { folder: string }).folder)};`,
    forward: () => `redirect :copy ${quote((action as { address: string }).address)};`,
    read: () => `addflag "\\\\Seen";`,
    flag: () => `addflag "\\\\Flagged";`,
    discard: () => "discard;",
  }[action.type]();
  return `if ${filter.match === "all" ? "allof" : "anyof"} (${filter.conditions.map(test).join(", ")}) { ${act}${filter.stop || action.type === "discard" ? " stop;" : ""} }`;
}

/**
 * Bir hesabın betiği. Sıra: spam, alan adının filtreleri, tatil yanıtı,
 * yönlendirme, kişinin filtreleri. Boş metin "kural yok" demektir.
 */
export function sieveScript(addresses: string[], rules: AccountRules, domain: DomainFilters): string {
  const parts: string[] = [];
  if (domain.spam === "junk") parts.push(`if header :matches "subject" "[SPAM] *" { fileinto :create "Junk"; stop; }`);
  parts.push(...domain.filters.filter((filter) => filter.enabled).map(filterText));
  const { vacation } = rules;
  if (vacation?.enabled) {
    const window = [
      vacation.from && `currentdate :value "ge" "date" ${quote(vacation.from)}`,
      vacation.until && `currentdate :value "le" "date" ${quote(vacation.until)}`,
      // Sieve liste, toplu ve otomatik iletiye zaten yanıt vermez (RFC 5230 4.6); bu ikisi onun tanımadığı başlıklardır.
      `not exists ["X-Auto-Response-Suppress", "X-Autoreply"]`,
    ].filter(Boolean);
    parts.push(
      `if allof (${window.join(", ")}) { vacation :days ${vacation.interval_days}${vacation.subject ? ` :subject ${quote(vacation.subject)}` : ""} :addresses ${list(addresses)} ${quote(vacation.message)}; }`,
    );
  }
  if (rules.forward.length) {
    parts.push(...rules.forward.map((target) => `redirect${rules.keep_copy ? " :copy" : ""} ${quote(target)};`));
    // Kopya istenmiyorsa kişinin klasör kuralları da işlemez; yoksa ileti yine burada kalırdı.
    if (!rules.keep_copy) parts.push("stop;");
  }
  parts.push(...rules.filters.filter((filter) => filter.enabled).map(filterText));
  if (!parts.length) return "";
  return [
    'require ["fileinto", "mailbox", "copy", "imap4flags", "vacation", "date", "relational", "body"];',
    ...parts,
    "",
  ].join("\n");
}

/** Yalnız yönlendiren adres: kutusu ve girişi yoktur. */
export const forwarderScript = (targets: string[]) => `${targets.map((target) => `redirect ${quote(target)};`).join("\n")}\n`;

// --- bütün sunucu ---

export interface MailRulesFile {
  /** Adres → Sieve betiği. */
  scripts: Record<string, string>;
  /** Postfix virtual_alias_maps satırları. */
  aliases: Record<string, string[]>;
  /** Kutusu olmayan, Sieve ile dışarı yönlendiren adresler; değer ev dizinidir. */
  forwarders: Record<string, string>;
  /** Açık kutular; bunların dışında kalan tatil yanıtı kayıtları silinir. */
  accounts: string[];
  /** Postanın bu sunucuda kabul edildiği alan adları. */
  local_domains: string[];
  /** Giden postası imzalanacak alan adları; dış postalı olanlar dahil. */
  signed_domains: string[];
}

interface Row {
  domain_name: string;
  mail_routing: string;
  mail_filters: unknown;
}

export async function collectMailRules(pg: Pool | PoolClient, home: (domain: string, local: string) => string): Promise<MailRulesFile> {
  const accounts = (
    await pg.query<Row & { local_part: string; rules: unknown }>(
      `SELECT m.local_part, m.rules, d.domain_name, d.mail_routing, d.mail_filters FROM mail_accounts m JOIN domains d ON d.id = m.domain_id
        WHERE m.enabled ORDER BY d.domain_name, m.local_part`,
    )
  ).rows;
  const aliases = (
    await pg.query<Row & { local_part: string; targets: string[] }>(
      `SELECT a.local_part, a.targets, d.domain_name, d.mail_routing, d.mail_filters FROM mail_aliases a JOIN domains d ON d.id = a.domain_id
        WHERE a.enabled ORDER BY d.domain_name, a.local_part`,
    )
  ).rows;
  const { rows: external } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE mail_routing = 'external' ORDER BY domain_name");

  const out: MailRulesFile = { scripts: {}, aliases: {}, forwarders: {}, accounts: accounts.map((row) => `${row.local_part}@${row.domain_name}`), local_domains: [], signed_domains: [] };
  const hosted = new Set([...accounts, ...aliases].filter((row) => row.mail_routing === "local").map((row) => row.domain_name));
  out.local_domains = [...hosted].sort();
  out.signed_domains = [...new Set([...accounts.map((row) => row.domain_name), ...hosted, ...external.map((row) => row.domain_name)])].sort();
  const boxes = new Set(accounts.map((row) => `${row.local_part}@${row.domain_name}`));

  for (const row of aliases) {
    if (row.mail_routing !== "local") continue;
    const address = row.local_part === "*" ? `@${row.domain_name}` : `${row.local_part}@${row.domain_name}`;
    if (boxes.has(address)) continue; // Aynı adda kutu varsa kutu geçerlidir.
    const outside = row.targets.filter((target) => !hosted.has(target.split("@")[1]));
    if (!outside.length) {
      out.aliases[address] = row.targets;
      continue;
    }
    // Dışarı giden kopyanın zarf göndereni bu adres olur (sieve_redirect_envelope_from); göndericinin SPF'i bozulmaz.
    const local = row.local_part === "*" ? "yonlendir-hepsi" : row.local_part;
    const box = `${local}@${row.domain_name}`;
    out.forwarders[box] = home(row.domain_name, `.yonlendirme/${local}`);
    out.scripts[box] = forwarderScript(row.targets);
    if (row.local_part === "*") out.aliases[address] = [box];
  }
  // Bütün adresleri yakalayan kural, var olan adresleri de yakalardı; onlar kendilerine eşlenir.
  for (const domain of Object.keys(out.aliases).filter((name) => name.startsWith("@"))) {
    for (const box of [...boxes, ...Object.keys(out.forwarders)]) if (box.endsWith(domain)) out.aliases[box] ??= [box];
  }
  for (const row of accounts) {
    if (row.mail_routing !== "local") continue;
    const address = `${row.local_part}@${row.domain_name}`;
    const alsoKnownAs = aliases.filter((alias) => alias.local_part !== "*" && alias.targets.includes(address)).map((alias) => `${alias.local_part}@${alias.domain_name}`);
    const script = sieveScript([address, ...alsoKnownAs], parseAccountRules(row.rules), parseDomainFilters(row.mail_filters));
    if (script) out.scripts[address] = script;
  }
  return out;
}

/**
 * Bu sunucudaki yönlendirmeler bir döngü oluşturuyor mu? Dış adresin geri
 * gönderip göndermediği bilinemez; orada Sieve'in kendi yineleme denetimi durur.
 */
export async function forwardingLoop(pg: Pool | PoolClient): Promise<string | null> {
  const { rows: accounts } = await pg.query<{ address: string; rules: unknown; mail_filters: unknown }>(
    "SELECT m.local_part || '@' || d.domain_name AS address, m.rules, d.mail_filters FROM mail_accounts m JOIN domains d ON d.id = m.domain_id WHERE m.enabled AND d.mail_routing = 'local'",
  );
  const { rows: aliases } = await pg.query<{ address: string; targets: string[] }>(
    "SELECT a.local_part || '@' || d.domain_name AS address, a.targets FROM mail_aliases a JOIN domains d ON d.id = a.domain_id WHERE a.enabled AND d.mail_routing = 'local'",
  );
  const forwards = (filters: AccountRules["filters"]) => filters.flatMap((filter) => (filter.enabled && filter.action.type === "forward" ? [filter.action.address] : []));
  const edges = new Map<string, string[]>(aliases.map((alias) => [alias.address, alias.targets]));
  for (const account of accounts) {
    const rules = parseAccountRules(account.rules);
    edges.set(account.address, [...rules.forward, ...forwards(rules.filters), ...forwards(parseDomainFilters(account.mail_filters).filters)]);
  }
  const next = (address: string) => edges.get(address) ?? edges.get(`*@${address.split("@")[1]}`) ?? [];
  for (const start of edges.keys()) {
    const seen = new Map<string, string | null>([[start, null]]);
    const queue = [start];
    while (queue.length) {
      const here = queue.shift()!;
      for (const target of next(here)) {
        if (target === start) {
          const path = [start];
          for (let step: string | null = here; step && step !== start; step = seen.get(step) ?? null) path.splice(1, 0, step);
          return [...path, start].join(" → ");
        }
        if (!seen.has(target)) {
          seen.set(target, here);
          queue.push(target);
        }
      }
    }
  }
  return null;
}

export async function refuseLoop(pg: Pool | PoolClient): Promise<void> {
  const loop = await forwardingLoop(pg);
  if (loop) throw new MailError(`Bu yönlendirme bir döngü oluşturur: ${loop}`, 409);
}
