import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { env } from "../env.js";
import { getBackupSchedule, setBackupSchedule } from "./backup-schedule.js";
import type { SettingsResult } from "./backup-settings.js";
import { BackupError, MANIFEST_VERSION, type BackupManifest } from "./backup-snapshot.js";
import {
  BACKUP_ROOT,
  backupNameForNow,
  extractArchive,
  localTarget,
  PANEL_SCOPE,
  removeTree,
  rotateBackups,
  type StoredBackup,
} from "./backup-storage.js";
import { secretBox } from "./secret-box.js";

/**
 * Panelin kendi yedeği: domain arşivlerinde olmayan her şey. Panel hesapları
 * (iki adımlı giriş ve domain sahiplikleriyle), işlem geçmişi ve ayarlar.
 *
 * Tam veritabanı dökümü değildir: domainler kendi arşivlerinden açılır ve yeni
 * sunucuda başka kimlik numaraları alır. Bu yüzden kayıtlar ada göre eklenir,
 * var olan hiçbir hesabın üzerine yazılmaz.
 */
const execFileAsync = promisify(execFile);
const box = secretBox("panel-secret.key");
const STATE_FILE = "_studio-panel/panel-state.json";

const timestamp = z.string().max(64).refine((value) => !Number.isNaN(Date.parse(value)), "tarih tanınmıyor");

const stateSchema = z.object({
  users: z.array(
    z.object({
      username: z.string().min(1).max(100),
      email: z.string().min(3).max(255),
      password_hash: z.string().max(255).regex(/^\$argon2/, "parola özeti tanınmıyor"),
      role: z.enum(["admin", "customer"]),
      created_at: timestamp.nullable(),
      /** Yeni sunucunun anahtarı farklıdır; arşivde çözülmüş durur, yazılırken yeniden şifrelenir. */
      totp_secret: z.string().regex(/^[A-Z2-7]{16,64}$/).nullable(),
      totp_enabled_at: timestamp.nullable(),
      recovery_codes: z.array(z.object({ code_hash: z.string().regex(/^[0-9a-f]{64}$/), used_at: timestamp.nullable() })),
      domains: z.array(z.string().max(255)),
    }),
  ),
  audit_events: z.array(
    z.object({
      created_at: timestamp,
      kind: z.enum(["auth", "change"]),
      actor: z.string().max(255),
      action: z.string().max(200),
      target: z.string().max(255).nullable(),
      outcome: z.enum(["ok", "denied", "error"]),
      ip: z.string().max(45).nullable(),
    }),
  ),
  automatic_backups: z.boolean(),
  offsite_connected: z.boolean(),
  /** Yalnız adları: anahtarların kendisi sunucunun .env dosyasındadır, buraya yazılmaz. */
  integrations: z.array(z.string().max(64)),
});
type PanelState = z.infer<typeof stateSchema>;

function configuredIntegrations(): string[] {
  return [
    env.CLOUDFLARE_API_TOKEN && "Cloudflare",
    env.HETRIX_API_KEY && "HetrixTools",
    env.TELEGRAM_BOT_TOKEN && "Telegram",
  ].filter((name): name is string => Boolean(name));
}

async function readState(pg: Pool): Promise<PanelState> {
  // JSON'u PostgreSQL üretir: tarihler mikrosaniyesiyle korunur.
  const { rows } = await pg.query<{
    users: Array<PanelState["users"][number] & { totp_secret_enc: string | null }>;
    audit_events: PanelState["audit_events"];
    offsite_connected: boolean;
  }>(
    `SELECT
       (SELECT COALESCE(jsonb_agg(u ORDER BY u.id), '[]') FROM (
          SELECT id, username, email, password_hash, role, created_at, totp_secret_enc, totp_enabled_at,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object('code_hash', c.code_hash, 'used_at', c.used_at)), '[]')
                    FROM user_recovery_codes c WHERE c.user_id = users.id) AS recovery_codes,
                 (SELECT COALESCE(jsonb_agg(d.domain_name ORDER BY d.domain_name), '[]')
                    FROM domains d WHERE d.user_id = users.id) AS domains
            FROM users) u) AS users,
       (SELECT COALESCE(jsonb_agg(e ORDER BY e.id), '[]') FROM (
          SELECT id, created_at, kind, actor, action, target, outcome, ip FROM audit_events) e) AS audit_events,
       EXISTS (SELECT 1 FROM backup_offsite) AS offsite_connected`,
  );
  return stateSchema.parse({
    ...rows[0],
    users: rows[0].users.map(({ totp_secret_enc, ...user }) => ({
      ...user,
      // Yarım kalmış kurulumun anahtarı taşınmaz.
      totp_secret: totp_secret_enc && user.totp_enabled_at ? box.decrypt(totp_secret_enc) : null,
    })),
    automatic_backups: (await getBackupSchedule()).enabled,
    integrations: configuredIntegrations(),
  });
}

async function snapshot(pg: Pool): Promise<{ stored: StoredBackup; manifest: BackupManifest }> {
  const state = await readState(pg);
  await fs.mkdir(path.join(BACKUP_ROOT, ".staging"), { recursive: true, mode: 0o750 });
  const stage = await fs.mkdtemp(path.join(BACKUP_ROOT, ".staging", "panel-"));
  try {
    const content = JSON.stringify(state);
    await fs.mkdir(path.join(stage, "_studio-panel"));
    await fs.writeFile(path.join(stage, STATE_FILE), content, { mode: 0o600 });
    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      kind: "panel-state",
      domain_name: PANEL_SCOPE,
      created_at: new Date().toISOString(),
      parts: [
        {
          path: STATE_FILE,
          bytes: Buffer.byteLength(content),
          sha256: crypto.createHash("sha256").update(content).digest("hex"),
          note: `${state.users.length} panel hesabı, ${state.audit_events.length} işlem kaydı`,
        },
      ],
      file_count: 0,
      databases: [],
      produced_by: "studio-panel/panel-backup",
      warnings: [],
      complete: true,
    };
    await fs.writeFile(path.join(stage, "_studio-panel", "manifest.json"), JSON.stringify(manifest, null, 2));
    const archive = path.join(stage, "archive.tar.gz.tmp");
    await execFileAsync("tar", ["-czf", archive, "-C", stage, "_studio-panel"]);
    await fs.chmod(archive, 0o600);
    return { stored: await localTarget.put(PANEL_SCOPE, archive, manifest, backupNameForNow()), manifest };
  } finally {
    await removeTree(stage);
  }
}

/** Yedeği alır, kaydeder ve eski sürümleri temizler. Panel ve zamanlanmış iş aynı yolu kullanır. */
export async function createPanelBackup(pg: Pool): Promise<{ stored: StoredBackup; manifest: BackupManifest }> {
  const { rows } = await pg.query<{ id: number }>(
    `INSERT INTO backup_runs (domain_name, kind, archive_name, status)
     VALUES ($1, 'panel-state', '(devam ediyor)', 'running') RETURNING id`,
    [PANEL_SCOPE],
  );
  try {
    const result = await snapshot(pg);
    await pg.query(
      `UPDATE backup_runs SET archive_name = $1, size_bytes = $2, manifest = $3, status = 'ok', finished_at = NOW()
        WHERE id = $4`,
      [result.stored.name, result.stored.sizeBytes, JSON.stringify(result.manifest), rows[0].id],
    );
    const verified = await pg.query<{ archive_name: string }>(
      "SELECT archive_name FROM backup_runs WHERE domain_name = $1 AND verify_status = 'ok'",
      [PANEL_SCOPE],
    );
    await rotateBackups(PANEL_SCOPE, env.BACKUP_KEEP, new Set(verified.rows.map((row) => row.archive_name)));
    return result;
  } catch (err) {
    await pg.query("UPDATE backup_runs SET status = 'failed', error = $1, finished_at = NOW() WHERE id = $2", [
      (err as Error).message,
      rows[0].id,
    ]);
    throw err;
  }
}

/** Açılmış arşivdeki kayıtları okur ve geri yüklenebilir olduklarını denetler. */
export async function readPanelState(extracted: string): Promise<PanelState> {
  const parsed = stateSchema.safeParse(JSON.parse(await fs.readFile(path.join(extracted, STATE_FILE), "utf8")));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BackupError(`Panel yedeği okunamadı (${issue.path.join(".")}: ${issue.message}).`, 422);
  }
  return parsed.data;
}

export async function listPanelBackups(pg: Pool) {
  const { rows } = await pg.query<{
    archive_name: string;
    verify_status: "ok" | "failed" | null;
    offsite_status: "running" | "ok" | "failed" | null;
    manifest: BackupManifest | null;
  }>("SELECT archive_name, verify_status, offsite_status, manifest FROM backup_runs WHERE domain_name = $1", [PANEL_SCOPE]);
  const runs = new Map(rows.map((row) => [row.archive_name, row]));
  return (await localTarget.list(PANEL_SCOPE)).map((backup) => {
    const run = runs.get(backup.name);
    return {
      name: backup.name,
      size_bytes: backup.sizeBytes,
      created_at: new Date(backup.createdAtMs).toISOString(),
      content: run?.manifest?.parts?.[0]?.note ?? null,
      verify_status: run?.verify_status ?? null,
      offsite_status: run?.offsite_status ?? null,
    };
  });
}

/**
 * Yedekteki hesapları, işlem geçmişini ve ayarları bu panele ekler.
 *
 * Yalnız ekler: aynı e-postalı hesap olduğu gibi kalır. Domaini henüz
 * açılmamış müşteri atlanır; domain açıldıktan sonra yeniden çalıştırılabilir.
 */
export async function restorePanelBackup(pg: Pool, archiveName: string): Promise<SettingsResult> {
  const stored = await localTarget.resolve(PANEL_SCOPE, archiveName);
  if (!stored) throw new BackupError("Yedek bulunamadı.", 404);
  await fs.mkdir(path.join(BACKUP_ROOT, ".restore"), { recursive: true, mode: 0o750 });
  const work = await fs.mkdtemp(path.join(BACKUP_ROOT, ".restore", "panel-"));
  let state: PanelState;
  try {
    await extractArchive(stored.absolutePath, work);
    state = await readPanelState(work);
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError(`Panel yedeği açılamadı: ${(err as Error).message}`, 422);
  } finally {
    await removeTree(work);
  }

  const result: SettingsResult = { restored: [], notes: [], failed: [] };
  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    await addUsers(client, state.users, result);
    const events = await addAuditEvents(client, state.audit_events);
    if (events) result.restored.push(`${events} işlem kaydı`);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (state.automatic_backups && !(await getBackupSchedule()).enabled) {
    await setBackupSchedule(true);
    result.restored.push("otomatik yedekleme");
  }
  const missing = state.integrations.filter((name) => !configuredIntegrations().includes(name));
  if (missing.length) {
    result.notes.push(
      `Eski sunucuda ${missing.join(", ")} bağlıydı. Anahtarlar yedeğe yazılmaz; kurulum klasöründeki .env dosyasına yeniden girin.`,
    );
  }
  if (state.offsite_connected && !(await pg.query("SELECT 1 FROM backup_offsite")).rowCount) {
    result.notes.push("Eski sunucuda dış yedek deposu bağlıydı; bu sayfadan yeniden bağlayın.");
  }
  return result;
}

async function addUsers(client: PoolClient, users: PanelState["users"], result: SettingsResult): Promise<void> {
  const added = { admin: 0, customer: 0 };
  let linked = 0;
  const waiting: string[] = [];
  for (const user of users) {
    // Yalnız yöneticinin üzerindeki domain devredilir; başka müşteriye ait olan alınmaz.
    const free =
      user.role === "customer"
        ? (
            await client.query<{ id: number }>(
              `SELECT d.id FROM domains d LEFT JOIN users u ON u.id = d.user_id
                WHERE d.domain_name = ANY($1) AND u.role IS DISTINCT FROM 'customer'`,
              [user.domains],
            )
          ).rows.map((row) => row.id)
        : [];
    const { rows: existing } = await client.query<{ id: number; email: string; role: string }>(
      "SELECT id, email, role FROM users WHERE email = $1 OR username = $2",
      [user.email, user.username],
    );
    let id = existing.find((row) => row.email === user.email && row.role === user.role)?.id;
    if (!id && existing.length) {
      result.failed.push({ name: user.email, error: "Bu e-posta veya kullanıcı adı başka bir hesapta kullanılıyor." });
      continue;
    }
    if (!id) {
      if (user.role === "customer" && !free.length) {
        waiting.push(user.email);
        continue;
      }
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, role, created_at, totp_secret_enc, totp_enabled_at)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamp, NOW()), $6, $7) RETURNING id`,
        [
          user.username,
          user.email,
          user.password_hash,
          user.role,
          user.created_at,
          user.totp_secret && box.encrypt(user.totp_secret),
          user.totp_secret && user.totp_enabled_at,
        ],
      );
      id = rows[0].id;
      await client.query(
        `INSERT INTO user_recovery_codes (user_id, code_hash, used_at)
         SELECT $1, c.code_hash, c.used_at FROM jsonb_to_recordset($2::jsonb) AS c(code_hash text, used_at timestamptz)`,
        [id, JSON.stringify(user.recovery_codes)],
      );
      added[user.role] += 1;
    }
    if (free.length) {
      await client.query("UPDATE domains SET user_id = $1 WHERE id = ANY($2)", [id, free]);
      linked += free.length;
    }
  }
  if (added.admin) result.restored.push(`${added.admin} yönetici hesabı`);
  if (added.customer) result.restored.push(`${added.customer} müşteri hesabı`);
  if (linked) result.restored.push(`${linked} domain sahipliği`);
  if (waiting.length) {
    result.notes.push(
      `Domaini bu panelde olmayan veya başka müşteriye verilmiş hesaplar eklenmedi: ${waiting.join(", ")}. Domaini yedekten açtıktan sonra bu işlemi yineleyin.`,
    );
  }
}

/**
 * Eski kayıtlar var olanların ARKASINA eklenir: geçmiş id sırasıyla okunur ve
 * budanır. Bu yüzden sıfırın altından numara alırlar. İki kez eklenmezler.
 */
async function addAuditEvents(client: PoolClient, events: PanelState["audit_events"]): Promise<number> {
  const { rowCount } = await client.query(
    `WITH fresh AS (
       SELECT e.*, ROW_NUMBER() OVER (ORDER BY e.created_at DESC, e.position DESC) AS age
         FROM ROWS FROM (jsonb_to_recordset($1::jsonb)
                AS (created_at timestamptz, kind text, actor text, action text, target text, outcome text, ip text))
              WITH ORDINALITY AS e(created_at, kind, actor, action, target, outcome, ip, position)
        WHERE NOT EXISTS (SELECT 1 FROM audit_events a
                           WHERE a.created_at = e.created_at AND a.actor = e.actor AND a.action = e.action)
     )
     INSERT INTO audit_events (id, created_at, kind, actor, action, target, outcome, ip)
     SELECT (SELECT LEAST(COALESCE(MIN(id), 0), 0) FROM audit_events) - age, created_at, kind, actor, action, target, outcome, ip
       FROM fresh`,
    [JSON.stringify(events)],
  );
  return rowCount ?? 0;
}
