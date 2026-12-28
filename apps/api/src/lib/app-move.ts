import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { AppError, type AppRow, dataVolume, startRelease, UNFINISHED } from "./apps.js";
import { accountRuntimeReady } from "./apps-agent.js";
import { BACKUP_ROOT, freeBytes } from "./backup-storage.js";
import { publishDomain } from "./publishing.js";
import { type AgentTarget, callTargetAgent, downloadFromTargetAgent, uploadToTargetAgent } from "./servers.js";

/**
 * Uygulamayı ortak ortam ile hesabın kendi ortamı arasında taşır.
 *
 * Eski kopya silinmez, kapalı bekler: yeni ortamdaki ilk yayın başarısız olursa
 * kendiliğinden, sonradan da yöneticinin isteğiyle geri açılır.
 */
export const oldTarget = (movedFrom: number): AgentTarget => movedFrom || null;
const kept = (target: AgentTarget): number => target ?? 0;

/** Hesabın kendi ortamı açıksa bu sunucudaki yeni uygulamaları orada kurulur. */
export const runtimeFor = (owner: number | null, serverId: number | null | undefined): number | null =>
  owner !== null && !serverId && accountRuntimeReady(owner) ? owner : null;

/** Henüz kaydı olmayan uygulamanın deposu, kurulacağı ortamda okunur: kaynak kodu ortak ortama inmez. */
export const targetFor = (owner: number | null, serverId: number | null): AgentTarget => {
  const runtime = runtimeFor(owner, serverId);
  return serverId ?? (runtime && -runtime);
};

/** Kopyalaması bu süreçte süren taşımalar; kaydı açık ama burada olmayan taşıma yarım kalmıştır. */
const moving = new Set<number>();
export const isMoving = (appId: number): boolean => moving.has(appId);

interface AgentApp {
  name: string;
  active: number;
  has_volumes?: boolean;
}

export async function moveApp(pg: Pool, app: AppRow, to: "account" | "shared"): Promise<number> {
  if (app.server_id) throw new AppError(409, "Uzak sunucudaki uygulama zaten kendi sunucusunda çalışıyor.");
  if (app.moved_from !== null) throw new AppError(409, "Uygulamanın önceki taşımadan kalan eski kopyası duruyor. Önce onu silin veya ona dönün.");
  const runtime = to === "account" ? app.user_id : null;
  if (to === "account" && (runtime === null || !accountRuntimeReady(runtime))) {
    throw new AppError(409, runtime === null ? "Uygulamanın sahibi bir müşteri değil. Önce uygulamayı müşteriye verin." : "Bu hesabın ayrı ortamı kapalı. Önce sunucuda açın.");
  }
  if (runtime === app.runtime) throw new AppError(409, "Uygulama zaten bu ortamda çalışıyor.");
  const from = app.agent_target;
  const next = runtime === null ? null : -runtime;
  // Yeni ortam yanıt vermiyorsa eskisine hiç dokunulmaz.
  await callTargetAgent(pg, next, "GET", "/info", undefined, 10_000);
  const live = (await callTargetAgent<AgentApp[]>(pg, from, "GET", "/apps")).find((item) => item.name === app.name);
  if (!live) throw new AppError(409, "Uygulama henüz yayında değil. Önce bir kez yayınlayın.");

  const claimed = await pg.query(
    `UPDATE apps SET move_pending = TRUE, moved_from = $2 WHERE id = $1 AND moved_from IS NULL
        AND NOT EXISTS (SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED})`,
    [app.id, kept(from)],
  );
  if (!claimed.rowCount) throw new AppError(409, "Bu uygulamanın süren bir yayınlaması veya taşıması var.");
  moving.add(app.id);
  const hasData = app.data_path !== null || live.has_volumes === true;
  let backup: string | null = null;
  try {
    if (hasData) {
      // Kopyadan sonra yazılan kayıt kaybolmasın: uygulama yeni ortamda açılana kadar kapalı kalır.
      await callTargetAgent(pg, from, "POST", `/apps/${app.name}/park`, undefined, 180_000);
      backup = await copyData(pg, app.name, from, next);
    }
    const { rows } = await pg.query<AppRow>("UPDATE apps SET runtime = $2, restore_backup = $3 WHERE id = $1 RETURNING *", [app.id, runtime, backup]);
    const { rows: active } = await pg.query<{ commit_sha: string | null }>("SELECT commit_sha FROM app_releases WHERE id = $1", [live.active]);
    return await startRelease(pg, rows[0], "manual", { commit: (!app.store_id && active[0]?.commit_sha) || undefined });
  } catch (err) {
    await cancelMove(pg, { ...app, moved_from: kept(from), agent_target: next });
    throw err;
  } finally {
    moving.delete(app.id);
  }
}

/** Veri panelin yedek alanından akar; iki ortam birbirinin dosyasını hiç görmez. */
async function copyData(pg: Pool, name: string, from: AgentTarget, to: AgentTarget): Promise<string> {
  const { id, ...meta } = await callTargetAgent<Record<string, unknown> & { id: string; size_bytes: number }>(
    pg, from, "POST", `/apps/${name}/backups?temporary=1`, undefined, 1_800_000,
  );
  const copy = `/apps/${name}/backups/${id}`;
  await fs.mkdir(path.join(BACKUP_ROOT, ".staging"), { recursive: true, mode: 0o750 });
  const stage = await fs.mkdtemp(path.join(BACKUP_ROOT, ".staging", "tasima-"));
  try {
    const free = freeBytes();
    if (free !== null && free < meta.size_bytes * 2.2) throw new AppError(507, "Sunucuda verinin kopyası için yeterli boş alan yok.");
    const file = path.join(stage, "data.tar.gz");
    await downloadFromTargetAgent(pg, from, `${copy}/data`, file);
    const query = new URLSearchParams(Object.entries(meta).map(([key, value]) => [key, String(value)]));
    await uploadToTargetAgent(pg, to, `${copy}/data?${query}`, file);
    return id;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
    await callTargetAgent(pg, from, "DELETE", copy).catch(() => undefined);
  }
}

/** Yeni ortamdaki ilk yayın başarılı: ziyaretçiler çevrilir, eski kopya kapatılır. */
export async function finishMove(pg: Pool, app: AppRow): Promise<string | null> {
  await pg.query("UPDATE apps SET move_pending = FALSE WHERE id = $1", [app.id]);
  try {
    if (app.domain_id) await publishDomain(pg, app.domain_id);
  } catch (err) {
    await cancelMove(pg, app);
    return `Alan adı yeni ortama çevrilemedi, uygulama eski ortamında açık: ${(err as Error).message}`.slice(0, 500);
  }
  await callTargetAgent(pg, oldTarget(app.moved_from!), "POST", `/apps/${app.name}/park`, undefined, 180_000).catch(() => undefined);
  return null;
}

/** Taşıma olmadı: kayıt eski ortama döner ve eski kopya yeniden açılır. */
export async function cancelMove(pg: Pool, app: AppRow): Promise<void> {
  const from = oldTarget(app.moved_from!);
  await pg.query("UPDATE apps SET runtime = $2, moved_from = NULL, move_pending = FALSE, restore_backup = NULL WHERE id = $1", [app.id, from ? -from : null]);
  await callTargetAgent(pg, from, "POST", `/apps/${app.name}/unpark`, undefined, 180_000);
  // Yeni ortamda bu denemeden kalan yarım kopya; asıl veri eski ortamdadır.
  if (app.agent_target !== from) await removeCopy(pg, app, app.agent_target).catch(() => undefined);
}

/** Eski kopyaya döner. O günden sonraki kayıtlar yeni kopyada kalır; o da silinmez, kapalı bekler. */
export async function returnToOld(pg: Pool, app: AppRow): Promise<void> {
  if (app.moved_from === null || app.move_pending) throw new AppError(409, "Dönülecek eski kopya yok.");
  const from = oldTarget(app.moved_from);
  if (from && app.user_id !== null && app.user_id !== -from) throw new AppError(409, "Eski kopya başka bir hesabın ortamında; oraya dönülemez.");
  await callTargetAgent(pg, app.agent_target, "POST", `/apps/${app.name}/park`, undefined, 180_000);
  const swap = (runtime: number | null, movedFrom: number) =>
    pg.query("UPDATE apps SET runtime = $2, moved_from = $3 WHERE id = $1", [app.id, runtime, movedFrom]);
  try {
    await callTargetAgent(pg, from, "POST", `/apps/${app.name}/unpark`, undefined, 180_000);
    await swap(from ? -from : null, kept(app.agent_target));
    if (app.domain_id) await publishDomain(pg, app.domain_id);
  } catch (err) {
    await swap(app.runtime, app.moved_from);
    await callTargetAgent(pg, app.agent_target, "POST", `/apps/${app.name}/unpark`, undefined, 180_000);
    throw err;
  }
}

async function removeCopy(pg: Pool, app: AppRow, target: AgentTarget): Promise<void> {
  await callTargetAgent(pg, target, "DELETE", `/apps/${app.name}?data=delete`, undefined, 1_800_000);
  if (app.data_path && !app.store_id) {
    await callTargetAgent(pg, target, "DELETE", `/volumes/sp-${dataVolume(app.name)}`).catch((err: { status?: number }) => {
      if (err.status !== 404) throw err;
    });
  }
}

export async function dropOldCopy(pg: Pool, app: AppRow): Promise<void> {
  if (app.moved_from === null || app.move_pending) throw new AppError(409, "Silinecek eski kopya yok.");
  await removeCopy(pg, app, oldTarget(app.moved_from));
  await pg.query("UPDATE apps SET moved_from = NULL WHERE id = $1", [app.id]);
}
