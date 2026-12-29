import crypto from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { type AgentPolicy, AppPolicyError, authorizeRelease, releaseLimits, requireDiskRoom } from "./app-access.js";
import { cancelMove, finishMove, isMoving } from "./app-move.js";
import { AppsAgentError, appsModuleEnabled } from "./apps-agent.js";
import { GitHubAppError, mintTokenForGitHubAppId } from "./github-app.js";
import { publishDomain } from "./publishing.js";
import { readRuntime } from "./runtime.js";
import { secretBox } from "./secret-box.js";
import { type AgentTarget, callTargetAgent } from "./servers.js";
import { storeApp } from "./store.js";
import { formatAlertCard, sendTelegramMessage } from "./telegram.js";

const box = secretBox("panel-secret.key");

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const optionalText = (max: number) =>
  z.string().trim().max(max).nullish().transform((value) => value || null);

/** Tam adres de yazılabilir: https://github.com/sahip/depo.git */
export const repoField = z
  .string()
  .trim()
  .transform((value) => value.replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/(\.git)?\/?$/, ""))
  .pipe(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/, "GitHub deposunu sahip/depo biçiminde yazın."));

export const sourceTypeField = z.enum(["git", "zip", "publish"]).default("git");

export const projectPathField = optionalText(260).pipe(
  z
    .string()
    .regex(/^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._/ -]+\.csproj$/, "Proje yolu geçerli bir .csproj dosyası olmalı.")
    .nullable(),
);

export const archiveIdField = optionalText(64).pipe(
  z
    .string()
    .regex(/^[a-f0-9]{24,64}$/, "Geçersiz arşiv kimliği.")
    .nullable(),
);

export const sourceFields = z.object({
  repo: repoField,
  branch: z.string().trim().min(1, "Dal seçin.").max(200),
  root_dir: z.string().trim().max(200).default("").transform((value) => value.replace(/^\/+|\/+$/g, "")),
  token: optionalText(500),
  project_path: projectPathField.optional().default(null),
});

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, "Ortam değişkeni adı harf, rakam ve _ içerebilir.");

export const appFieldsBase = z.object({
  source_type: sourceTypeField,
  repo: z.string().trim().default("").transform((value) =>
    value ? value.replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/(\.git)?\/?$/, "") : "",
  ),
  branch: z.string().trim().max(200).default(""),
  root_dir: z.string().trim().max(200).default("").transform((value) => value.replace(/^\/+|\/+$/g, "")),
  token: optionalText(500),
  source_archive_id: archiveIdField.optional().default(null),
  project_path: projectPathField.optional().default(null),
  run_tests: z.boolean().default(false),
  nuget_config: optionalText(65_536),
  name: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,30}$/, "Uygulama adı küçük harf, rakam ve - içerebilir (2-31 karakter)."),
  build_command: optionalText(500),
  start_command: optionalText(500),
  compose_service: optionalText(31).pipe(z.string().regex(/^[a-z][a-z0-9_-]*$/, "Compose servisini dosyadaki adıyla yazın.").nullable()),
  port: z.number().int().min(1).max(65_535).nullable().default(null),
  health_path: z.string().trim().max(200).regex(/^\/\S*$/, "Kontrol adresi / ile başlamalı.").default("/"),
  data_path: optionalText(255).pipe(
    z
      .string()
      .regex(/^\/[A-Za-z0-9._/-]+$/, "Kalıcı klasör / ile başlayan tam yol olmalı.")
      .refine((path) => !/(^|\/)\.\.?(\/|$)/.test(path) && !/^\/(proc|sys|dev)(\/|$)/.test(path), "Bu klasör kalıcı yapılamaz.")
      .nullable(),
  ),
  memory_mb: z.number().int().min(64, "Bellek en az 64 MB olmalı.").max(65_536).default(512),
  cpus: z.number().min(0.1, "İşlemci sınırı en az 0,1 olmalı.").max(64).default(1),
  /** null: kayıtlı değer korunur (değerler tarayıcıya geri gönderilmez). */
  env: z
    .record(envName, z.string().max(32_768).nullable())
    .refine((env) => Object.keys(env).length <= 200, "En çok 200 ortam değişkeni eklenebilir.")
    .default({}),
});

export function refineAppSource(
  value: { source_type: "git" | "zip" | "publish"; repo: string; branch: string; source_archive_id: string | null },
  ctx: z.RefinementCtx,
): void {
  if (value.source_type === "git") {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(value.repo)) {
      ctx.addIssue({ code: "custom", path: ["repo"], message: "GitHub deposunu sahip/depo biçiminde yazın." });
    }
    if (!value.branch) {
      ctx.addIssue({ code: "custom", path: ["branch"], message: "Dal seçin." });
    }
  } else if (!value.source_archive_id) {
    ctx.addIssue({ code: "custom", path: ["source_archive_id"], message: "Önce bir ZIP veya hazır yayın paketi yükleyin." });
  }
}

export const appFields = appFieldsBase.superRefine(refineAppSource);

export function validateAppSource(fields: Pick<AppFields, "source_type" | "repo" | "branch" | "source_archive_id">): void {
  if (fields.source_type === "git") {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(fields.repo)) {
      throw new AppError(400, "GitHub deposunu sahip/depo biçiminde yazın.");
    }
    if (!fields.branch) throw new AppError(400, "Dal seçin.");
  } else if (!fields.source_archive_id) {
    throw new AppError(400, "Önce bir ZIP veya hazır yayın paketi yükleyin.");
  }
}
export type AppFields = z.infer<typeof appFields>;

export interface AppRow {
  id: number;
  name: string;
  /** Uygulamanın sahibi. NULL = yönetici; alan adı kime ait olursa olsun müşteri göremez. */
  user_id: number | null;
  repo: string;
  branch: string;
  root_dir: string;
  domain_id: number | null;
  build_command: string | null;
  start_command: string | null;
  compose_service: string | null;
  port: number | null;
  health_path: string;
  data_path: string | null;
  memory_mb: number;
  cpus: string;
  env_encrypted: string;
  token_encrypted: string | null;
  webhook_encrypted: string | null;
  redeploy: boolean;
  store_id: string | null;
  /** NULL = yerel sunucu; doluysa uzak managed_servers.id. */
  server_id?: number | null;
  /** Bu sunucuda uygulamanın çalıştığı hesap ortamı; NULL = ortak ortam. */
  runtime: number | null;
  /** Kapalı bekleyen eski kopyanın yeri (bkz. lib/app-move.ts). */
  moved_from: number | null;
  move_pending: boolean;
  /** Veritabanının server_id ve runtime'dan ürettiği yer (lib/servers.ts AgentTarget). */
  agent_target: AgentTarget;
  /** Doluysa kısa ömürlü GitHub App kurulum belirteci kullanılır. */
  github_app_id?: number | null;
  /** Yedekten açılan uygulamanın henüz yüklenmemiş verisi. */
  restore_backup: string | null;
  /** Kaynak türü: git deposu, ZIP kaynak arşivi veya hazır yayın paketi. */
  source_type?: "git" | "zip" | "publish";
  /** Çok projeli .NET çözümünde seçilen .csproj dosyası. */
  project_path?: string | null;
  /** Derleme sırasında `dotnet test` çalıştırılsın mı? */
  run_tests?: boolean;
  /** Yalnız derleme anında BuildKit sırrı olarak kullanılan özel NuGet yapılandırması. */
  nuget_config_encrypted?: string | null;
  /** ZIP / hazır yayın paketi yüklemelerinde agent arşiv kimliği. */
  source_archive_id?: string | null;
}

export const seal = (value: string): string => box.encrypt(value);
export const open = (value: string): string => box.decrypt(value);
export const readEnvEncrypted = (encrypted: string): Record<string, string> =>
  JSON.parse(open(encrypted)) as Record<string, string>;
export const readEnv = (app: Pick<AppRow, "env_encrypted">): Record<string, string> =>
  readEnvEncrypted(app.env_encrypted);
/** _SP_* dahili panel anahtarları (örn. Nginx basic auth hash'i) konteynere verilmez. */
export const containerEnv = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("_SP_")));

/** Formdan gelen değişkenleri kayıtlı değerlerle birleştirir. */
export function mergeEnv(input: Record<string, string | null>, saved: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(input)) {
    if (value !== null) result[name] = value;
    else if (Object.hasOwn(saved, name)) result[name] = saved[name];
    else throw new AppError(400, `${name} için değer yazın.`);
  }
  return result;
}

export async function getApp(pg: Pool, id: number): Promise<AppRow> {
  const { rows } = await pg.query<AppRow>("SELECT * FROM apps WHERE id = $1", [id]);
  if (!rows[0]) throw new AppError(404, "Uygulama bulunamadı.");
  return rows[0];
}

export const UNFINISHED = "status NOT IN ('live', 'failed')";

/** Yayınlama kaydını açar ve agent'a verir. Bir uygulamanın aynı anda tek yayını olur. */
export async function startRelease(
  pg: Pool,
  app: AppRow,
  trigger: "manual" | "webhook" | "rollback",
  { target, commit, backup }: { target?: number; commit?: string; backup?: string } = {},
): Promise<number> {
  if (!app.server_id && !appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
  if (!target) await requireDiskRoom(pg, app.user_id);
  // Satır kilidi: iki istek aynı anda gelirse ikincisi ilk kaydı görür.
  const client = await pg.connect();
  let id: number;
  let policy: AgentPolicy | null;
  try {
    await client.query("BEGIN");
    const { rows: current } = await client.query<{ move_pending: boolean }>("SELECT move_pending FROM apps WHERE id = $1 FOR UPDATE", [app.id]);
    if (current[0]?.move_pending && !isMoving(app.id)) throw new AppPolicyError(409, "Uygulama başka çalışma ortamına taşınıyor. Bitince yeniden deneyin.", true);
    const { rows: busy } = await client.query(`SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED}`, [app.id]);
    if (busy.length) throw new AppError(409, "Bu uygulamanın süren bir yayınlaması var. Bitince yeniden deneyin.");
    let limits = releaseLimits(app);
    let releaseEnv: string | null = app.env_encrypted;
    let releaseCommit: string | null = commit ?? null;
    if (target) {
      const { rows: prev } = await client.query<{ env_encrypted: string | null; commit_sha: string | null; memory_mb: number | null; cpus: string | null }>(
        "SELECT env_encrypted, commit_sha, memory_mb, cpus FROM app_releases WHERE id = $1 AND app_id = $2",
        [target, app.id],
      );
      releaseEnv = prev[0]?.env_encrypted ?? null;
      releaseCommit = releaseCommit ?? prev[0]?.commit_sha ?? null;
      // Konteyner kurulduğu günkü sınırla geri açılır.
      limits = { memory_mb: prev[0]?.memory_mb ?? limits.memory_mb, cpus: Number(prev[0]?.cpus ?? limits.cpus) };
    }
    policy = await authorizeRelease(client, app, trigger, limits);
    const { rows } = await client.query<{ id: number }>(
      "INSERT INTO app_releases (app_id, trigger, target_id, commit_sha, env_encrypted, memory_mb, cpus) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [app.id, trigger, target ?? null, releaseCommit, releaseEnv, limits.memory_mb, limits.cpus],
    );
    id = rows[0].id;
    await client.query("UPDATE apps SET redeploy = FALSE WHERE id = $1", [app.id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  try {
    if (target) {
      await callTargetAgent(pg, app.agent_target, "POST", "/rollback", { id, app: app.name, target });
    } else {
      const { rows } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE id = $1", [app.domain_id]);
      const host = rows[0]?.domain_name ?? "localhost";
      if (app.store_id) {
        const item = storeApp(app.store_id);
        if (!item) throw new AppError(409, "Bu uygulama artık mağazada yok; çalışan sürüm değişmedi.");
        await callTargetAgent(pg, app.agent_target, "POST", "/packages", {
          id,
          app: app.name,
          image: item.image,
          version: item.version,
          port: item.port,
          health_path: item.health_path,
          host,
          env: { ...item.env(host), ...containerEnv(readEnv(app)) },
          data_path: item.data_path,
          database: item.database ?? null,
          memory_mb: app.memory_mb,
          cpus: Number(app.cpus),
          backup: backup ?? app.restore_backup,
          ...(policy && { policy }),
        });
        return id;
      }
      const sourceType = app.source_type ?? "git";
      let resolvedToken: string | null = sourceType === "git" && app.token_encrypted ? open(app.token_encrypted) : null;
      if (sourceType === "git" && app.github_app_id) {
        try {
          resolvedToken = await mintTokenForGitHubAppId(pg, app.github_app_id);
        } catch (err) {
          throw new AppError(err instanceof GitHubAppError ? err.status : 502, (err as Error).message);
        }
      }
      await callTargetAgent(pg, app.agent_target, "POST", "/releases", {
        id,
        app: app.name,
        source_type: sourceType,
        repo: sourceType === "git" ? app.repo : "",
        branch: sourceType === "git" ? app.branch : "",
        commit: sourceType === "git" ? (commit ?? null) : null,
        root: app.root_dir,
        token: resolvedToken,
        archive_id: sourceType === "git" ? null : (app.source_archive_id ?? null),
        project_path: app.project_path ?? null,
        run_tests: Boolean(app.run_tests),
        nuget_config: app.nuget_config_encrypted ? open(app.nuget_config_encrypted) : null,
        build_command: app.build_command,
        start_command: app.start_command,
        compose: app.compose_service,
        port: app.port,
        health_path: app.health_path,
        host,
        env: containerEnv(readEnv(app)),
        volumes: app.data_path ? [{ name: dataVolume(app.name), path: app.data_path }] : [],
        memory_mb: app.memory_mb,
        cpus: Number(app.cpus),
        backup: app.restore_backup,
        ...(policy && { policy }),
      });
    }
  } catch (err) {
    await pg.query("UPDATE app_releases SET status = 'failed', error = $2, finished_at = NOW() WHERE id = $1", [
      id,
      (err as Error).message.slice(0, 500),
    ]);
    throw err;
  }
  return id;
}

export const dataVolume = (appName: string): string => `${appName}-veri`;

export async function appIsLive(pg: Pool, name: string, target: AgentTarget): Promise<boolean> {
  const running = await callTargetAgent<Array<{ name: string }>>(pg, target, "GET", "/apps");
  return running.some((app) => app.name === name);
}

interface AgentRelease {
  status: string;
  error: string | null;
  commit: string | null;
  message: string | null;
  kind: string | null;
}

let syncing = false;
/** Süren yayınlamaların durumunu agent'tan alır, bitenlerin gereğini yapar. */
export async function syncReleases(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  if (syncing) return;
  syncing = true;
  try {
    const { rows } = await pg.query<{ id: number; app_id: number; agent_target: AgentTarget; age: number }>(
      `SELECT r.id, r.app_id, a.agent_target, EXTRACT(EPOCH FROM NOW() - r.created_at)::int AS age
         FROM app_releases r JOIN apps a ON a.id = r.app_id
        WHERE r.${UNFINISHED}
        ORDER BY r.id`,
    );
    for (const row of rows) {
      if (!row.agent_target && !appsModuleEnabled()) continue;
      let release: AgentRelease;
      try {
        release = await callTargetAgent<AgentRelease>(pg, row.agent_target, "GET", `/releases/${row.id}`, undefined, 10_000);
      } catch (err) {
        // Agent kapalıysa beklenir. Kaydı hiç almadıysa yayınlama sürmüyordur.
        if (!(err instanceof AppsAgentError) || err.status !== 404 || row.age < 60) continue;
        release = { status: "failed", error: "Yayınlama uygulama servisine ulaşmadı.", commit: null, message: null, kind: null };
      }
      await finishOrUpdate(pg, row, release).catch(onError);
    }
  } finally {
    syncing = false;
  }
}

async function finishOrUpdate(pg: Pool, row: { id: number; app_id: number }, release: AgentRelease): Promise<void> {
  const app = await getApp(pg, row.app_id);
  const finished = release.status === "live" || release.status === "failed";
  let error = release.error;
  if (finished && app.move_pending) {
    if (release.status === "failed") await cancelMove(pg, app);
    else {
      error = await finishMove(pg, app);
      if (error) release = { ...release, status: "failed" };
    }
  } else if (release.status === "live" && app.domain_id) {
    const runtime = await readRuntime(pg, app.domain_id);
    if (runtime.runtime_type !== "app") {
      await publishDomain(pg, app.domain_id).catch((err: Error) => {
        error = `Uygulama çalışıyor ama alan adına bağlanamadı: ${err.message}`.slice(0, 500);
      });
    }
  }
  await pg.query(
    `UPDATE app_releases SET status = $2, error = $3, commit_sha = COALESCE($4, commit_sha), message = COALESCE($5, message),
            kind = COALESCE($6, kind), finished_at = CASE WHEN $7 THEN NOW() END WHERE id = $1`,
    [row.id, release.status, error, release.commit, release.message, release.kind, finished],
  );
  if (!finished) return;
  if (error) {
    const fields: Array<[string, string]> = [["Yayınlama", `#${row.id}`], ["Neden", error.slice(0, 300)]];
    if (release.status === "failed") fields.push(["Etkisi", "Önceki sürüm değişmedi"]);
    void sendTelegramMessage(formatAlertCard("critical", `Uygulama yayınlanamadı: ${app.name}`, fields)).catch(() => undefined);
  }
  if (release.status === "live" && app.restore_backup) {
    await pg.query("UPDATE apps SET restore_backup = NULL WHERE id = $1", [app.id]);
    // Mağaza uygulamasında kopya, Yedekler sekmesinde geri dönülebilir olarak kalır.
    if (!app.store_id) await callTargetAgent(pg, app.agent_target, "DELETE", `/apps/${app.name}/backups/${app.restore_backup}`).catch(() => undefined);
    app.restore_backup = null;
  }
  if (app.redeploy) await webhookRelease(pg, app);
}

/**
 * GitHub bildirimiyle gelen yayın. Paketin izin vermediği yayın sessizce
 * kaybolmaz: nedeni uygulamanın yayın geçmişine yazılır. Yalnız sırası gelmemiş
 * olan bekletilir.
 */
export async function webhookRelease(pg: Pool, app: AppRow, commit?: string): Promise<number | null> {
  try {
    return await startRelease(pg, app, "webhook", { commit });
  } catch (err) {
    if (!(err instanceof AppPolicyError)) throw err;
    await pg.query("UPDATE apps SET redeploy = $2 WHERE id = $1", [app.id, err.retry]);
    if (!err.retry) {
      await pg.query(
        "INSERT INTO app_releases (app_id, trigger, status, error, commit_sha, finished_at) VALUES ($1, 'webhook', 'failed', $2, $3, NOW())",
        [app.id, err.message.slice(0, 500), commit ?? null],
      );
    }
    return null;
  }
}

/** Hesabın sırası dolu olduğu için bekletilen yayınları, sıra açılınca başlatır. */
async function startWaiting(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  const { rows } = await pg.query<AppRow>(
    `SELECT a.* FROM apps a WHERE a.redeploy AND a.user_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM app_releases r WHERE r.app_id = a.id AND r.${UNFINISHED}) ORDER BY a.id LIMIT 20`,
  );
  for (const app of rows) await webhookRelease(pg, app).catch(onError);
  // Panel taşımanın ortasında yeniden başladıysa kopyalama yarım kalmıştır; eski kopya açılır.
  const { rows: stuck } = await pg.query<AppRow>(
    `SELECT a.* FROM apps a WHERE a.move_pending AND NOT EXISTS (SELECT 1 FROM app_releases r WHERE r.app_id = a.id AND r.${UNFINISHED})`,
  );
  for (const app of stuck) if (!isMoving(app.id)) await cancelMove(pg, app).catch(onError);
}

export function startReleaseSync(pg: Pool, onError: (err: unknown) => void): void {
  setInterval(() => void syncReleases(pg, onError).catch(onError), 3000).unref();
  setInterval(() => void startWaiting(pg, onError).catch(onError), 30_000).unref();
  setInterval(
    () => void pg.query("DELETE FROM app_webhook_deliveries WHERE received_at < NOW() - INTERVAL '30 days'").catch(onError),
    24 * 60 * 60_000,
  ).unref();
}

export function validSignature(secret: string, body: Buffer, header: unknown): boolean {
  if (typeof header !== "string") return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`);
  const given = Buffer.from(header);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
