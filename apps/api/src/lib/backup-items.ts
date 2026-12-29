import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Pool } from "pg";
import { z } from "zod";
import { indexOf, openBackup, readManifestOf, withWork, type FileEntry, type FileIndex } from "./backup-chain.js";
import { loadDump, restoreDatabase } from "./backup-restore.js";
import { readBackupRecords, readDnsBackup, restoreSettings, SETTINGS_PARTS, type BackupRecords, type SettingsPart } from "./backup-settings.js";
import { BackupError, type BackupManifest } from "./backup-snapshot.js";
import { freeBytes, localTarget, type StoredBackup } from "./backup-storage.js";
import { createDatabase } from "./databases.js";
import { applyDomainLocalDns } from "./dnsProvision.js";
import { domainRootPath } from "./domain.js";
import { assertValidLocalPart, maildirPath, writeDovecotUsers, applyMailReload } from "./mail.js";
import { env } from "../env.js";
import { rootArgs, runRoot } from "./root.js";

/**
 * Yedekten tek tek geri yükleme: dosya, klasör, veritabanı, posta kutusu, DNS bölgesi, SSL ve site ayarı.
 * Önizleme hiçbir şeye dokunmaz. Dosya işleri sitenin kendi kullanıcısıyla yapılır (site-files.py).
 */
const relative = z
  .string()
  .max(1000)
  .transform((value) => value.replace(/^\/+|\/+$/g, ""))
  .refine((value) => !value.includes("\0") && !value.split("/").some((part) => part === ".." || part === "."), "Yol geçersiz.")
  .refine((value) => value.split("/")[0] !== "mail", "Posta klasörü dosya olarak geri yüklenmez; posta kutusunu seçin.");
const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "Ad küçük harfle başlamalı; harf, rakam ve alt çizgi içerebilir.");
export const itemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("files"), paths: z.array(relative).min(1).max(200), dest: relative.default(""), conflict: z.enum(["replace", "skip", "both"]).default("replace") }).strict(),
  z.object({ kind: z.literal("database"), engine: z.enum(["postgres", "mysql"]), name: identifier, as: identifier.optional(), password: z.string().max(72).optional() }).strict(),
  z.object({ kind: z.literal("mailbox"), local_part: z.string().min(1).max(64), mode: z.enum(["merge", "folder"]).default("merge") }).strict(),
  z.object({ kind: z.literal("dns"), mode: z.enum(["merge", "replace"]).default("merge") }).strict(),
  z.object({ kind: z.literal("settings"), parts: z.array(z.enum(SETTINGS_PARTS)).min(1) }).strict(),
]);
export type RestoreItem = z.infer<typeof itemSchema>;
export interface RestoreTarget {
  id: number;
  domain_name: string;
  directory_path: string;
  user_id: number;
}
/** Bu parçalar müşterinin kendi verisidir; gerisi sunucunun DNS, sertifika ve hesap ayarına dokunur. */
export const CUSTOMER_ITEMS: ReadonlySet<RestoreItem["kind"]> = new Set(["files", "database", "mailbox"]);

export async function findBackup(domain: string, name: string): Promise<{ stored: StoredBackup; manifest: BackupManifest }> {
  const stored = await localTarget.resolve(domain, name);
  if (!stored) throw new BackupError("Yedek bulunamadı.", 404);
  const manifest = await readManifestOf(stored).catch(() => {
    throw new BackupError("Yedeğin manifest dosyası okunamadı; bu yedek geri yüklenemez.", 422);
  });
  if (manifest.domain_name !== domain) throw new BackupError("Bu arşiv başka bir alan adına ait.", 422);
  return { stored, manifest };
}

const inside = (index: FileIndex, folder: string): FileEntry[] => [...index.values()].filter((entry) => entry.p === folder || entry.p.startsWith(`${folder}/`) || folder === "");
const size = (entries: FileEntry[]) => entries.reduce((sum, entry) => sum + (entry.s ?? 0), 0);
const siteOnly = (entries: FileEntry[]) => entries.filter((entry) => entry.p.split("/")[0] !== "mail");

/** Yedeğin içinde gezinme: bir klasörün içi, veritabanları, posta kutuları. */
export async function contents(domain: string, name: string, folder: string) {
  const { stored, manifest } = await findBackup(domain, name);
  const index = await indexOf(domain, stored), prefix = folder ? `${folder}/` : "";
  const children = new Map<string, { name: string; type: "f" | "d" | "l"; size: number; files: number }>();
  for (const entry of siteOnly([...index.values()])) {
    if (!entry.p.startsWith(prefix)) continue;
    const [child, ...below] = entry.p.slice(prefix.length).split("/");
    const row = children.get(child) ?? { name: child, type: below.length ? "d" : entry.t, size: 0, files: 0 };
    row.size += entry.s ?? 0;
    if (entry.t !== "d") row.files += 1;
    children.set(child, row);
  }
  if (folder && !children.size && index.get(folder)?.t !== "d") throw new BackupError("Klasör bu yedekte yok.", 404);
  const boxes = new Map<string, FileEntry[]>();
  for (const entry of index.values()) {
    const [top, box] = entry.p.split("/");
    if (top === "mail" && box) boxes.set(box, [...(boxes.get(box) ?? []), entry]);
  }
  return {
    name,
    created_at: manifest.created_at,
    folder,
    entries: [...children.values()].sort((a, b) => Number(b.type === "d") - Number(a.type === "d") || a.name.localeCompare(b.name)).slice(0, 2000),
    databases: manifest.databases.map(({ engine, name: database, bytes }) => ({ engine, name: database, bytes })),
    mailboxes: [...boxes].filter(([box, entries]) => entries.some((entry) => entry.p === `mail/${box}` && entry.t === "d")).map(([box, entries]) => ({ local_part: box, messages: entries.filter(isMessage).length, bytes: size(entries) })),
    settings: SETTINGS_PARTS,
  };
}
const isMessage = (entry: FileEntry) => entry.t === "f" && /\/(cur|new)\/[^/]+$/.test(entry.p);

export interface ItemPreview {
  item: RestoreItem["kind"];
  label: string;
  /** Eklenecek, değişecek ve aynı kalan nesne sayısı. */
  added: number;
  changed: number;
  same: number;
  bytes: number;
  sample: Array<{ name: string; state: "new" | "changed" | "conflict" | "removed" }>;
  notes: string[];
  /** Bu parça bu hâliyle geri yüklenemez. */
  blocked: string | null;
}

/** Dosyaların bugünkü hâliyle kıyası; içerikleri aynı olanlar yeniden yazılmaz. */
async function compareFiles(domain: string, index: FileIndex, item: Extract<RestoreItem, { kind: "files" }>) {
  const wanted = new Map<string, FileEntry>();
  const missing: string[] = [];
  for (const folder of item.paths) {
    const found = siteOnly(inside(index, folder));
    if (!found.length) missing.push(folder);
    for (const entry of found) wanted.set(entry.p, entry);
  }
  const at = (name: string) => (item.dest ? `${item.dest}/${name}` : name);
  const paths = item.paths.map(at).map((name) => name || ".");
  const live = new Map<string, FileEntry>();
  if (wanted.size) {
    for (const line of (await runRoot(["site-files.py", "index", domain], { paths }, 600_000)).split("\n").filter(Boolean)) {
      const entry = JSON.parse(line) as FileEntry;
      live.set(entry.p, entry);
    }
  }
  const files = [...wanted.values()].filter((entry) => entry.t !== "d");
  const fresh = files.filter((entry) => !live.has(at(entry.p)));
  const changed = files.filter((entry) => { const now = live.get(at(entry.p)); return now !== undefined && !(now.t === entry.t && now.h === entry.h && now.l === entry.l); });
  const folders = [...wanted.values()].filter((entry) => entry.t === "d" && !live.has(at(entry.p)));
  return { missing, fresh, changed, folders, same: files.length - fresh.length - changed.length };
}

const dnsKey = (record: { record_type: string; name: string; content: string; priority?: number | null }) => `${record.record_type} ${record.name} ${record.content} ${record.priority ?? ""}`.toLowerCase();
async function compareDns(pg: Pool, domainId: number, metaDir: string) {
  const backup = await readDnsBackup(metaDir);
  const { rows } = await pg.query<{ record_type: string; name: string; content: string; priority: number | null }>("SELECT record_type, name, content, priority FROM dns_records WHERE domain_id = $1", [domainId]);
  const now = new Set(rows.map(dnsKey)), old = new Set(backup.records.map(dnsKey));
  return { ...backup, fresh: backup.records.filter((record) => !now.has(dnsKey(record))), gone: rows.filter((row) => !old.has(dnsKey(row))), same: backup.records.filter((record) => now.has(dnsKey(record))).length };
}

/** Kutudaki iletiler: klasör ve bayraklardan bağımsız benzersiz ad. */
async function liveMessages(box: string): Promise<Set<string>> {
  const found = new Set<string>();
  const folders = [".", ...(await fs.readdir(box).catch(() => [] as string[])).filter((name) => name.startsWith("."))];
  for (const folder of folders) {
    for (const state of ["cur", "new"]) {
      for (const file of await fs.readdir(path.join(box, folder, state)).catch(() => [] as string[])) found.add(`${folder}/${file.split(":")[0]}`);
    }
  }
  return found;
}
const messageKey = (entry: FileEntry, box: string) => {
  const rest = entry.p.slice(`mail/${box}/`.length).split("/");
  return { folder: rest.length === 3 ? rest[0] : ".", key: `${rest.length === 3 ? rest[0] : "."}/${rest.at(-1)!.split(":")[0]}` };
};
async function compareMailbox(domain: string, index: FileIndex, box: string) {
  const entries = inside(index, `mail/${box}`).filter(isMessage);
  const have = await liveMessages(maildirPath(domain, box));
  return { entries, fresh: entries.filter((entry) => !have.has(messageKey(entry, box).key)) };
}

const EMPTY = { added: 0, changed: 0, same: 0, bytes: 0, sample: [], notes: [], blocked: null };
const SAMPLE = 50;

/** Hiçbir şeye dokunmadan ne olacağını anlatır. */
export async function previewItems(pg: Pool, domain: RestoreTarget, name: string, items: RestoreItem[]): Promise<{ created_at: string; items: ItemPreview[]; warnings: string[]; ok: boolean }> {
  const { stored, manifest } = await findBackup(domain.domain_name, name);
  const warnings: string[] = [];
  const { rows: owner } = await pg.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [domain.user_id]);
  if (manifest.owner && owner[0] && manifest.owner.toLowerCase() !== owner[0].email.toLowerCase()) warnings.push(`Bu yedek alınırken alan adının sahibi ${manifest.owner} idi, şimdi ${owner[0].email}. Yedekteki veriler önceki sahibe ait olabilir.`);
  if (!manifest.complete) warnings.push("Bu yedek eksik parça uyarısıyla alınmış.");
  const list = await withWork(async (work) => {
    const out: ItemPreview[] = [];
    let index: FileIndex | null = null, records: BackupRecords | null = null;
    const readIndexOnce = async () => (index ??= await indexOf(domain.domain_name, stored));
    if (items.some((item) => item.kind === "dns" || item.kind === "settings" || item.kind === "mailbox")) {
      await openBackup(domain.domain_name, stored, work, { paths: [], meta: ["panel-records.json", "dns-records.json"] });
      records = await readBackupRecords(path.join(work, "_studio-panel"));
    }
    for (const item of items) {
      if (item.kind === "files") {
        const diff = await compareFiles(domain.domain_name, await readIndexOnce(), item);
        const bytes = size([...diff.fresh, ...(item.conflict === "skip" ? [] : diff.changed)]), free = freeBytes();
        out.push({
          ...EMPTY, item: item.kind, label: item.paths.map((folder) => folder || "Bütün site dosyaları").join(", ").slice(0, 200) + (item.dest ? ` → ${item.dest}/` : ""),
          added: diff.fresh.length, changed: item.conflict === "skip" ? 0 : diff.changed.length, same: diff.same, bytes,
          sample: [...diff.changed.map((entry) => ({ name: entry.p, state: item.conflict === "skip" ? ("conflict" as const) : ("changed" as const) })), ...diff.fresh.map((entry) => ({ name: entry.p, state: "new" as const }))].slice(0, SAMPLE),
          notes: [
            ...(diff.changed.length && item.conflict === "replace" ? [`Değişen ${diff.changed.length} dosyanın bugünkü hâli silinmez, geri-yukleme-oncesi klasörüne taşınır.`] : []),
            ...(diff.changed.length && item.conflict === "skip" ? [`Bugün farklı olan ${diff.changed.length} dosyaya dokunulmaz.`] : []),
            ...(diff.missing.length ? [`Yedekte yok: ${diff.missing.join(", ").slice(0, 300)}`] : []),
          ],
          blocked: diff.missing.length === item.paths.length ? "Seçilen dosyalar bu yedekte yok." : free !== null && free < bytes * 2.2 ? "Sunucuda bu işlem için yeterli boş alan yok." : null,
        });
      } else if (item.kind === "database") {
        const dump = manifest.databases.find((db) => db.engine === item.engine && db.name === item.name);
        const { rows } = await pg.query<{ domain_id: number }>("SELECT domain_id FROM panel_databases WHERE engine = $1 AND db_name = $2", [item.engine, item.as ?? item.name]);
        const foreign = rows[0] && rows[0].domain_id !== domain.id;
        out.push({
          ...EMPTY, item: item.kind, label: item.as ? `${item.name} → ${item.as}` : item.name, added: rows[0] ? 0 : 1, changed: rows[0] ? 1 : 0, bytes: dump?.bytes ?? 0,
          notes: item.as ? ["Bugünkü veritabanına dokunulmaz; yedek yeni bir veritabanına açılır."] : rows[0] ? ["Bugünkü veritabanının tamamı yedektekiyle değişir. Yedekten sonra eklenen kayıtlar bu veritabanından kalkar; önce güvenlik yedeği alınır."] : ["Veritabanı panelde yok; yedekteki kullanıcı ve parolayla yeniden açılır."],
          blocked: !dump ? "Bu veritabanı yedekte yok." : foreign ? "Bu ad başka bir alan adının veritabanı." : item.as && rows[0] ? "Bu ad zaten kullanılıyor." : null,
        });
      } else if (item.kind === "mailbox") {
        const all = await readIndexOnce(), { rows } = await pg.query<{ quota_mb: number | null }>("SELECT quota_mb FROM mail_accounts WHERE domain_id = $1 AND local_part = $2", [domain.id, item.local_part]);
        const diff = await compareMailbox(domain.domain_name, all, item.local_part);
        const chosen = item.mode === "folder" ? diff.entries : diff.fresh, bytes = size(chosen);
        const used = await folderBytes(maildirPath(domain.domain_name, item.local_part)), full = rows[0]?.quota_mb && used + bytes > rows[0].quota_mb * 1024 * 1024;
        out.push({
          ...EMPTY, item: item.kind, label: `${item.local_part}@${domain.domain_name}`, added: chosen.length, same: item.mode === "folder" ? 0 : diff.entries.length - diff.fresh.length, bytes,
          notes: [item.mode === "folder" ? "İletiler kutuda ayrı bir klasöre konur." : "Yalnız bugün kutuda olmayan iletiler eklenir; mevcut iletiler değişmez.", ...(rows[0] ? [] : ["Hesap panelde yok; yedekteki parolasıyla yeniden açılır."])],
          blocked: !inside(all, `mail/${item.local_part}`).length ? "Bu posta kutusu yedekte yok." : full ? `Kutunun kotası yetmiyor: ${Math.ceil((used + bytes) / 1024 / 1024)} MB gerekiyor, kota ${rows[0].quota_mb} MB.` : !rows[0] && !records?.mail_accounts.some((account) => account.local_part === item.local_part) ? "Hesap panelde ve yedek kayıtlarında yok; önce aynı adla hesap açın." : null,
        });
      } else if (item.kind === "dns") {
        const diff = await compareDns(pg, domain.id, path.join(work, "_studio-panel"));
        const provider = (await pg.query<{ dns_provider: string }>("SELECT dns_provider FROM domains WHERE id = $1", [domain.id])).rows[0]?.dns_provider;
        const text = (record: { record_type: string; name: string; content: string }) => `${record.record_type} ${record.name} ${record.content}`.slice(0, 200);
        out.push({
          ...EMPTY, item: item.kind, label: "DNS bölgesi", added: diff.fresh.length, changed: item.mode === "replace" ? diff.gone.length : 0, same: diff.same,
          sample: [...(item.mode === "replace" ? diff.gone.map((record) => ({ name: text(record), state: "removed" as const })) : []), ...diff.fresh.map((record) => ({ name: text(record), state: "new" as const }))].slice(0, SAMPLE),
          notes: [item.mode === "merge" ? "Bugünkü kayıtlar kalır; yalnız eksik olanlar eklenir." : "Yedekte olmayan kayıtlar silinir.", ...(diff.rejected.length ? [`Tanınmayan kayıtlar atlanır: ${diff.rejected.join(", ").slice(0, 300)}`] : [])],
          blocked: provider === "cloudflare" ? "Bu alan adının DNS'i Cloudflare'de yönetiliyor; kayıtlar oradan geri alınır." : null,
        });
      } else {
        out.push({ ...EMPTY, item: item.kind, label: item.parts.map((part) => PART_LABELS[part]).join(", "), changed: item.parts.length, notes: ["Yedekten sonra açılan hesaplar silinmez; aynı adlı olanlar yedekteki hâline döner."] });
      }
    }
    return out;
  });
  return { created_at: manifest.created_at, items: list, warnings, ok: list.every((item) => item.blocked === null) };
}
export const PART_LABELS: Record<SettingsPart, string> = { mail: "Posta hesapları", dns: "DNS ve DKIM", site: "Site ve PHP ayarı", redis: "Redis", ftp: "FTP hesapları", cron: "Zamanlanmış görevler", ssl: "SSL sertifikaları" };

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (entry.isFile()) total += (await fs.stat(path.join(entry.parentPath, entry.name)).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

/** Güvenlik yedeği gerektiren parçalar: bugünkü veri yerinde değişir ve kenara alınmaz. */
export const replacesData = (item: RestoreItem): boolean => item.kind === "settings" || (item.kind === "dns" && item.mode === "replace") || (item.kind === "database" && !item.as);

/** Tek parçayı geri yükler; ne yapıldığını düz metinle döndürür. */
export async function restoreItem(pg: Pool, domain: RestoreTarget, name: string, item: RestoreItem, stamp: string): Promise<{ text: string; notes: string[]; partial: boolean }> {
  const { stored, manifest } = await findBackup(domain.domain_name, name);
  return withWork(async (work) => {
    const meta = path.join(work, "_studio-panel");
    if (item.kind === "files") return restoreFiles(domain.domain_name, stored, work, item, stamp);
    if (item.kind === "mailbox") return restoreMailbox(pg, domain, stored, work, item, stamp);
    if (item.kind === "database") {
      const dump = manifest.databases.find((db) => db.engine === item.engine && db.name === item.name);
      if (!dump) throw new BackupError("Bu veritabanı yedekte yok.", 404);
      await openBackup(domain.domain_name, stored, work, { paths: [], meta: ["panel-records.json", path.basename(dump.dump)] });
      const source = path.join(meta, path.basename(dump.dump));
      if (!item.as) {
        await restoreDatabase(pg, domain.id, dump, source, (await readBackupRecords(meta)).databases);
        return { text: `${item.name} yedekteki hâline döndü`, notes: [], partial: false };
      }
      const { row } = await createDatabase(pg, { domainId: domain.id, engine: item.engine, dbName: item.as, dbUser: item.as, password: item.password });
      await loadDump(item.engine, source, item.as, row.db_user);
      return { text: `${item.name}, ${item.as} adıyla yeni bir veritabanına açıldı`, notes: item.password ? [] : ["Kullanıcının parolasını Veritabanları sayfasından yenileyin."], partial: false };
    }
    if (item.kind === "dns" && item.mode === "merge") {
      await openBackup(domain.domain_name, stored, work, { paths: [], meta: ["dns-records.json"] });
      const { fresh } = await compareDns(pg, domain.id, meta);
      for (const record of fresh) {
        await pg.query("INSERT INTO dns_records (domain_id, record_type, name, content, ttl, priority, weight, port, proxied, synced_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())", [domain.id, record.record_type, record.name, record.content, record.ttl, record.priority ?? null, record.weight ?? null, record.port ?? null, record.proxied]);
      }
      const applied = fresh.length ? await applyDomainLocalDns(pg, domain.id, domain.domain_name) : null;
      return { text: `${fresh.length} eksik DNS kaydı eklendi`, notes: applied && !applied.applied ? [`DNS sunucusuna uygulanamadı: ${applied.apply_error}`] : [], partial: Boolean(applied && !applied.applied) };
    }
    const parts: SettingsPart[] = item.kind === "dns" ? ["dns"] : item.parts;
    await openBackup(domain.domain_name, stored, work, { paths: [], meta: ["panel-records.json", "dns-records.json", "dkim.private", "nginx.conf", "certificates.pem"] });
    const result = await restoreSettings(pg, domain, meta, await readBackupRecords(meta), false, new Set(parts));
    if (result.failed.length && !result.restored.length) throw new BackupError(result.failed.map((part) => `${part.name}: ${part.error}`).join("; "), 500);
    return { text: result.restored.length ? `Geri yüklendi: ${result.restored.join(", ")}` : "Değiştirilecek bir şey yoktu", notes: [...result.notes, ...result.failed.map((part) => `${part.name}: ${part.error}`)], partial: result.failed.length > 0 };
  });
}

async function restoreFiles(domain: string, stored: StoredBackup, work: string, item: Extract<RestoreItem, { kind: "files" }>, stamp: string) {
  const index = await indexOf(domain, stored), diff = await compareFiles(domain, index, item);
  const chosen = [...diff.folders, ...diff.fresh, ...(item.conflict === "skip" ? [] : diff.changed)].map((entry) => entry.p).sort();
  if (!chosen.length) return { text: "Seçilen dosyalar zaten yedektekiyle aynı", notes: [], partial: false };
  const whole = item.paths.includes("");
  await openBackup(domain, stored, work, { paths: whole ? [...new Set(siteOnly([...index.values()]).map((entry) => entry.p.split("/")[0]))] : item.paths, meta: [] });
  const list = path.join(work, "secilen.list");
  await fs.writeFile(list, chosen.map((entry) => `${entry}\0`).join(""));
  const source = spawn("bsdtar", ["-cf", "-", "-n", "--null", "-C", path.join(work, domain), "-T", list], { stdio: ["ignore", "pipe", "pipe"] });
  const sink = spawn("sudo", rootArgs("site-files.py", "import", domain), { stdio: ["pipe", "pipe", "pipe"] });
  const done = (child: typeof source | typeof sink) =>
    new Promise<string>((resolve, reject) => {
      let out = "", err = "";
      if (child === sink) child.stdout!.setEncoding("utf8").on("data", (part: string) => (out += part));
      child.stderr!.setEncoding("utf8").on("data", (part: string) => (err = (err + part).slice(-4096)));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new BackupError(/^HATA: (.+)$/m.exec(err)?.[1] ?? (err.trim().split("\n").pop() || "Dosyalar yazılamadı."), 500))));
    });
  sink.stdin!.write(`${JSON.stringify({ dest: item.dest, conflict: item.conflict, stamp })}\n`);
  const [, answer] = await Promise.all([done(source), done(sink), pipeline(source.stdout!, sink.stdin!)]);
  const result = JSON.parse(answer) as { written: number; skipped: number; kept_old: number; renamed: number; kept_in: string | null; failed: string[] };
  return {
    text: `${result.written} dosya geri yüklendi${item.dest ? ` (${item.dest}/)` : ""}`,
    notes: [...(result.kept_in ? [`Değişen ${result.kept_old} dosyanın önceki hâli ${result.kept_in}/ klasöründe duruyor.`] : []), ...(result.renamed ? [`${result.renamed} dosya, bugünkünün yanına ".yedek-${stamp}" adıyla kondu.`] : []), ...result.failed.slice(0, 20).map((text) => `Yazılamadı: ${text}`)],
    partial: result.failed.length > 0,
  };
}

async function restoreMailbox(pg: Pool, domain: RestoreTarget, stored: StoredBackup, work: string, item: Extract<RestoreItem, { kind: "mailbox" }>, stamp: string) {
  assertValidLocalPart(item.local_part);
  const index = await indexOf(domain.domain_name, stored), box = maildirPath(domain.domain_name, item.local_part), notes: string[] = [];
  await openBackup(domain.domain_name, stored, work, { paths: [`mail/${item.local_part}`], meta: ["panel-records.json"] });
  const { rowCount } = await pg.query("SELECT 1 FROM mail_accounts WHERE domain_id = $1 AND local_part = $2", [domain.id, item.local_part]);
  if (!rowCount) {
    const account = (await readBackupRecords(path.join(work, "_studio-panel"))).mail_accounts.find((row) => row.local_part === item.local_part);
    if (!account) throw new BackupError("Hesap panelde ve yedek kayıtlarında yok; önce aynı adla hesap açın.", 409);
    await pg.query("INSERT INTO mail_accounts (domain_id, local_part, password_hash, quota_mb, enabled) VALUES ($1,$2,$3,$4,$5)", [domain.id, account.local_part, account.password_hash, account.quota_mb, account.enabled]);
    await writeDovecotUsers(pg, env.VHOSTS_ROOT);
    const reload = await applyMailReload();
    if (!reload.applied) throw new BackupError(`Posta servisi yenilenemedi: ${reload.error}`, 500);
    notes.push("Hesap yedekteki parolasıyla yeniden açıldı.");
  }
  const diff = await compareMailbox(domain.domain_name, index, item.local_part);
  const chosen = item.mode === "folder" ? diff.entries : diff.fresh, folderName = `.Yedek-${stamp.slice(0, 16)}`, made = new Set<string>();
  for (const entry of chosen) {
    const { folder } = messageKey(entry, item.local_part), file = path.basename(entry.p);
    const target = item.mode === "folder" ? (folder === "." ? folderName : folderName + folder) : folder;
    const dir = path.join(box, target);
    if (!made.has(target)) {
      for (const state of ["cur", "new", "tmp"]) await fs.mkdir(path.join(dir, state), { recursive: true, mode: 0o700 });
      if (target !== ".") await fs.writeFile(path.join(dir, "maildirfolder"), "", { flag: "a", mode: 0o600 });
      made.add(target);
    }
    // tmp'de yazılır, cur'a taşınır: Dovecot yarım ileti görmez.
    const temporary = path.join(dir, "tmp", file.split(":")[0]);
    const source = path.join(work, domain.domain_name, entry.p);
    await fs.copyFile(source, temporary);
    const { mtime } = await fs.stat(source);
    await fs.utimes(temporary, mtime, mtime);
    await fs.rename(temporary, path.join(dir, "cur", file.includes(":2,") ? file : `${file}:2,`));
  }
  if (made.size) await subscribe(box, [...made].filter((folder) => folder !== ".").map((folder) => folder.slice(1).split(".")));
  return { text: `${item.local_part}@${domain.domain_name}: ${chosen.length} ileti eklendi${item.mode === "folder" && chosen.length ? ` (${folderName.slice(1)} klasörü)` : ""}`, notes, partial: false };
}

/** Yeni klasör posta programlarında görünsün. Dosya Dovecot'un sürüm 2 biçimindeyse ayraç sekmedir. */
async function subscribe(box: string, folders: string[][]): Promise<void> {
  const file = path.join(box, "subscriptions"), text = await fs.readFile(file, "utf8").catch(() => "V\t2\n\n"), modern = text.startsWith("V\t2");
  const have = new Set(text.split("\n")), lines = folders.map((parts) => parts.join(modern ? "\t" : ".")).filter((line) => !have.has(line));
  if (lines.length) await fs.writeFile(file, `${text.replace(/\n?$/, "\n")}${lines.join("\n")}\n`, { mode: 0o600 });
}

export const siteExists = (domain: string): boolean => fsSync.existsSync(domainRootPath(domain));
