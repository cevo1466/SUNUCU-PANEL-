import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { env } from "../env.js";

/**
 * Panel sürüm güncellemesinin konteyner tarafı.
 *
 * Güncellemeyi panel YAPMAZ: imaj derlemek ve konteyneri değiştirmek VDS'in
 * işi. Buradaki kod yalnız host'taki panel-updater.sh'ın yazdığı durumu okur ve
 * ona istek bırakır. Hangi kodun kurulacağına host karar verir; geliştirme
 * kanalı yalnız sunucuda açıkça etkinleştirilebilir.
 */

const releaseVersion = z.string().regex(/^v\d+\.\d+\.\d+$/);

const developmentVersion = z.string().regex(/^dev-[0-9a-f]{40}$/);

const statusSchema = z.object({
  state: z.enum(["idle", "updating"]),
  step: z.string().nullable(),
  /** Host isteği aldı, denetim sürüyor. */
  checking: z.boolean().default(false),
  current: z.object({ version: z.string().nullable(), commit: z.string() }).nullable(),
  latest: z
    .object({
      version: releaseVersion,
      name: z.string(),
      notes: z.string(),
      published_at: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  development: z.object({
    version: developmentVersion, available: z.boolean(), maintenance: z.boolean(), subject: z.string(),
  }).nullish(),
  development_error: z.string().nullish(),
  update_available: z.boolean(),
  /** Sıradaki sürüm altyapıyı da değiştiriyor: siteler kısa süre kapanır. */
  maintenance: z.boolean().default(false),
  /** Yenisi bekleyen altyapı paketleri; yalnız sunucuda, bakım saatinde kurulur. */
  infra: z.object({ packages: z.number(), command: z.string() }).nullable().default(null),
  checked_at: z.string().nullable(),
  check_error: z.string().nullable(),
  last_update: z
    .object({
      status: z.enum(["success", "failed", "broken", "interrupted"]),
      version: z.string(),
      message: z.string(),
      finished_at: z.string(),
    })
    .nullable(),
});
export type PanelUpdateStatus = z.infer<typeof statusSchema>;

export const installRequestSchema = z.object({ version: z.union([releaseVersion, developmentVersion]) });

export class PanelUpdateError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

type RequestName = "update" | "check";
const requestPath = (name: RequestName) => path.join(env.UPDATE_BRIDGE_DIR, "requests", name);

async function isPending(name: RequestName): Promise<boolean> {
  return fs.lstat(requestPath(name)).then(
    () => true,
    () => false,
  );
}

/** Durum okunamıyorsa null: servis kurulu değil ya da dosya bozuk. */
async function readStatus(): Promise<PanelUpdateStatus | null> {
  try {
    const raw = await fs.readFile(path.join(env.UPDATE_BRIDGE_DIR, "status.json"), "utf8");
    return statusSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function getPanelUpdate(): Promise<{
  available: boolean;
  pending: boolean;
  status: PanelUpdateStatus | null;
}> {
  // Host önce "checking" yazar, sonra istek dosyasını siler. Ters sırada
  // okunsaydı iki işaretin arasına düşen istek bitmiş görünürdü.
  const requested = (await isPending("update")) || (await isPending("check"));
  const status = await readStatus();
  return { available: status !== null, pending: status !== null && (requested || status.checking), status };
}

/**
 * İsteği tek hamlede bırakır. Host dosyayı görür görmez okuduğu için yarım
 * yazılmış istek oluşmamalı; bağ (link) zaten bekleyen isteğin üstüne yazmaz.
 */
async function leaveRequest(name: RequestName, content: string): Promise<void> {
  const target = requestPath(name);
  const temporary = `${target}.${crypto.randomBytes(6).toString("hex")}`;
  try {
    await fs.writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await fs.link(temporary, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new PanelUpdateError("İstek zaten sırada; birkaç saniye içinde başlayacak.", 409);
    }
    throw err;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function requireIdle(): Promise<PanelUpdateStatus> {
  const status = await readStatus();
  if (!status) throw new PanelUpdateError("Güncelleme servisi bu sunucuda kurulu değil.", 409);
  if (status.state === "updating") throw new PanelUpdateError("Bir güncelleme zaten sürüyor.", 409);
  return status;
}

export async function requestUpdateCheck(): Promise<void> {
  await requireIdle();
  await leaveRequest("check", "");
}

export async function requestPanelUpdate(version: string): Promise<void> {
  const status = await requireIdle();
  const allowed = version.startsWith("dev-")
    ? status.development?.available && status.development.version === version
    : status.update_available && status.latest?.version === version;
  if (!allowed) {
    throw new PanelUpdateError("Bu sürüm artık kurulabilir değil. Sayfayı yenileyin.", 409);
  }
  await leaveRequest("update", version);
}
