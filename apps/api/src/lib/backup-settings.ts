import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { z } from "zod";
import { createDnsRecordInputSchema, cronJobInputSchema, dnsProviderSchema, type CreateDnsRecordInput } from "@studio-panel/shared";
import { env } from "../env.js";
import { MAX_JOBS_PER_DOMAIN } from "./cron.js";
import { dkimPrivateKeyPath } from "./dkim.js";
import { applyDomainLocalDns } from "./dnsProvision.js";
import { domainRootPath, isNginxDeployed, isPublishPaused } from "./domain.js";
import { applyPureFtpdReload, assertValidUsername, ftpHomeDir, writePureFtpdPasswd } from "./ftp.js";
import { ensureIsolatedForPhp } from "./isolation.js";
import { aliasSchema, parseAccountRules, parseDomainFilters } from "./mail-rules.js";
import { applyMailReload, assertValidLocalPart, writeDovecotUsers } from "./mail.js";
import { applyNginxConfig } from "./nginx-apply.js";
import { settleDomain } from "./node-publishing.js";
import { renderVhostConfig } from "./nginxTemplate.js";
import { discoverPhpVersions, readRuntime, type DomainRuntime, validateRuntimeInput } from "./runtime.js";
import { enableRedis, hasRedis, REDIS_MAX_MB, REDIS_MIN_MB } from "./redis.js";
import { importCertificates } from "./ssl-backup.js";
import { changeSite, foreignParent, nameInUse, readSite } from "./web-hosting.js";
import { documentRootSchema, parseWebSettings } from "./web-settings.js";

/**
 * Yedekteki panel kayıtlarını (posta, FTP, DNS, DKIM, yayın ayarı, SSL) geri kurar.
 *
 * Arşiv başka bir sunucudan taşınmış olabilir: içindeki her değer, panelin
 * formlarından gelmiş gibi doğrulanır. Parola özetleri iki noktayla ayrılan
 * hesap dosyalarına yazıldığı için biçimleri özellikle dar tutulur.
 */
const cryptHash = z.string().regex(/^\$6\$[A-Za-z0-9./]{1,16}\$[A-Za-z0-9./]{86}$/, "parola özeti tanınmıyor");
const quota = z.number().int().positive().nullable();

const recordsSchema = z.object({
  domain: z.object({
    ssl_status: z.boolean().nullish(),
    ssl_type: z.enum(["letsencrypt", "custom"]).nullish(),
    ssl_issuer: z.string().max(255).nullish(),
    runtime_type: z.string(),
    php_version: z.string().nullish(),
    proxy_port: z.number().nullish(),
    previous_runtime: z
      .object({ runtime_type: z.string(), php_version: z.string().nullish(), proxy_port: z.number().nullish() })
      .nullish()
      .catch(null),
    dns_provider: dnsProviderSchema.catch("none"),
    mail_quota_default_mb: quota.nullish(),
    // v3'ten önceki yedeklerde yok.
    mail_routing: z.enum(["local", "external"]).catch("local"),
    mail_filters: z.unknown().optional(),
    web_settings: z.unknown().optional(),
    directory_path: z.string().max(500).optional().catch(undefined),
    parent: z.string().max(255).nullish().catch(null),
    owner: z.object({ email: z.string(), username: z.string() }).nullish().catch(null),
  }),
  domain_aliases: z.array(z.object({ name: z.string().max(253).regex(/^[a-z0-9.-]+$/), kind: z.enum(["alias", "redirect"]) })).max(200).default([]),
  mail_accounts: z.array(
    z.object({ local_part: z.string(), password_hash: cryptHash, quota_mb: quota, enabled: z.boolean(), rules: z.unknown().optional() }),
  ),
  mail_aliases: z.array(aliasSchema).default([]),
  ftp_accounts: z.array(
    z.object({
      username: z.string(),
      password_hash: cryptHash,
      home_dir: z.string(),
      quota_mb: quota,
      enabled: z.boolean(),
    }),
  ),
  // Eski yedeklerde yok.
  databases: z
    .array(
      z.object({
        engine: z.enum(["postgres", "mysql"]),
        name: z.string(),
        user: z.string(),
        password_hash: z.string().nullable(),
      }),
    )
    .default([]),
  // Eski yedeklerde yok; o zaman mevcut görevlere dokunulmaz.
  cron_jobs: z.array(cronJobInputSchema).max(MAX_JOBS_PER_DOMAIN).optional(),
  redis: z
    .object({ memory_mb: z.number().int().min(REDIS_MIN_MB).max(REDIS_MAX_MB), password_sha256: z.string().regex(/^[0-9a-f]{64}$/) })
    .nullish(),
});
export type BackupRecords = z.infer<typeof recordsSchema>;

export async function readBackupRecords(metaDir: string): Promise<BackupRecords> {
  const parsed = recordsSchema.safeParse(JSON.parse(await fs.readFile(path.join(metaDir, "panel-records.json"), "utf8")));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Yedekteki panel kayıtları okunamadı (${issue.path.join(".")}: ${issue.message}).`);
  }
  return parsed.data;
}

export interface SettingsResult {
  restored: string[];
  /** Kullanıcının bilmesi veya yapması gerekenler. */
  notes: string[];
  failed: Array<{ name: string; error: string }>;
}

interface RestoredDomain {
  id: number;
  domain_name: string;
  directory_path: string;
}

async function readIfPresent(file: string): Promise<string | null> {
  return fs.readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
}

async function restoreMail(pg: Pool, domain: RestoredDomain, records: BackupRecords): Promise<string> {
  for (const account of records.mail_accounts) {
    assertValidLocalPart(account.local_part);
    await pg.query(
      `INSERT INTO mail_accounts (domain_id, local_part, password_hash, quota_mb, enabled, rules) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (domain_id, local_part) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, quota_mb = EXCLUDED.quota_mb, enabled = EXCLUDED.enabled, rules = EXCLUDED.rules`,
      [domain.id, account.local_part, account.password_hash, account.quota_mb, account.enabled, JSON.stringify(parseAccountRules(account.rules))],
    );
  }
  for (const alias of records.mail_aliases) {
    await pg.query(
      `INSERT INTO mail_aliases (domain_id, local_part, targets, enabled) VALUES ($1,$2,$3,$4)
       ON CONFLICT (domain_id, local_part) DO UPDATE SET targets = EXCLUDED.targets, enabled = EXCLUDED.enabled`,
      [domain.id, alias.local_part, alias.targets, alias.enabled],
    );
  }
  await pg.query("UPDATE domains SET mail_quota_default_mb = $1, mail_routing = $3, mail_filters = $4 WHERE id = $2", [
    records.domain.mail_quota_default_mb ?? null,
    domain.id,
    records.domain.mail_routing,
    JSON.stringify(parseDomainFilters(records.domain.mail_filters)),
  ]);
  await writeDovecotUsers(pg, env.VHOSTS_ROOT);
  const reload = await applyMailReload();
  if (!reload.applied) throw new Error(`posta servisi yenilenemedi: ${reload.error}`);
  return records.mail_accounts.length ? `${records.mail_accounts.length} posta hesabı` : "";
}

async function restoreFtp(pg: Pool, domain: RestoredDomain, records: BackupRecords): Promise<string> {
  const root = domainRootPath(domain.domain_name);
  const taken: string[] = [];
  for (const account of records.ftp_accounts) {
    assertValidUsername(account.username);
    // Hesap domain dizininin dışına asla açılmaz.
    const home = path.resolve(account.home_dir);
    const inside = home.startsWith(`${root}/`) && !/[:\n\r]/.test(home);
    const { rowCount } = await pg.query(
      `INSERT INTO ftp_accounts (domain_id, username, password_hash, home_dir, quota_mb, enabled)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (username) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, home_dir = EXCLUDED.home_dir,
             quota_mb = EXCLUDED.quota_mb, enabled = EXCLUDED.enabled
         WHERE ftp_accounts.domain_id = EXCLUDED.domain_id`,
      [
        domain.id,
        account.username,
        account.password_hash,
        inside ? home : ftpHomeDir(domain.domain_name),
        account.quota_mb,
        account.enabled,
      ],
    );
    if (!rowCount) taken.push(account.username);
  }
  await writePureFtpdPasswd(pg, env.VHOSTS_ROOT);
  const reload = await applyPureFtpdReload();
  if (!reload.applied) throw new Error(`FTP servisi yenilenemedi: ${reload.error}`);
  if (taken.length) throw new Error(`şu kullanıcı adları artık başka bir domainde: ${taken.join(", ")}`);
  return records.ftp_accounts.length ? `${records.ftp_accounts.length} FTP hesabı` : "";
}

async function restoreCron(pg: Pool, domain: RestoredDomain, records: BackupRecords): Promise<string | null> {
  if (!records.cron_jobs) return null;
  const jobs = records.cron_jobs;
  await pg.query(
    `WITH old AS (DELETE FROM cron_jobs WHERE domain_id = $1)
     INSERT INTO cron_jobs (domain_id, name, schedule, command, enabled)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::boolean[])`,
    [domain.id, jobs.map((j) => j.name), jobs.map((j) => j.schedule), jobs.map((j) => j.command), jobs.map((j) => j.enabled)],
  );
  return jobs.length ? `${jobs.length} zamanlanmış görev` : null;
}

/** Yedekteki DNS kayıtları, panelin formundan gelmiş gibi doğrulanmış olarak. */
export async function readDnsBackup(metaDir: string): Promise<{ records: CreateDnsRecordInput[]; rejected: string[] }> {
  const rows = z.array(z.record(z.string(), z.unknown())).parse(
    JSON.parse(await fs.readFile(path.join(metaDir, "dns-records.json"), "utf8")),
  );
  const dnsRecords: CreateDnsRecordInput[] = [];
  const rejected: string[] = [];
  for (const row of rows) {
    // Tabloda boş alanlar NULL; form şeması ise alanın hiç olmamasını bekler.
    const filled = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
    // Cloudflare'de "otomatik" süre 1 olarak tutulur; formda bu değer yoktur.
    const automatic = filled.ttl === 1;
    const parsed = createDnsRecordInputSchema.safeParse(automatic ? { ...filled, ttl: 60 } : filled);
    if (parsed.success) dnsRecords.push(automatic ? { ...parsed.data, ttl: 1 } : parsed.data);
    else rejected.push(`${String(row.record_type)} ${String(row.name)}`);
  }
  return { records: dnsRecords, rejected };
}

/** Ad, sınır ve yetki denetimi panelden ek ad eklerken neyse odur. */
async function restoreAliases(pg: Pool, domain: RestoredDomain, records: BackupRecords, notes: string[]): Promise<number> {
  const { rows } = await pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [domain.id]);
  let added = 0;
  for (const { name, kind } of records.domain_aliases) {
    if (nameInUse(name, domain.domain_name) || (await foreignParent(pg, name, rows[0].user_id))) {
      notes.push(`${name} bu sunucuda başka bir site tarafından kullanılıyor; ek ad olarak eklenmedi.`);
      continue;
    }
    const { rowCount } = await pg.query("INSERT INTO domain_aliases (domain_id, name, kind) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [domain.id, name, kind]);
    added += rowCount ?? 0;
  }
  return added;
}

async function restoreDns(
  pg: Pool,
  domain: RestoredDomain,
  metaDir: string,
  fresh: boolean,
  notes: string[],
): Promise<string> {
  const { records: dnsRecords, rejected } = await readDnsBackup(metaDir);
  // Yaşayan domainde eksik bir listeyle mevcut kayıtların yerine geçilmez.
  if (rejected.length && !fresh) throw new Error(`şu kayıtlar geri yüklenemiyor: ${rejected.join(", ")}`);
  if (rejected.length) notes.push(`Şu DNS kayıtları geri yüklenemedi, elle ekleyin: ${rejected.join(", ")}.`);

  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM dns_records WHERE domain_id = $1", [domain.id]);
    for (const record of dnsRecords) {
      await client.query(
        `INSERT INTO dns_records (domain_id, record_type, name, content, ttl, priority, weight, port, proxied, cloudflare_id, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NOW())`,
        [
          domain.id,
          record.record_type,
          record.name,
          record.content,
          record.ttl,
          record.priority ?? null,
          record.weight ?? null,
          record.port ?? null,
          record.proxied,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // DKIM anahtarı DNS'teki açık anahtarla eşleşir; ikisi birlikte döner.
  const dkim = await readIfPresent(path.join(metaDir, "dkim.private"));
  if (dkim) {
    const target = dkimPrivateKeyPath(domain.domain_name);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, dkim, { mode: 0o600 });
    const reload = await applyMailReload();
    if (!reload.applied) throw new Error(`DKIM anahtarı yüklenemedi: ${reload.error}`);
  }

  const elsewhere = [
    ...new Set(dnsRecords.filter((r) => r.record_type === "A" && r.content !== env.SERVER_PUBLIC_IP).map((r) => r.content)),
  ];
  if (env.SERVER_PUBLIC_IP && elsewhere.length) {
    notes.push(`Bazı A kayıtları bu sunucuyu (${env.SERVER_PUBLIC_IP}) göstermiyor: ${elsewhere.join(", ")}.`);
  }
  return `${dnsRecords.length} DNS kaydı${dkim ? " ve DKIM anahtarı" : ""}`;
}

async function publish(domain: RestoredDomain, runtime: DomainRuntime, certificate?: "live" | "custom") {
  await renderVhostConfig(domain.domain_name, domain.directory_path, runtime, certificate ? { certificate } : {});
  const result = await applyNginxConfig(domain.domain_name);
  if (!result.applied) throw new Error(`Nginx ayarı uygulanamadı: ${result.error}`);
}

/**
 * PHP ayarları, site motoru, yönlendirmeler ve site klasörü. Ekrandaki "Kaydet" ile aynı yol: dener, ölçer,
 * site kötüleşirse geri alır. v3'ten önceki yedekte bu kayıt yoktur, bugünkü ayara dokunulmaz.
 */
async function restoreWeb(pg: Pool, domain: RestoredDomain, records: BackupRecords, app: boolean, notes: string[]): Promise<void> {
  if (records.domain.web_settings === undefined || records.domain.web_settings === null) return;
  const { engine, php, ...rest } = parseWebSettings(records.domain.web_settings);
  const root = records.domain.directory_path ? path.relative(domainRootPath(domain.domain_name), records.domain.directory_path) : "";
  const folder = documentRootSchema.safeParse(root);
  try {
    await changeSite(pg, domain.id, { web: app ? rest : { ...rest, engine, php }, ...(!app && folder.success ? { document_root: folder.data } : {}) }, { admin: true });
  } catch (err) {
    // Site yine de açıktır; yalnız ek ayarlar eksik kalır ve nedeni söylenir.
    notes.push(`Site ayarlarının bir kısmı uygulanamadı: ${(err as Error).message}`);
  }
}

export const SETTINGS_PARTS = ["mail", "dns", "site", "redis", "ftp", "cron", "ssl"] as const;
export type SettingsPart = (typeof SETTINGS_PARTS)[number];

/**
 * @param fresh Domain panelde yeni açıldı (silinmişti veya başka sunucudan
 *   geliyor). Yaşayan bir domainde Cloudflare kayıtlarına dokunulmaz ve
 *   yayında olmayan site kendiliğinden yayına alınmaz.
 */
export async function restoreSettings(
  pg: Pool,
  domain: RestoredDomain,
  metaDir: string,
  records: BackupRecords,
  fresh: boolean,
  only: ReadonlySet<SettingsPart> = new Set(SETTINGS_PARTS),
): Promise<SettingsResult> {
  const result: SettingsResult = { restored: [], notes: [], failed: [] };
  // Parçalar birbirinden bağımsız: biri dönemezse diğerleri yine kurulur ama
  // eksik kalan sonuçta açıkça görünür.
  const step = async (name: string, run: () => Promise<string | null>) => {
    try {
      const done = await run();
      if (done) result.restored.push(done);
    } catch (err) {
      result.failed.push({ name, error: (err as Error).message });
    }
  };

  if (only.has("mail")) await step("E-posta", () => restoreMail(pg, domain, records));

  const { dns_provider: provider } = records.domain;
  if (only.has("dns")) await step("DNS", async () => {
    if (fresh) await pg.query("UPDATE domains SET dns_provider = $1 WHERE id = $2", [provider, domain.id]);
    const { rows } = await pg.query<{ dns_provider: string }>("SELECT dns_provider FROM domains WHERE id = $1", [domain.id]);
    if (rows[0].dns_provider === "cloudflare" && !fresh) {
      result.notes.push("DNS kayıtları Cloudflare'de yönetildiği için değiştirilmedi.");
      return null;
    }
    const done = await restoreDns(pg, domain, metaDir, fresh, result.notes);
    if (rows[0].dns_provider === "cloudflare") {
      result.notes.push("DNS kayıtları panele yazıldı, Cloudflare'e gönderilmedi. DNS sekmesinden gönderebilirsiniz.");
    } else if (rows[0].dns_provider === "local") {
      const applied = await applyDomainLocalDns(pg, domain.id, domain.domain_name);
      if (!applied.applied) throw new Error(`DNS sunucusuna uygulanamadı: ${applied.apply_error}`);
    }
    return done;
  });

  if (fresh && records.domain.parent) {
    const { rowCount } = await pg.query("UPDATE domains SET parent_id = p.id FROM domains p WHERE domains.id = $1 AND p.domain_name = $2 AND p.user_id = domains.user_id", [domain.id, records.domain.parent]);
    if (!rowCount) result.notes.push(`Üst alan adı ${records.domain.parent} panelde bu hesapta yok; site bağımsız alan adı olarak açıldı.`);
  }

  let runtime: DomainRuntime;
  let keepPrevious = false;
  let unlinked: Array<{ server_id: number | null }> = [];
  if (!only.has("site")) {
    runtime = await readRuntime(pg, domain.id);
    keepPrevious = true;
  } else if (records.domain.runtime_type === "app") {
    // Uygulama domain yedeğinde değildir. Hâlâ bu domaine bağlıysa öyle kalır.
    const { rows } = await pg.query("SELECT 1 FROM apps WHERE domain_id = $1", [domain.id]);
    const previous = records.domain.previous_runtime;
    keepPrevious = rows.length > 0;
    runtime = keepPrevious ? await readRuntime(pg, domain.id) : validateRuntimeInput(previous ?? { runtime_type: "static" });
    if (!keepPrevious) {
      result.notes.push(
        previous
          ? "Bu site bir uygulamaya bağlıydı. Uygulama yedekte olmadığı için uygulamadan önceki yayın ayarıyla açıldı."
          : "Bu site bir uygulamaya bağlıydı. Uygulama yedekte olmadığı için site dosyalarıyla açıldı.",
      );
    }
  } else {
    runtime = validateRuntimeInput(records.domain);
    ({ rows: unlinked } = await pg.query<{ server_id: number | null }>("UPDATE apps SET domain_id = NULL WHERE domain_id = $1 RETURNING server_id", [domain.id]));
  }
  const wasPublished = (await readIfPresent(path.join(metaDir, "nginx.conf"))) !== null;
  const publishable = !isPublishPaused(domain.domain_name) && (isNginxDeployed(domain.domain_name) || (fresh && wasPublished));
  let published = false;
  if (only.has("site")) await step("Yayın ayarı", async () => {
    if (runtime.runtime_type === "php" && !(await discoverPhpVersions()).includes(runtime.php_version!)) {
      throw new Error(`bu sunucuda PHP ${runtime.php_version} yok; site sürümü elle seçilmeli`);
    }
    await pg.query("UPDATE domains SET runtime_type = $1, php_version = $2, proxy_port = $3, previous_runtime = CASE WHEN $5 THEN previous_runtime END WHERE id = $4", [
      runtime.runtime_type,
      runtime.php_version,
      runtime.proxy_port,
      domain.id,
      keepPrevious,
    ]);
    if (runtime.runtime_type === "php") await ensureIsolatedForPhp(pg, domain.id, domain.domain_name);
    const names = await restoreAliases(pg, domain, records, result.notes);
    if (publishable) {
      await publish(domain, await readRuntime(pg, domain.id));
      published = true;
    }
    await restoreWeb(pg, domain, records, keepPrevious, result.notes);
    if (!publishable) return null;
    return names ? `yayın ayarı ve ${names} ek ad` : "yayın ayarı";
  });
  else published = isNginxDeployed(domain.domain_name) && !isPublishPaused(domain.domain_name);
  // Uzak sunucudaki uygulamadan ayrıldıysa DNS bu sunucuya döner.
  if (unlinked.length) {
    const warning = await settleDomain(pg, domain.id, unlinked.map((app) => app.server_id));
    if (warning) result.notes.push(warning);
  }

  if (only.has("redis")) await step("Redis", async () => {
    if (!records.redis || (await hasRedis(pg, domain.id))) return null;
    await enableRedis(pg, domain, records.redis.memory_mb, true, records.redis.password_sha256);
    return "Redis (önbelleği boş)";
  });

  // İzolasyon dosya sahibini değiştirdiği için FTP hesapları ondan sonra yazılır.
  if (only.has("ftp")) await step("FTP", () => restoreFtp(pg, domain, records));

  if (only.has("cron")) await step("Zamanlanmış görevler", () => restoreCron(pg, domain, records));

  if (only.has("ssl")) await step("SSL", async () => {
    const pem = await readIfPresent(path.join(metaDir, "certificates.pem"));
    if (!pem) {
      if (records.domain.ssl_status) result.notes.push("Bu yedekte SSL sertifikası yok; SSL sekmesinden yeniden alın.");
      return null;
    }
    const certificates = await importCertificates(domain.domain_name, pem);
    if (!records.domain.ssl_status || !published) return null;
    const custom = records.domain.ssl_type === "custom" && certificates.custom !== null;
    const expiry = custom ? certificates.custom : certificates.live;
    if (!expiry) throw new Error(certificates.log.split("\n").at(-1) || "yedekteki sertifika kurulamadı");
    await publish(await readSite(pg, domain.id), await readRuntime(pg, domain.id), custom ? "custom" : "live");
    await pg.query(
      `UPDATE domains SET ssl_status = TRUE, ssl_expiry = $1::timestamptz, ssl_type = $2, ssl_issuer = $3 WHERE id = $4`,
      [expiry, custom ? "custom" : "letsencrypt", custom ? (records.domain.ssl_issuer ?? null) : null, domain.id],
    );
    return certificates.webmail ? "SSL sertifikaları (webmail dahil)" : "SSL sertifikası";
  });

  return result;
}
