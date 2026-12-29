import fs from "node:fs/promises";
import path from "node:path";
import { cronJobInputSchema } from "@studio-panel/shared";
import type { Pool } from "pg";
import { z } from "zod";
import { MAX_JOBS_PER_DOMAIN } from "./cron.js";
import { parseZone, ZoneImportError } from "./dns-zone-import.js";
import type { NewRecord } from "./dns-plan.js";
import { domainRootPath } from "./domain.js";
import { aliasSchema } from "./mail-rules.js";
import { accountPlan } from "./plans.js";
import { discoverPhpVersions } from "./runtime.js";
import { DEFAULT_PHP } from "./site-user.js";
import { foreignParent, nameInUse } from "./web-hosting.js";
import { redirectSchema } from "./web-settings.js";

/** Kaynağın ortak planı (ops/scripts/migrate-read.py analyze). Sırlar yalnız çalışma klasöründeki dosyadadır. */
export interface SourceDomain {
  name: string;
  kind: "ana" | "ek" | "alt" | "site";
  parent: string | null;
  maps: Array<{ from: string; to: string; skip: string[] }>;
  document_root: string;
  files: { files: number; bytes: number };
  runtime: string;
  php: string | null;
  engine: "nginx" | "apache";
  wordpress: boolean;
  aliases: Array<{ name: string; kind: "alias" | "redirect" }>;
  zone: string | null;
  mailboxes: Array<{ local: string; hash: string | null; quota_mb: number | null; path: string | null; files: number; bytes: number; rules: Record<string, unknown> }>;
  mail_aliases: Array<{ local_part: string; targets: string[] }>;
  ftp: Array<{ user: string; hash: string | null; folder: string }>;
  cron: Array<{ schedule: string; command: string }>;
  redirects: unknown[];
  certificate: { chain?: string; key?: string; ends?: number; package?: boolean } | null;
  package: string | null;
}
export interface SourceDatabase {
  engine: "mysql" | "postgres";
  name: string;
  file: string | null;
  bytes: number;
  user: string | null;
  hash: string | null;
  domain: string;
}
export interface Issue {
  level: "manual" | "changed" | "info";
  area: string;
  text: string;
  domain: string;
}
export interface SourcePlan {
  kind: "cpanel" | "plesk" | "directadmin" | "studio" | "manual";
  version: string;
  account: string;
  domains: SourceDomain[];
  databases: SourceDatabase[];
  issues: Issue[];
  totals: { files: number; bytes: number };
}
export const KIND_LABELS: Record<SourcePlan["kind"], string> = { cpanel: "cPanel", plesk: "Plesk", directadmin: "DirectAdmin", studio: "Studio Panel", manual: "Elle (dosya ve SQL)" };

export const readPlan = async (work: string): Promise<SourcePlan> => JSON.parse(await fs.readFile(path.join(work, "plan.json"), "utf8")) as SourcePlan;

/** Ekrana ve veritabanına giden hâli: parola özeti, anahtar, sertifika ve iç yol yoktur. */
export function publicPlan(plan: SourcePlan) {
  return {
    ...plan,
    kind_label: KIND_LABELS[plan.kind],
    domains: plan.domains.map(({ zone, maps, certificate, package: own, mailboxes, ftp, ...domain }) => ({
      ...domain,
      folders: maps.map((one) => one.to || "(alan adı klasörü)"),
      has_dns: zone !== null || own !== null,
      certificate: certificate ? { ends: certificate.ends ? new Date(certificate.ends * 1000).toISOString() : null } : null,
      mailboxes: mailboxes.map(({ hash, path: store, rules, ...box }) => ({ ...box, password: hash !== null, messages: store !== null, rules: Object.keys(rules) })),
      ftp: ftp.map(({ hash, ...account }) => ({ ...account, password: hash !== null })),
    })),
    databases: plan.databases.map(({ hash, file, ...database }) => ({ ...database, password: hash !== null, dump: file !== null })),
  };
}
export type PublicPlan = ReturnType<typeof publicPlan>;

// --- Eşleme -------------------------------------------------------------------------------------------

export const PARTS = ["files", "databases", "mail", "dns", "ssl", "ftp", "cron"] as const;
const hostname = z.string().trim().toLowerCase().max(253).regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "Alan adı geçersiz.");
const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "Veritabanı ve kullanıcı adı küçük harfle başlamalı; harf, rakam ve alt çizgi içerebilir.");
export const choicesSchema = z.object({
  /** Sitelerin açılacağı hesap. */
  owner_id: z.number().int().positive(),
  domains: z.array(z.object({ name: z.string(), take: z.boolean(), target: hostname, owner_id: z.number().int().positive().nullish(), php: z.string().regex(/^\d\.\d$/).nullable(), parts: z.array(z.enum(PARTS)) })).max(500),
  databases: z.array(z.object({ engine: z.enum(["mysql", "postgres"]), name: z.string(), take: z.boolean(), as: identifier, user: identifier, domain: z.string() })).max(1000),
  /** Bir site yarım kalırsa o siteyi bu iş geri alır. */
  revert_on_error: z.boolean().default(false),
});
export type Choices = z.infer<typeof choicesSchema>;

const tidy = (name: string) => {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 60);
  return /^[a-z]/.test(cleaned) ? cleaned : `d_${cleaned}`.slice(0, 60);
};
function unique(wanted: string, taken: Set<string>): string {
  let name = wanted;
  for (let number = 2; taken.has(name); number++) name = `${wanted.slice(0, 58)}_${number}`;
  taken.add(name);
  return name;
}

/** Kaynakta 8.1 varsa ve burada yoksa en yakın yeni sürüm; daha yenisi yoksa kurulu en yeni sürüm. */
export function nearestPhp(wanted: string | null, installed: string[]): string {
  const order = [...installed].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!wanted) return order.includes(DEFAULT_PHP) ? DEFAULT_PHP : order[0];
  return order.find((version) => version.localeCompare(wanted, "en", { numeric: true }) >= 0) ?? order.at(-1)!;
}

export async function defaultChoices(pg: Pool, plan: SourcePlan, ownerId: number): Promise<Choices> {
  const installed = await discoverPhpVersions();
  const { rows } = await pg.query<{ engine: string; db_name: string; db_user: string }>("SELECT engine, db_name, db_user FROM panel_databases");
  const names = { mysql: new Set<string>(), postgres: new Set<string>() }, users = { mysql: new Set<string>(), postgres: new Set<string>() };
  for (const row of rows) {
    names[row.engine as "mysql"].add(row.db_name);
    users[row.engine as "mysql"].add(row.db_user);
  }
  return {
    owner_id: ownerId,
    domains: plan.domains.map((domain) => ({ name: domain.name, take: true, target: domain.name, php: domain.runtime === "php" ? nearestPhp(domain.php, installed) : null, parts: [...PARTS] })),
    databases: plan.databases.map((database) => ({
      engine: database.engine, name: database.name, take: database.file !== null, domain: database.domain,
      as: unique(tidy(database.name), names[database.engine]), user: unique(tidy(database.user ?? database.name), users[database.engine]),
    })),
    revert_on_error: false,
  };
}

export interface Conflict {
  level: "block" | "warn";
  domain: string;
  text: string;
}

/** Hiçbir şeye dokunmaz: seçilen eşleme bu sunucuda uygulanabilir mi, neresi farklı olacak? */
export async function checkChoices(pg: Pool, plan: SourcePlan, choices: Choices, own: ReadonlySet<string>, freeBytes: number | null): Promise<{ conflicts: Conflict[]; needed_bytes: number }> {
  const conflicts: Conflict[] = [];
  const add = (level: Conflict["level"], domain: string, text: string) => conflicts.push({ level, domain, text });
  const installed = await discoverPhpVersions();
  const { rows: users } = await pg.query<{ id: number; email: string }>("SELECT id, email FROM users");
  const taken = choices.domains.filter((domain) => domain.take);
  if (!taken.length) add("block", "", "Taşınacak en az bir site seçin.");
  let needed = 0;
  const targets = new Set<string>();
  const perOwner = new Map<number, { domains: number; databases: number; mail: number; ftp: number; bytes: number }>();
  for (const choice of taken) {
    const source = plan.domains.find((domain) => domain.name === choice.name);
    if (!source) {
      add("block", choice.name, "Bu site yedekte yok.");
      continue;
    }
    const owner = choice.owner_id ?? choices.owner_id;
    if (!users.some((user) => user.id === owner)) add("block", choice.name, "Seçilen hesap bu panelde yok.");
    if (targets.has(choice.target)) add("block", choice.name, `${choice.target} iki kez seçildi.`);
    targets.add(choice.target);
    if (!own.has(choice.target)) {
      const { rows } = await pg.query("SELECT 1 FROM domains WHERE lower(domain_name) = $1 UNION SELECT 1 FROM domain_aliases WHERE name = $1", [choice.target]);
      const used = rows.length ? "panelde" : nameInUse(choice.target, choice.target);
      if (used) add("block", choice.name, `${choice.target} bu sunucuda zaten var. Var olan siteye dokunulmaz: bu siteyi atlayın ya da başka bir adla açın.`);
      else {
        const other = await foreignParent(pg, choice.target, owner);
        if (other) add("block", choice.name, `${choice.target}, başka bir hesaba ait ${other} adının altında.`);
      }
    }
    if (choice.target !== source.name) add("warn", choice.name, `${choice.target} adıyla açılır; DNS, ek adlar ve sertifika kaynaktaki ada ait olduğu için taşınmaz.`);
    if (choice.php && !installed.includes(choice.php)) add("block", choice.name, `PHP ${choice.php} bu sunucuda kurulu değil. Kurulu sürümler: ${installed.join(", ")}.`);
    else if (choice.php && source.php && choice.php !== source.php) add("warn", choice.name, `Kaynakta PHP ${source.php} kullanılıyor, burada PHP ${choice.php} seçili. Kesimden önce siteyi önizlemede deneyin.`);
    const mail = choice.parts.includes("mail") ? source.mailboxes : [];
    const total = (choice.parts.includes("files") ? source.files.bytes : 0) + mail.reduce((sum, box) => sum + box.bytes, 0);
    needed += total;
    const sum = perOwner.get(owner) ?? { domains: 0, databases: 0, mail: 0, ftp: 0, bytes: 0 };
    perOwner.set(owner, { domains: sum.domains + (source.parent ? 0 : 1), databases: sum.databases, mail: sum.mail + mail.length, ftp: sum.ftp + (choice.parts.includes("ftp") ? source.ftp.length : 0), bytes: sum.bytes + total });
    for (const redirect of source.redirects) if (!redirectSchema.safeParse(redirect).success) add("warn", choice.name, "Bir yönlendirme kuralı taşınamıyor.");
  }
  const seen = new Set<string>();
  const { rows: databases } = await pg.query<{ key: string; domain_name: string }>("SELECT engine || ':' || x AS key, d.domain_name FROM panel_databases p JOIN domains d ON d.id = p.domain_id, unnest(ARRAY[p.db_name, 'u/' || p.db_user]) x");
  for (const choice of choices.databases.filter((database) => database.take)) {
    const source = plan.databases.find((database) => database.name === choice.name && database.engine === choice.engine);
    const site = taken.find((domain) => domain.name === choice.domain);
    if (!source?.file) {
      add("block", choice.domain, `${choice.name} veritabanının dökümü yedekte yok; seçimden çıkarın.`);
      continue;
    }
    if (!site || !site.parts.includes("databases")) {
      add("warn", choice.domain, `${choice.name} veritabanının sitesi taşınmıyor; veritabanı da taşınmaz.`);
      continue;
    }
    for (const key of [`${choice.engine}:${choice.as}`, `${choice.engine}:u/${choice.user}`]) {
      const label = key.replace(/^\w+:(u\/)?/, "");
      const used = databases.find((row) => row.key === key);
      if (seen.has(key) || (used && !own.has(used.domain_name))) add("block", choice.domain, `${label} adı bu sunucuda kullanılıyor; ${choice.name} için başka bir ad yazın.`);
      seen.add(key);
    }
    if (choice.as !== choice.name || choice.user !== source.user) add("warn", choice.domain, `${choice.name} veritabanı ${choice.as} adıyla, ${choice.user} kullanıcısıyla açılır. WordPress ve .env ayarı kendiliğinden düzeltilir; başka bir ayar dosyası varsa elle düzeltin.`);
    needed += source.bytes * 2;
  }
  for (const [owner, sum] of perOwner) {
    const { plan: hosting, usage } = await accountPlan(pg, owner);
    if (!hosting) continue;
    const email = users.find((user) => user.id === owner)?.email ?? "";
    for (const [limit, now, label] of [[hosting.max_domains, usage.domains + sum.domains, "alan adı"], [hosting.max_mail_accounts, usage.mail + sum.mail, "e-posta hesabı"], [hosting.max_ftp_accounts, usage.ftp + sum.ftp, "FTP hesabı"], [hosting.disk_mb, Math.ceil(sum.bytes / 1048576), "MB disk"]] as const) {
      if (limit !== null && now > limit) add("warn", "", `${email} hesabının ${hosting.name} paketi ${limit} ${label} veriyor; taşıma sonrası ${now} olur.`);
    }
  }
  if (freeBytes !== null && needed * 1.1 > freeBytes) add("block", "", `Taşıma için yaklaşık ${Math.ceil(needed / 1048576)} MB gerekiyor, sunucuda ${Math.floor(freeBytes / 1048576)} MB boş yer var.`);
  return { conflicts, needed_bytes: needed };
}

// --- DNS taslağı ----------------------------------------------------------------------------------------

export interface DnsDraft {
  records: NewRecord[];
  notes: string[];
  /** Kaynak sunucunun adresleri; kesimde bunların yerine bu sunucu yazılmıştır. */
  replaced: string[];
}

/** Kaynağın kayıtları korunur; yalnız eski sunucuyu gösteren adresler, SPF ve panelin kendi DKIM anahtarı değişir. */
export async function draftDns(zone: string, domain: string, serverIp: string | undefined, dkim: string): Promise<DnsDraft> {
  const notes: string[] = [];
  let parsed: Awaited<ReturnType<typeof parseZone>>;
  try {
    parsed = await parseZone(zone, domain);
  } catch (err) {
    if (err instanceof ZoneImportError) return { records: [], notes: [`Kaynağın DNS kayıtları okunamadı: ${err.message}`], replaced: [] };
    throw err;
  }
  if (parsed.skipped.length) notes.push(`Şu kayıtlar desteklenmiyor, elle ekleyin: ${parsed.skipped.slice(0, 20).join(", ")}`);
  const old = new Set(parsed.records.filter((record) => record.record_type === "A" && ["@", "www", "mail"].includes(record.name)).map((record) => record.content));
  const old6 = new Set(parsed.records.filter((record) => record.record_type === "AAAA" && ["@", "www", "mail"].includes(record.name)).map((record) => record.content));
  const records: NewRecord[] = [];
  for (const record of parsed.records) {
    if (record.record_type === "AAAA" && old6.has(record.content)) {
      notes.push(`${record.name} AAAA kaydı eski sunucunun IPv6 adresini gösteriyordu; taslağa alınmadı.`);
    } else if (record.record_type === "A" && old.has(record.content) && serverIp) records.push({ ...record, content: serverIp });
    else if (record.record_type === "TXT" && record.name === "default._domainkey") continue; // Kaynağın özel anahtarı gelmez; bu sunucunun anahtarı aşağıda.
    else if (record.record_type === "TXT" && /^v=spf1\b/i.test(record.content) && serverIp) {
      let spf = record.content;
      for (const ip of old) spf = spf.replaceAll(`ip4:${ip}`, `ip4:${serverIp}`);
      if (!spf.includes(serverIp)) spf = spf.replace(/^v=spf1/i, `v=spf1 ip4:${serverIp}`);
      records.push({ ...record, content: [...new Set(spf.split(/\s+/))].join(" ") });
    } else if (/^(cpanel|whm|webdisk|cpcalendars|cpcontacts|_cpanel-dcv-test-record|_acme-challenge)(\.|$)/.test(record.name)) continue; // kaynak panelin kendi adları
    else records.push(record);
  }
  records.push({ record_type: "TXT", name: "default._domainkey", content: dkim, ttl: 3600 });
  if (serverIp && !records.some((record) => record.name === "webmail" && ["A", "CNAME"].includes(record.record_type))) records.push({ record_type: "A", name: "webmail", content: serverIp, ttl: 3600 });
  if (!serverIp) notes.push("Sunucunun genel IP adresi tanımlı değil; A kayıtları eski sunucuyu göstermeye devam ediyor.");
  const others = [...new Set(records.filter((record) => record.record_type === "A" && record.content !== serverIp).map((record) => `${record.name} → ${record.content}`))];
  if (others.length) notes.push(`Şu kayıtlar başka sunucuları gösteriyor ve öyle bırakıldı: ${others.slice(0, 10).join(", ")}`);
  return { records, notes: [...new Set(notes)], replaced: [...old] };
}

// --- Panel yedeği biçiminde paket ----------------------------------------------------------------------

/** Kaynağın kayıtları kendi yedeğimizin biçimine çevrilir; geri yükleme yolu ve doğrulamaları aynıdır. */
export async function writePackage(meta: string, work: string, source: SourceDomain, choice: Choices["domains"][number], existing: { mail: ReadonlySet<string>; ftp: ReadonlySet<string>; moved: ReadonlySet<string>; dkim: string; serverIp: string | undefined; unknownHash: () => Promise<string> }): Promise<string[]> {
  const notes: string[] = [];
  const target = choice.target, same = target === source.name;
  await fs.rm(meta, { recursive: true, force: true });
  await fs.mkdir(meta, { recursive: true, mode: 0o700 });
  const write = (name: string, body: string) => fs.writeFile(path.join(meta, name), body, { mode: 0o600 });
  await write("nginx.conf", "");
  const has = (part: (typeof PARTS)[number]) => choice.parts.includes(part);
  let records: Record<string, unknown> & { domain: Record<string, unknown> };
  if (source.package) {
    const origin = path.join(work, "icerik", source.package);
    records = JSON.parse(await fs.readFile(path.join(origin, "panel-records.json"), "utf8"));
    for (const [name, wanted] of [["certificates.pem", has("ssl")], ["dkim.private", has("dns")], ["dns-records.json", has("dns")]] as const) {
      if (wanted && same) await fs.copyFile(path.join(origin, name), path.join(meta, name)).catch(() => {});
    }
    records.domain.directory_path = String(records.domain.directory_path ?? "").replace(`/${source.name}/`, `/${target}/`);
    records.cron_jobs = has("cron") ? ((records.cron_jobs as object[] | undefined) ?? []).map((job) => ({ ...job, enabled: false })) : [];
    records.databases = [];
    if (!has("mail")) Object.assign(records, { mail_accounts: [], mail_aliases: [] });
    records.mail_accounts = ((records.mail_accounts as Array<{ local_part: string }>) ?? []).filter((account) => !existing.mail.has(account.local_part));
    records.ftp_accounts = has("ftp") && same ? ((records.ftp_accounts as Array<{ username: string }>) ?? []).filter((account) => !existing.ftp.has(account.username)) : [];
    if (!same) records.domain_aliases = [];
  } else {
    const redirects = source.redirects.flatMap((rule) => redirectSchema.safeParse(rule).data ?? []);
    const mailboxes = has("mail") ? source.mailboxes.filter((box) => !existing.mail.has(box.local)) : [];
    const accounts = [];
    for (const box of mailboxes) {
      if (!box.hash) notes.push(`${box.local}@${target} için yeni parola belirleyin.`);
      accounts.push({ local_part: box.local, password_hash: box.hash ?? (await existing.unknownHash()), quota_mb: box.quota_mb, enabled: true, rules: box.rules });
    }
    const ftp = [];
    const names = new Set(existing.ftp);
    for (const account of has("ftp") ? source.ftp : []) {
      if (existing.moved.has(account.user)) continue;
      const cleaned = account.user.toLowerCase().replace(/[^a-z0-9_-]/g, "_").replace(/^[^a-z]+/, "").slice(0, 28).padEnd(3, "_");
      const username = unique(cleaned, names);
      if (username !== account.user) notes.push(`${account.user} FTP hesabı burada ${username} adıyla açıldı.`);
      if (!account.hash) notes.push(`${username} FTP hesabı kapalı açıldı; yeni parola verip açın.`);
      ftp.push({ username, password_hash: account.hash ?? (await existing.unknownHash()), home_dir: path.join(domainRootPath(target), account.folder || "public"), quota_mb: null, enabled: account.hash !== null });
    }
    const jobs = [];
    for (const job of has("cron") ? source.cron : []) {
      const parsed = cronJobInputSchema.safeParse({ name: `Taşınan görev ${jobs.length + 1}`, schedule: job.schedule, command: job.command, enabled: false });
      if (parsed.success && jobs.length < MAX_JOBS_PER_DOMAIN) jobs.push(parsed.data);
      else notes.push(`Şu görev taşınamadı, elle ekleyin: ${job.schedule} ${job.command.slice(0, 200)}`);
    }
    const forwards = [];
    for (const alias of has("mail") ? source.mail_aliases : []) {
      const parsed = aliasSchema.safeParse({ ...alias, targets: alias.targets.map((item) => (same ? item : item.replace(new RegExp(`@${source.name.replaceAll(".", "\\.")}$`), `@${target}`))) });
      if (parsed.success) forwards.push(parsed.data);
      else notes.push(`${alias.local_part}@${target} yönlendirmesi taşınamadı: ${alias.targets.join(", ").slice(0, 200)}`);
    }
    records = {
      domain: {
        ssl_status: has("ssl") && same && source.certificate !== null, ssl_type: "custom", runtime_type: source.runtime === "php" ? "php" : "static", php_version: choice.php,
        web_settings: { engine: source.runtime === "php" ? source.engine : "nginx", redirects }, directory_path: path.join(domainRootPath(target), source.document_root), parent: source.parent,
      },
      domain_aliases: same ? source.aliases : [],
      mail_accounts: accounts,
      mail_aliases: forwards,
      ftp_accounts: ftp,
      cron_jobs: jobs,
    };
    if (has("ssl") && same && source.certificate?.chain) await write("certificates.pem", `###custom.fullchain###\n${source.certificate.chain}\n###custom.privkey###\n${source.certificate.key}\n`);
    if (has("dns") && same && source.zone) {
      const draft = await draftDns(source.zone, target, existing.serverIp, existing.dkim);
      notes.push(...draft.notes);
      if (draft.records.length > 1) await write("dns-records.json", JSON.stringify(draft.records));
    }
  }
  // Kaynak yayındayken bu sunucu alan adının postasını üstlenmez ve DNS'i yayınlamaz; ikisi de kesimde değişir.
  Object.assign(records.domain, { dns_provider: "none", mail_routing: "external", owner: null });
  await write("panel-records.json", JSON.stringify(records));
  return notes;
}
