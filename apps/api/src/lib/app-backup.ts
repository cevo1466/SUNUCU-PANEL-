import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { z } from "zod";
import { runtimeFor } from "./app-move.js";
import { appFields, type AppRow, open, readEnv, readEnvEncrypted, repoField, seal, startRelease } from "./apps.js";
import { AppsAgentError, appsModuleEnabled } from "./apps-agent.js";
import { type FinishedBackup, listRecorded, recordBackup } from "./backup-runs.js";
import { BackupError, MANIFEST_VERSION, type BackupManifest } from "./backup-snapshot.js";
import { APP_SCOPE, BACKUP_ROOT, extractArchive, freeBytes, localTarget, removeTree } from "./backup-storage.js";
import { type AgentTarget, callTargetAgent, downloadFromTargetAgent, uploadToTargetAgent } from "./servers.js";
import { storeApp } from "./store.js";

/**
 * Uygulamanın yedeği: ayarları, gizli değişkenleri ve kalıcı verisi. Kaynak kod
 * GitHub'da, hazır imaj deposunda durur; ikisi de arşive girmez.
 */
const execFileAsync = promisify(execFile);
const STATE_FILE = "_studio-panel/app.json";
const DATA_FILE = "_studio-panel/app-data.tar.gz";
type Db = Pick<Pool, "query">;

const { name, root_dir, build_command, start_command, compose_service, port, health_path, data_path, memory_mb, cpus } = appFields.shape;
export const appBackupStateSchema = z.object({
  name, root_dir, build_command, start_command, compose_service, port, health_path, data_path, memory_mb, cpus,
  repo: z.union([z.literal(""), repoField]),
  branch: z.string().max(200),
  commit: z.string().regex(/^[a-f0-9]{40}$/).nullable().optional().default(null),
  store_id: z.string().max(40).nullable(),
  domain: z.string().max(255).nullable(),
  /** Yeni sunucunun anahtarı farklıdır; arşivde çözülmüş durur, yazılırken yeniden şifrelenir. */
  env: z.record(z.string().max(128), z.string().max(32_768)),
  token: z.string().max(500).nullable(),
  auto_deploy: z.boolean(),
  /** Uzak sunucuda çalışıyorduysa o sunucunun kısa adı. */
  server: z.string().max(40).nullable().optional().default(null),
  /** Müşterinin uygulamasıysa hesabının e-postası; boşsa yöneticinindir. */
  owner: z.string().max(255).nullable().optional().default(null),
  data: z
    .object({
      id: z.string().regex(/^\d{1,15}$/),
      image: z.string().max(300),
      version: z.string().max(80),
      data_path: z.string().max(255),
      size_bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      db_password: z.string().max(64).optional(),
    })
    .nullable(),
});
const stateSchema = appBackupStateSchema;
type AppState = z.infer<typeof stateSchema>;

/** Verisi olan uygulama kopyalama süresince durur, sonra kendiliğinden açılır. */
export function createAppBackup(pg: Pool, appName: string): Promise<FinishedBackup> {
  return recordBackup(pg, APP_SCOPE + appName, "app", () => snapshot(pg, appName));
}

async function snapshot(pg: Pool, appName: string): Promise<FinishedBackup> {
  const { rows } = await pg.query<AppRow & { domain: string | null; server: string | null; owner: string | null }>(
    `SELECT a.*, d.domain_name AS domain, s.slug AS server, (SELECT email FROM users WHERE id = a.user_id) AS owner FROM apps a
       LEFT JOIN domains d ON d.id = a.domain_id LEFT JOIN managed_servers s ON s.id = a.server_id WHERE a.name = $1`,
    [appName],
  );
  const app = rows[0];
  if (!app) throw new BackupError("Uygulama bulunamadı.", 404);
  if (app.move_pending) throw new BackupError("Uygulama başka çalışma ortamına taşınıyor. Bitince yeniden deneyin.", 409);
  if (!app.server_id && !appsModuleEnabled()) throw new BackupError("Uygulamalar modülü kapalı.", 409);
  await fs.mkdir(path.join(BACKUP_ROOT, ".staging"), { recursive: true, mode: 0o750 });
  const stage = await fs.mkdtemp(path.join(BACKUP_ROOT, ".staging", "app-"));
  try {
    await fs.mkdir(path.join(stage, "_studio-panel"));
    let data: AppState["data"] = null;
    const live = (await callTargetAgent<Array<{ name: string; active?: number | null; has_volumes?: boolean }>>(pg, app.agent_target, "GET", "/apps")).find((item) => item.name === appName);
    // Yayındaki uygulamayı servis tanımıyorsa verisi alınamaz; verisiz yedek "tamam" sayılmaz.
    if (!live && (await pg.query("SELECT 1 FROM app_releases WHERE app_id = $1 AND status = 'live' LIMIT 1", [app.id])).rowCount) {
      throw new BackupError("Uygulama servisi bu uygulamayı tanımıyor; verisi yedeklenemedi.", 409);
    }
    if (live && (app.data_path || live.has_volumes)) {
      data = await callTargetAgent<NonNullable<AppState["data"]>>(pg, app.agent_target, "POST", `/apps/${appName}/backups?temporary=1`, undefined, 1_800_000);
      const copy = `/apps/${appName}/backups/${data.id}`;
      try {
        const free = freeBytes();
        if (free !== null && free < data.size_bytes * 2.2) throw new BackupError("Sunucuda bu yedek için yeterli boş alan yok.", 507);
        await downloadFromTargetAgent(pg, app.agent_target, `${copy}/data`, path.join(stage, DATA_FILE));
      } finally {
        await callTargetAgent(pg, app.agent_target, "DELETE", copy).catch(() => undefined);
      }
    }
    const activeRelease = live?.active
      ? (
          await pg.query<{ commit_sha: string | null; env_encrypted: string | null }>(
            "SELECT commit_sha, env_encrypted FROM app_releases WHERE id = $1 AND app_id = $2",
            [live.active, app.id],
          )
        ).rows[0]
      : (
          await pg.query<{ commit_sha: string | null; env_encrypted: string | null }>(
            "SELECT commit_sha, env_encrypted FROM app_releases WHERE app_id = $1 AND status = 'live' ORDER BY id DESC LIMIT 1",
            [app.id],
          )
        ).rows[0];
    const state: AppState = stateSchema.parse({
      ...app,
      cpus: Number(app.cpus),
      commit: app.store_id ? null : (activeRelease?.commit_sha ?? null),
      env: activeRelease?.env_encrypted ? readEnvEncrypted(activeRelease.env_encrypted) : readEnv(app),
      token: app.token_encrypted && open(app.token_encrypted),
      auto_deploy: Boolean(app.webhook_encrypted),
      data,
    });
    const content = JSON.stringify(state);
    await fs.writeFile(path.join(stage, STATE_FILE), content, { mode: 0o600 });
    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      kind: "app",
      domain_name: APP_SCOPE + appName,
      created_at: new Date().toISOString(),
      parts: [
        {
          path: STATE_FILE,
          bytes: Buffer.byteLength(content),
          sha256: crypto.createHash("sha256").update(content).digest("hex"),
          note: data ? "Ayarlar ve veri" : "Yalnız ayarlar",
        },
        ...(data ? [{ path: DATA_FILE, bytes: data.size_bytes, sha256: data.sha256, note: "Kalıcı veri" }] : []),
      ],
      file_count: 0,
      databases: [],
      produced_by: "studio-panel/app-backup",
      warnings: [],
      complete: true,
    };
    await fs.writeFile(path.join(stage, "_studio-panel", "manifest.json"), JSON.stringify(manifest, null, 2));
    const archive = path.join(stage, "archive.tar.gz.tmp");
    // Veri zaten sıkıştırılmıştır; ikinci kez uğraşılmaz.
    await execFileAsync("bsdtar", ["--options", "gzip:compression-level=1", "-czf", archive, "-C", stage, "_studio-panel"]);
    await fs.chmod(archive, 0o600);
    return { stored: await localTarget.put(APP_SCOPE + appName, archive, manifest), manifest };
  } finally {
    await removeTree(stage);
  }
}

/** Açılmış arşivi okur; verisinin de açılabildiğini denetler. */
export async function readAppState(extracted: string): Promise<AppState> {
  const parsed = stateSchema.safeParse(JSON.parse(await fs.readFile(path.join(extracted, STATE_FILE), "utf8")));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BackupError(`Uygulama yedeği okunamadı (${issue.path.join(".")}: ${issue.message}).`, 422);
  }
  if (parsed.data.data) {
    await execFileAsync("sh", ["-c", 'bsdtar -tf "$1" >/dev/null', "sh", path.join(extracted, DATA_FILE)]).catch(() => {
      throw new BackupError("Yedekteki uygulama verisi açılamadı.", 422);
    });
  }
  return parsed.data;
}

/** Paneldeki uygulamalar ve son yedekleri. */
export async function listAppBackups(pg: Pool) {
  const { rows } = await pg.query<{ id: number; name: string; data_path: string | null; agent_target: AgentTarget }>(
    "SELECT id, name, data_path, agent_target FROM apps ORDER BY name",
  );
  // Compose projesinin veri alanları depodaki dosyada yazar; yalnız uygulama servisi bilir.
  const running = (
    await Promise.all(
      [...new Set(rows.map((app) => app.agent_target))].map((target) =>
        callTargetAgent<Array<{ name: string; has_volumes?: boolean }>>(pg, target, "GET", "/apps", undefined, 10_000).catch(() => []),
      ),
    )
  ).flat();
  return Promise.all(
    rows.map(async (app) => ({
      id: app.id,
      name: app.name,
      has_data: app.data_path !== null || running.some((item) => item.name === app.name && item.has_volumes),
      latest: (await listRecorded(pg, APP_SCOPE + app.name))[0] ?? null,
    })),
  );
}

/** Tek uygulamanın tam yedekleri (adı, boyutu, tarihi). İçerik yalnız yöneticiye iner. */
export async function appArchives(pg: Db, app: { name: string }) {
  return (await listRecorded(pg, APP_SCOPE + app.name)).map(({ name, size_bytes, created_at }) => ({ name, size_bytes, created_at }));
}

/** Yedeği duran ama panelde olmayan uygulamalar. */
export async function recoverableApps(pg: Db) {
  const { rows } = await pg.query<{ name: string }>("SELECT name FROM apps");
  const known = new Set(rows.map((row) => APP_SCOPE + row.name));
  const scopes = (await fs.readdir(BACKUP_ROOT).catch(() => [] as string[])).filter((item) => item.startsWith(APP_SCOPE) && !known.has(item));
  const found = await Promise.all(
    scopes.sort().map(async (scope) => ({ name: scope.slice(APP_SCOPE.length), backups: await listRecorded(pg, scope).catch(() => []) })),
  );
  return found.filter((app) => app.backups.length > 0);
}

/** Panelde olmayan uygulamayı yedeğinden yeniden kurar ve yayınlamayı başlatır. */
export async function recoverApp(pg: Pool, appName: string, archiveName: string): Promise<{ id: number; release_id: number | null; notes: string[] }> {
  const stored = await localTarget.resolve(APP_SCOPE + appName, archiveName);
  if (!stored) throw new BackupError("Yedek bulunamadı.", 404);
  if ((await pg.query("SELECT 1 FROM apps WHERE name = $1", [appName])).rowCount) {
    throw new BackupError("Bu uygulama panelde zaten kayıtlı.", 409);
  }
  const free = freeBytes();
  if (free !== null && free < stored.sizeBytes * 1.2) throw new BackupError("Sunucuda bu yedeği açmak için yeterli boş alan yok.", 507);
  await fs.mkdir(path.join(BACKUP_ROOT, ".restore"), { recursive: true, mode: 0o750 });
  const work = await fs.mkdtemp(path.join(BACKUP_ROOT, ".restore", "app-"));
  try {
    await extractArchive(stored.absolutePath, work).catch(() => {
      throw new BackupError("Uygulama yedeği açılamadı.", 422);
    });
    const state = await readAppState(work);
    if (state.name !== appName) throw new BackupError("Yedek başka bir uygulamaya ait.", 422);
    // Kendi sunucusu duruyorsa orada, yoksa bu sunucuda açılır.
    const server = state.server
      ? ((await pg.query<{ id: number; name: string }>("SELECT id, name FROM managed_servers WHERE slug = $1 AND enabled", [state.server])).rows[0] ?? null)
      : null;
    if (!server && !appsModuleEnabled()) {
      throw new BackupError(state.server ? `"${state.server}" sunucusu panelde kayıtlı değil. Önce onu ekleyin ya da Uygulamalar modülünü açın.` : "Önce Uygulamalar modülünü açın.", 409);
    }
    if (state.store_id && !storeApp(state.store_id)) throw new BackupError("Bu uygulama artık mağazada yok.", 409);
    // Hesap artık yoksa uygulama yöneticide açılır; başka hesaba verilmez.
    const owner = state.owner
      ? ((await pg.query<{ id: number }>("SELECT id FROM users WHERE email = $1 AND role IN ('customer', 'reseller')", [state.owner])).rows[0]?.id ?? null)
      : null;
    const runtime = runtimeFor(owner, server?.id);
    const domainId = state.domain && (await freeDomain(pg, state.domain, state.store_id !== null));
    if (state.data) {
      const { id, ...meta } = state.data;
      const query = new URLSearchParams(Object.entries(meta).map(([key, value]) => [key, String(value)]));
      await uploadToTargetAgent(pg, server?.id ?? (runtime && -runtime), `/apps/${appName}/backups/${id}/data?${query}`, path.join(work, DATA_FILE));
    }
    const { rows } = await pg.query<AppRow>(
      `INSERT INTO apps (name, repo, branch, root_dir, build_command, start_command, port, health_path, data_path, memory_mb, cpus,
                         env_encrypted, token_encrypted, store_id, domain_id, restore_backup, compose_service, server_id, user_id, runtime)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
               (SELECT id FROM users WHERE id = $19 AND ($15::int IS NULL OR EXISTS (SELECT 1 FROM domains WHERE id = $15 AND user_id = $19))), $20) RETURNING *`,
      [
        state.name, state.repo, state.branch, state.root_dir, state.build_command, state.start_command, state.port, state.health_path,
        state.data_path, state.memory_mb, state.cpus, seal(JSON.stringify(state.env)), state.token && seal(state.token), state.store_id,
        domainId, state.data?.id ?? null, state.compose_service, server?.id ?? null, owner, runtime,
      ],
    );
    const notes = state.auto_deploy ? ["Otomatik yayınlama açıktı. Bildirim adresi değişti; uygulamanın ayarlarından yeniden açıp GitHub'a ekleyin."] : [];
    if (state.owner && rows[0].user_id === null) notes.push(`Uygulama ${state.owner} hesabınındı; hesap ya da alan adı eşleşmediği için yöneticide açıldı.`);
    if (state.server && !server) notes.push(`"${state.server}" sunucusu panelde yok; uygulama bu sunucuda açıldı.`);
    // Kayıt kalır: yayınlama başlamasa da veri korunur ve yeniden denenebilir.
    const release = await startRelease(pg, rows[0], "manual", { commit: state.commit ?? undefined }).catch((err: Error) => {
      notes.push(`Yayınlama başlamadı: ${err.message}`);
      return null;
    });
    return { id: rows[0].id, release_id: release, notes };
  } catch (err) {
    if (err instanceof AppsAgentError) throw new BackupError(err.message, err.status);
    throw err;
  } finally {
    await removeTree(work);
  }
}

async function freeDomain(pg: Db, domain: string, secure: boolean): Promise<number> {
  const { rows } = await pg.query<{ id: number; ssl_status: boolean; used_by: string | null }>(
    "SELECT d.id, d.ssl_status, a.name AS used_by FROM domains d LEFT JOIN apps a ON a.domain_id = d.id WHERE d.domain_name = $1",
    [domain],
  );
  const found = rows[0];
  if (!found) throw new BackupError(`Uygulama ${domain} adresinde çalışıyordu. Önce bu alan adını ekleyin veya yedeğinden açın.`, 409);
  if (found.used_by) throw new BackupError(`${domain} şu anda ${found.used_by} uygulamasına bağlı.`, 409);
  if (secure && !found.ssl_status) throw new BackupError(`${domain} için SSL sertifikası yok. Önce SSL sekmesinden sertifika alın.`, 409);
  return found.id;
}
