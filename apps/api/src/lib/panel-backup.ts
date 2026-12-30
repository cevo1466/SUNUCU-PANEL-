import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { env } from "../env.js";
import { brandNameSchema, faviconType, imageType, MAX_FAVICON_BYTES, MAX_LOGO_BYTES, saveBranding } from "./branding.js";
import { type FinishedBackup, listRecorded, recordBackup } from "./backup-runs.js";
import { policySchema, readPolicies, writePolicy } from "./backup-policy.js";
import { automaticBackups, setBackupSchedule } from "./backup-schedule.js";
import type { SettingsResult } from "./backup-settings.js";
import { BackupError, MANIFEST_VERSION, type BackupManifest } from "./backup-snapshot.js";
import {
  BACKUP_ROOT,
  extractArchive,
  localTarget,
  PANEL_SCOPE,
  removeTree,
} from "./backup-storage.js";
import { memberScopeSchema } from "./members.js";
import { secretBox } from "./secret-box.js";
import { PLAN_COLUMNS, planSchema } from "./plans.js";
import { effectsSchema } from "./subscriptions.js";
import { exportSecureState, SECURE_FILE } from "./secure-state.js";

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

/** Abonelik; durdurulmuş uygulamalar taşınmaz, askıdaki hesabın uygulaması yeni sunucuda açılınca yeniden durdurulur. */
const subscriptionStateSchema = z.object({
  overrides: z.record(z.string(), z.union([z.number(), z.null()])),
  renews_at: z.iso.date().nullable(),
  period_months: z.number().int().min(1).max(120).nullable(),
  grace_days: z.number().int().min(0).max(365),
  notice_days: z.number().int().min(0).max(180),
  on_expiry: z.enum(["notify", "suspend"]),
  last_notice: z.string().max(40).nullable(),
  note: z.string().max(5000),
  suspended_at: timestamp.nullable(),
  suspend_reason: z.enum(["manual", "expired"]).nullable(),
  suspend_note: z.string().max(5000),
  suspended_by_admin: z.boolean(),
  effects: effectsSchema.nullable(),
  /** Yayınını askının durdurduğu alan adları; askı kalkınca yalnız bunlar açılır. */
  paused_domains: z.array(z.string().max(255)),
  events: z.array(z.object({ at: timestamp, actor: z.string().max(255), kind: z.string().max(20), detail: z.record(z.string(), z.unknown()) })),
});

const stateSchema = z.object({
  users: z.array(
    z.object({
      username: z.string().min(1).max(100),
      email: z.string().min(3).max(255),
      password_hash: z.string().max(255).regex(/^\$argon2/, "parola özeti tanınmıyor"),
      role: z.enum(["admin", "reseller", "customer", "member"]),
      created_at: timestamp.nullable(),
      /** Yeni sunucunun anahtarı farklıdır; arşivde çözülmüş durur, yazılırken yeniden şifrelenir. */
      totp_secret: z.string().regex(/^[A-Z2-7]{16,64}$/).nullable(),
      totp_enabled_at: timestamp.nullable(),
      recovery_codes: z.array(z.object({ code_hash: z.string().regex(/^[0-9a-f]{64}$/), used_at: timestamp.nullable() })),
      domains: z.array(z.string().max(255)),
      plan: z.string().max(60).nullable().optional(),
      reseller_email: z.string().max(255).nullable().optional(),
      /** Ekip üyesi: hesap sahibi ve yetkisi. Alan adları numarayla değil adla taşınır. */
      owner_email: z.string().max(255).nullable().optional(),
      member_scope: z.object({ areas: z.record(z.string(), z.enum(["read", "write"])), domains: z.array(z.string().max(255)).nullable() }).nullable().optional(),
      subscription: subscriptionStateSchema.nullable().optional(),
    }),
  ),
  /** Paketlerden önce alınmış yedekte yoktur. */
  plans: z.array(planSchema).optional(),
  branding: z
    .object({
      name: brandNameSchema.nullable(),
      logo: z.base64().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 4).nullable(),
      logo_dark: z.base64().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 4).nullable().optional(),
      favicon: z.base64().max(Math.ceil(MAX_FAVICON_BYTES / 3) * 4 + 4).nullable().optional(),
      login_logo: z.base64().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 4).nullable().optional(),
    })
    .nullish(),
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
  /** v3'ten önceki yedekte yoktur. */
  backup_policies: z.array(policySchema.extend({ scope: z.string().max(255) })).optional(),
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
    plans: PanelState["plans"];
    branding: PanelState["branding"];
    offsite_connected: boolean;
  }>(
    `SELECT
       (SELECT COALESCE(jsonb_agg(u ORDER BY u.id), '[]') FROM (
          SELECT id, username, email, password_hash, role, created_at, totp_secret_enc, totp_enabled_at,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object('code_hash', c.code_hash, 'used_at', c.used_at)), '[]')
                    FROM user_recovery_codes c WHERE c.user_id = users.id) AS recovery_codes,
                 (SELECT COALESCE(jsonb_agg(d.domain_name ORDER BY d.domain_name), '[]')
                    FROM domains d WHERE d.user_id = users.id) AS domains,
                 (SELECT p.name FROM hosting_plans p WHERE p.id = users.plan_id) AS plan,
                 (SELECT r.email FROM users r WHERE r.id = users.reseller_id) AS reseller_email,
                 (SELECT o.email FROM users o WHERE o.id = users.owner_id) AS owner_email,
                 CASE WHEN member_scope IS NOT NULL THEN jsonb_build_object('areas', member_scope -> 'areas', 'domains',
                   CASE WHEN jsonb_typeof(member_scope -> 'domains') = 'array' THEN (
                     SELECT COALESCE(jsonb_agg(d.domain_name), '[]') FROM domains d WHERE d.user_id = users.owner_id AND member_scope -> 'domains' @> to_jsonb(d.id)) END) END AS member_scope,
                 (SELECT to_jsonb(s) - 'user_id' - 'stopped_apps' - 'created_at' - 'updated_at' || jsonb_build_object(
                    'paused_domains', (SELECT COALESCE(jsonb_agg(d.domain_name), '[]') FROM domains d WHERE d.user_id = users.id AND d.suspend_paused),
                    'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', e.at, 'actor', e.actor, 'kind', e.kind, 'detail', e.detail) ORDER BY e.id), '[]')
                                 FROM subscription_events e WHERE e.user_id = users.id))
                    FROM subscriptions s WHERE s.user_id = users.id) AS subscription
            FROM users) u) AS users,
       (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]') FROM hosting_plans p) AS plans,
       (SELECT jsonb_build_object(
          'name', name,
          'logo', translate(encode(logo, 'base64'), E'\\n', ''),
          'logo_dark', translate(encode(logo_dark, 'base64'), E'\\n', ''),
          'favicon', translate(encode(favicon, 'base64'), E'\\n', ''),
          'login_logo', translate(encode(login_logo, 'base64'), E'\\n', '')
        ) FROM panel_branding) AS branding,
       (SELECT COALESCE(jsonb_agg(e ORDER BY e.id), '[]') FROM (
          SELECT id, created_at, kind, actor, action, target, outcome, ip FROM audit_events) e) AS audit_events,
       (SELECT COALESCE(jsonb_agg(to_jsonb(b) - 'updated_at' ORDER BY b.scope), '[]') FROM backup_policies b) AS backup_policies,
       EXISTS (SELECT 1 FROM backup_offsite) AS offsite_connected`,
  );
  return stateSchema.parse({
    ...rows[0],
    users: rows[0].users.map(({ totp_secret_enc, ...user }) => ({
      ...user,
      // Yarım kalmış kurulumun anahtarı taşınmaz.
      totp_secret: totp_secret_enc && user.totp_enabled_at ? box.decrypt(totp_secret_enc) : null,
    })),
    automatic_backups: await automaticBackups(),
    integrations: configuredIntegrations(),
  });
}

async function snapshot(pg: Pool): Promise<FinishedBackup> {
  const state = await readState(pg);
  await fs.mkdir(path.join(BACKUP_ROOT, ".staging"), { recursive: true, mode: 0o750 });
  const stage = await fs.mkdtemp(path.join(BACKUP_ROOT, ".staging", "panel-"));
  try {
    const content = JSON.stringify(state);
    await fs.mkdir(path.join(stage, "_studio-panel"));
    await fs.writeFile(path.join(stage, STATE_FILE), content, { mode: 0o600 });
    const secure = await exportSecureState();
    if (secure.file) await fs.writeFile(path.join(stage, SECURE_FILE), secure.file, { mode: 0o600 });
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
        ...(secure.file
          ? [
              {
                path: SECURE_FILE,
                bytes: Buffer.byteLength(secure.file),
                sha256: crypto.createHash("sha256").update(secure.file).digest("hex"),
                note: `Şifreli bölüm (anahtar …${secure.key_id}): ${secure.parts.join(", ")}`,
              },
            ]
          : []),
      ],
      file_count: 0,
      databases: [],
      produced_by: "studio-panel/panel-backup",
      warnings: secure.warnings,
      complete: secure.file !== null,
    };
    await fs.writeFile(path.join(stage, "_studio-panel", "manifest.json"), JSON.stringify(manifest, null, 2));
    const archive = path.join(stage, "archive.tar.gz.tmp");
    await execFileAsync("tar", ["-czf", archive, "-C", stage, "_studio-panel"]);
    await fs.chmod(archive, 0o600);
    return { stored: await localTarget.put(PANEL_SCOPE, archive, manifest), manifest };
  } finally {
    await removeTree(stage);
  }
}

/** Panel ve zamanlanmış iş aynı yolu kullanır. */
export const createPanelBackup = (pg: Pool): Promise<FinishedBackup> => recordBackup(pg, PANEL_SCOPE, "panel-state", () => snapshot(pg));

export const listPanelBackups = (pg: Pool) => listRecorded(pg, PANEL_SCOPE);

/** Açılmış arşivdeki kayıtları okur ve geri yüklenebilir olduklarını denetler. */
export async function readPanelState(extracted: string): Promise<PanelState> {
  const parsed = stateSchema.safeParse(JSON.parse(await fs.readFile(path.join(extracted, STATE_FILE), "utf8")));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BackupError(`Panel yedeği okunamadı (${issue.path.join(".")}: ${issue.message}).`, 422);
  }
  return parsed.data;
}

/** Panel arşivini geçici bir klasöre açar; klasör iş bitince silinir. */
export async function withPanelArchive<T>(archiveName: string, work: (extracted: string) => Promise<T>): Promise<T> {
  const stored = await localTarget.resolve(PANEL_SCOPE, archiveName);
  if (!stored) throw new BackupError("Yedek bulunamadı.", 404);
  await fs.mkdir(path.join(BACKUP_ROOT, ".restore"), { recursive: true, mode: 0o750 });
  const folder = await fs.mkdtemp(path.join(BACKUP_ROOT, ".restore", "panel-"));
  try {
    await extractArchive(stored.absolutePath, folder);
    return await work(folder);
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError(`Panel yedeği açılamadı: ${(err as Error).message}`, 422);
  } finally {
    await removeTree(folder);
  }
}

/**
 * Yedekteki hesapları, işlem geçmişini ve ayarları bu panele ekler.
 *
 * Yalnız ekler: aynı e-postalı hesap olduğu gibi kalır. Domaini henüz
 * açılmamış müşteri atlanır; domain açıldıktan sonra yeniden çalıştırılabilir.
 */
export async function restorePanelBackup(pg: Pool, archiveName: string): Promise<SettingsResult> {
  const { state, secure } = await withPanelArchive(archiveName, async (work) => ({
    state: await readPanelState(work),
    secure: await fs.stat(path.join(work, SECURE_FILE)).then(() => true, () => false),
  }));

  const result: SettingsResult = { restored: [], notes: [], failed: [] };
  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    let plans = 0;
    for (const plan of state.plans ?? []) {
      const { rowCount } = await client.query(
        `INSERT INTO hosting_plans (${PLAN_COLUMNS.join(", ")}) VALUES (${PLAN_COLUMNS.map((_, i) => `$${i + 1}`).join(", ")})
         ON CONFLICT (name) DO NOTHING`,
        // Uzak sunucuların numarası bu panelde başka bir sunucuyu gösterebilir; yalnız yerel hedef taşınır.
        PLAN_COLUMNS.map((column) => (column === "app_servers" ? plan.app_servers.filter((server) => server === 0) : plan[column])),
      );
      plans += rowCount ?? 0;
    }
    if (plans) result.restored.push(`${plans} hosting paketi`);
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

  // Bu panelde seçilmiş ad ve logo korunur.
  if (state.branding && !(await pg.query("SELECT 1 FROM panel_branding")).rowCount) {
    const logo = state.branding.logo ? Buffer.from(state.branding.logo, "base64") : null;
    const logoDark = state.branding.logo_dark ? Buffer.from(state.branding.logo_dark, "base64") : null;
    const favicon = state.branding.favicon ? Buffer.from(state.branding.favicon, "base64") : null;
    const loginLogo = state.branding.login_logo ? Buffer.from(state.branding.login_logo, "base64") : null;
    await saveBranding(pg, {
      name: state.branding.name,
      logo: logo && imageType(logo) ? logo : null,
      logo_dark: logoDark && imageType(logoDark) ? logoDark : null,
      favicon: favicon && faviconType(favicon) ? favicon : null,
      login_logo: loginLogo && imageType(loginLogo) ? loginLogo : null,
    });
    result.restored.push("panel adı ve logosu");
  }
  if (state.automatic_backups && !(await automaticBackups())) {
    await setBackupSchedule(pg, true);
    result.restored.push("otomatik yedekleme");
  }
  // Bu panelde ayarlanmış plan korunur.
  const planned = await readPolicies(pg);
  const plansToAdd = (state.backup_policies ?? []).filter((item) => !planned.has(item.scope));
  for (const { scope, ...policy } of plansToAdd) await writePolicy(pg, scope, policy);
  if (plansToAdd.length) result.restored.push(`${plansToAdd.length} yedek planı`);
  const missing = state.integrations.filter((name) => !configuredIntegrations().includes(name));
  if (missing.length) {
    result.notes.push(
      `Eski sunucuda ${missing.join(", ")} bağlıydı. Anahtarlar yedeğe yazılmaz; kurulum klasöründeki .env dosyasına yeniden girin.`,
    );
  }
  if (secure) {
    result.notes.push("Bu yedekte şifreli güvenlik bölümü de var (DNSSEC anahtarları, güvenlik kuralları). Ayrıca önizleyip yükleyebilirsiniz.");
  }
  if (state.offsite_connected && !(await pg.query("SELECT 1 FROM backup_offsite")).rowCount) {
    result.notes.push("Eski sunucuda dış yedek deposu bağlıydı; bu sayfadan yeniden bağlayın.");
  }
  return result;
}

async function addUsers(client: PoolClient, users: PanelState["users"], result: SettingsResult): Promise<void> {
  const added = { admin: 0, reseller: 0, customer: 0, member: 0 };
  let linked = 0;
  const waiting: string[] = [];
  // Bayiler müşterilerden önce, ekip üyeleri hesap sahiplerinden sonra eklenir.
  const order = { reseller: 0, admin: 1, customer: 1, member: 2 };
  const ordered = [...users].sort((a, b) => order[a.role] - order[b.role]);
  for (const user of ordered) {
    // Yalnız yöneticinin üzerindeki domain devredilir; başka hesaba ait olan alınmaz.
    const free =
      user.role === "customer" || user.role === "reseller"
        ? (
            await client.query<{ id: number }>(
              `SELECT d.id FROM domains d LEFT JOIN users u ON u.id = d.user_id
                WHERE d.domain_name = ANY($1) AND u.role IS DISTINCT FROM 'customer' AND u.role IS DISTINCT FROM 'reseller'`,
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
      if (user.role !== "admin" && user.domains.length && !free.length) {
        waiting.push(user.email);
        continue;
      }
      const membership = user.role === "member" ? await memberOwner(client, user) : null;
      if (user.role === "member" && !membership) {
        waiting.push(user.email);
        continue;
      }
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, role, created_at, totp_secret_enc, totp_enabled_at, plan_id, reseller_id, owner_id, member_scope)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamp, NOW()), $6, $7,
                 (SELECT id FROM hosting_plans WHERE name = $8),
                 (SELECT id FROM users WHERE email = $9 AND role = 'reseller'), $10, $11) RETURNING id`,
        [
          user.username,
          user.email,
          user.password_hash,
          user.role,
          user.created_at,
          user.totp_secret && box.encrypt(user.totp_secret),
          user.totp_secret && user.totp_enabled_at,
          user.plan ?? null,
          user.reseller_email ?? null,
          membership?.owner ?? null,
          membership ? JSON.stringify(membership.scope) : null,
        ],
      );
      id = rows[0].id;
      await client.query(
        `INSERT INTO user_recovery_codes (user_id, code_hash, used_at)
         SELECT $1, c.code_hash, c.used_at FROM jsonb_to_recordset($2::jsonb) AS c(code_hash text, used_at timestamptz)`,
        [id, JSON.stringify(user.recovery_codes)],
      );
      added[user.role] += 1;
      if (user.subscription) await addSubscription(client, id, user.subscription);
    }
    if (free.length) {
      await client.query("UPDATE domains SET user_id = $1 WHERE id = ANY($2)", [id, free]);
      linked += free.length;
      await client.query("UPDATE domains SET suspend_paused = TRUE WHERE id = ANY($1) AND domain_name = ANY($2)", [free, user.subscription?.paused_domains ?? []]);
    }
  }
  if (added.admin) result.restored.push(`${added.admin} yönetici hesabı`);
  if (added.reseller) result.restored.push(`${added.reseller} bayi hesabı`);
  if (added.customer) result.restored.push(`${added.customer} müşteri hesabı`);
  if (added.member) result.restored.push(`${added.member} ekip üyesi`);
  if (linked) result.restored.push(`${linked} domain sahipliği`);
  if (waiting.length) {
    result.notes.push(
      `Domaini bu panelde olmayan veya başka müşteriye verilmiş hesaplar eklenmedi: ${waiting.join(", ")}. Domaini yedekten açtıktan sonra bu işlemi yineleyin.`,
    );
  }
}

/** Ekip üyesinin yeni sunucudaki sahibi ve yetkisi; sahibi veya izinli alan adları henüz yoksa null. */
async function memberOwner(client: PoolClient, user: PanelState["users"][number]) {
  const { rows } = await client.query<{ id: number }>("SELECT id FROM users WHERE email = $1 AND role <> 'member'", [user.owner_email ?? null]);
  if (!rows[0] || !user.member_scope) return null;
  let domains: number[] | null = null;
  if (user.member_scope.domains) {
    const { rows: found } = await client.query<{ id: number }>("SELECT id FROM domains WHERE user_id = $1 AND domain_name = ANY($2)", [rows[0].id, user.member_scope.domains]);
    if (found.length !== user.member_scope.domains.length || !found.length) return null;
    domains = found.map((row) => row.id);
  }
  const scope = memberScopeSchema.safeParse({ areas: user.member_scope.areas, domains });
  return scope.success ? { owner: rows[0].id, scope: scope.data } : null;
}

async function addSubscription(client: PoolClient, userId: number, item: z.infer<typeof subscriptionStateSchema>): Promise<void> {
  const { paused_domains: _paused, events, ...row } = item;
  const columns = Object.keys(row) as Array<keyof typeof row>;
  await client.query(
    `INSERT INTO subscriptions (user_id, ${columns.join(", ")}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")}) ON CONFLICT DO NOTHING`,
    [userId, ...columns.map((key) => (key === "overrides" || key === "effects") && row[key] ? JSON.stringify(row[key]) : row[key])],
  );
  await client.query(
    `INSERT INTO subscription_events (user_id, at, actor, kind, detail)
     SELECT $1, e.at, e.actor, e.kind, e.detail FROM jsonb_to_recordset($2::jsonb) AS e(at timestamptz, actor text, kind text, detail jsonb)`,
    [userId, JSON.stringify(events)],
  );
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
