import type { Pool } from "pg";
import { findBackup, previewItems, PART_LABELS, replacesData, restoreItem, siteExists, type RestoreItem, type RestoreTarget } from "./backup-items.js";
import { takeBackup } from "./backup-policy.js";
import { recoverDomain, restoreBackup } from "./backup-restore.js";
import { BackupError } from "./backup-snapshot.js";
import { localTarget } from "./backup-storage.js";

/** Uzun süren geri yükleme ve tam hesap işleri: adım adım ilerler, adımlar arasında durdurulabilir, sonucu kayıtta kalır. */
export interface JobStep {
  label: string;
  state: "waiting" | "running" | "ok" | "partial" | "failed" | "skipped";
  text?: string;
  notes?: string[];
}
interface Work {
  label: string;
  /** `partial`: iş oldu ama eksik kaldı. */
  run: () => Promise<{ text: string; notes?: string[]; partial?: boolean; safety?: string }>;
  /** Bu adım olmazsa sonrakiler çalıştırılmaz (güvenlik yedeği). */
  required?: boolean;
}
export const JOB_COLUMNS = "id::int, scope, domain_id, kind, archive_name, status, cancel, steps, safety_archive, error, actor, created_at, finished_at";

/** Panel yeniden başladıysa yarım iş çalışıyor görünmesin; adımların durumu olduğu gibi kalır. */
export const closeStaleJobs = (pg: Pool) => pg.query("UPDATE backup_jobs SET status = 'failed', error = 'Panel yeniden başladı; iş yarıda kaldı. Tamamlanan adımlar geçerlidir, kalanını yeniden başlatın.', finished_at = NOW() WHERE status = 'running'");

async function start(pg: Pool, job: { scope: string; domainId: number | null; kind: string; archive: string | null; actor: string }, works: Work[]): Promise<number> {
  const steps: JobStep[] = works.map(({ label }) => ({ label, state: "waiting" }));
  const { rows } = await pg
    .query<{ id: string }>("INSERT INTO backup_jobs (scope, domain_id, kind, archive_name, steps, actor) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [job.scope, job.domainId, job.kind, job.archive, JSON.stringify(steps), job.actor])
    .catch((err: { code?: string }) => {
      if (err.code === "23505") throw new BackupError("Bu hedef için başka bir geri yükleme sürüyor; bitmesini bekleyin.", 409);
      throw err;
    });
  const id = Number(rows[0].id);
  void run(pg, id, works, steps).catch((err: Error) => pg.query("UPDATE backup_jobs SET status = 'failed', error = $2, finished_at = NOW() WHERE id = $1", [id, err.message]).catch(() => {}));
  return id;
}

async function run(pg: Pool, id: number, works: Work[], steps: JobStep[]): Promise<void> {
  const save = async () => (await pg.query<{ cancel: boolean }>("UPDATE backup_jobs SET steps = $2 WHERE id = $1 RETURNING cancel", [id, JSON.stringify(steps)])).rows[0]?.cancel ?? true;
  let stop = false, cancelled = false;
  for (const [index, work] of works.entries()) {
    const step = steps[index];
    if (stop) {
      step.state = "skipped";
      continue;
    }
    step.state = "running";
    if (await save()) {
      cancelled = stop = true;
      step.state = "skipped";
      continue;
    }
    try {
      const done = await work.run();
      Object.assign(step, { state: done.partial ? "partial" : "ok", text: done.text, notes: done.notes ?? [] });
      if (done.safety) await pg.query("UPDATE backup_jobs SET safety_archive = $2 WHERE id = $1", [id, done.safety]);
    } catch (err) {
      Object.assign(step, { state: "failed", text: (err as Error).message });
      if (work.required) stop = true;
    }
  }
  const good = steps.filter((step) => step.state === "ok").length, any = steps.some((step) => step.state === "ok" || step.state === "partial");
  const status = cancelled ? "cancelled" : good === steps.length ? "ok" : any && !stop ? "partial" : "failed";
  await pg.query("UPDATE backup_jobs SET steps = $2, status = $3, finished_at = NOW() WHERE id = $1", [id, JSON.stringify(steps), status]);
}

const label = (item: RestoreItem): string =>
  item.kind === "files" ? `Dosyalar: ${item.paths.map((folder) => folder || "bütün site").join(", ").slice(0, 150)}`
  : item.kind === "database" ? `Veritabanı: ${item.name}${item.as ? ` → ${item.as}` : ""}`
  : item.kind === "mailbox" ? `Posta kutusu: ${item.local_part}`
  : item.kind === "dns" ? "DNS bölgesi"
  : item.parts.map((part) => PART_LABELS[part]).join(", ");

/** Seçilen parçaları geri yükler. Yerinde değişecek veri varsa önce güvenlik yedeği alınır. */
export async function startRestore(pg: Pool, domain: RestoreTarget, archive: string, items: RestoreItem[], options: { safety: boolean; actor: string }): Promise<number> {
  const preview = await previewItems(pg, domain, archive, items);
  const blocked = preview.items.find((item) => item.blocked);
  if (blocked) throw new BackupError(`${blocked.label}: ${blocked.blocked}`, 409);
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  const works: Work[] = [];
  if (options.safety && items.some(replacesData) && siteExists(domain.domain_name)) {
    works.push({
      label: "Güvenlik yedeği", required: true,
      run: async () => {
        const { stored } = await takeBackup(pg, domain.domain_name, "incremental");
        // Yeni yedek alınırken eski sürüm silinmiş olabilir; geri yüklenecek yedek hâlâ yerinde mi?
        await findBackup(domain.domain_name, archive);
        return { text: `Bugünkü hâl ${stored.name} adıyla saklandı`, safety: stored.name };
      },
    });
  }
  works.push(...items.map((item) => ({ label: label(item), run: () => restoreItem(pg, domain, archive, item, stamp) })));
  return start(pg, { scope: domain.domain_name, domainId: domain.id, kind: "restore", archive, actor: options.actor }, works);
}

export interface Account {
  id: number;
  email: string;
}
const accountScope = (account: Account) => `hesap:${account.email}`.slice(0, 255);
const domainsOf = async (pg: Pool, account: Account) =>
  (await pg.query<{ id: number; domain_name: string }>("SELECT id, domain_name FROM domains WHERE user_id = $1 ORDER BY parent_id NULLS FIRST, domain_name", [account.id])).rows;

export async function startAccountBackup(pg: Pool, account: Account, actor: string): Promise<number> {
  const domains = await domainsOf(pg, account);
  if (!domains.length) throw new BackupError("Bu hesabın alan adı yok.", 409);
  return start(pg, { scope: accountScope(account), domainId: null, kind: "account-backup", archive: null, actor },
    domains.map(({ domain_name: name }) => ({
      label: name,
      run: async () => {
        const { stored, manifest } = await takeBackup(pg, name);
        return { text: `${stored.name} · ${(stored.sizeBytes / 1024 / 1024).toFixed(1)} MB`, notes: manifest.warnings, partial: !manifest.complete };
      },
    })));
}

/** Hesabın her sitesi için, verilen ana kadarki en yeni yedek. Silinmiş siteler de yedekteki sahibinden bulunur. */
export async function accountPlan(pg: Pool, account: Account, before: Date | null, recoverable: string[]) {
  const live = await domainsOf(pg, account);
  const plan: Array<{ domain_name: string; domain_id: number | null; archive: string | null; created_at: string | null }> = [];
  const newest = async (name: string) => (await localTarget.list(name)).find((backup) => before === null || nameDate(backup.name) <= before);
  for (const { id, domain_name } of live) {
    const backup = await newest(domain_name);
    plan.push({ domain_name, domain_id: id, archive: backup?.name ?? null, created_at: backup ? nameDate(backup.name).toISOString() : null });
  }
  for (const name of recoverable) {
    const backup = await newest(name);
    if (!backup) continue;
    const { manifest } = await findBackup(name, backup.name).catch(() => ({ manifest: null }));
    if (manifest?.owner?.toLowerCase() === account.email.toLowerCase()) plan.push({ domain_name: name, domain_id: null, archive: backup.name, created_at: nameDate(backup.name).toISOString() });
  }
  return plan;
}
const nameDate = (name: string) => new Date(name.replace(/^(.{10})T(\d{2})-(\d{2})-(\d{2})Z.*$/, "$1T$2:$3:$4Z"));

export async function startAccountRestore(pg: Pool, account: Account, plan: Awaited<ReturnType<typeof accountPlan>>, actor: string, adminId: number): Promise<number> {
  const works: Work[] = [];
  for (const site of plan) {
    if (!site.archive) continue;
    const archive = site.archive;
    works.push({
      label: site.domain_name,
      run: async () => {
        // Yaşayan sitenin bugünkü hâli önce saklanır; saklanamazsa o siteye dokunulmaz.
        const safety = site.domain_id === null ? null : (await takeBackup(pg, site.domain_name, "incremental")).stored.name;
        const result = site.domain_id === null ? await recoverDomain(pg, adminId, site.domain_name, archive) : await restoreBackup(pg, site.domain_name, archive, { restoreDatabases: true, restoreSettings: true });
        const failed = [...result.databases_failed, ...(result.settings?.failed ?? [])];
        return { text: `${archive} geri yüklendi${safety ? `; önceki hâl ${safety}` : ""}`, notes: [...(result.settings?.notes ?? []), ...failed.map((item) => `${item.name}: ${item.error}`)], partial: failed.length > 0 };
      },
    });
  }
  if (!works.length) throw new BackupError("Bu hesabın sitelerine ait, seçilen tarihe uygun yedek yok.", 404);
  return start(pg, { scope: accountScope(account), domainId: null, kind: "account-restore", archive: null, actor }, works);
}
