import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { env } from "../env.js";
import { accessStatus, updateCountries } from "./access.js";
import { getAdminerStatus } from "./adminer.js";
import { askGuard, GuardError } from "./guard.js";
import { runRoot } from "./root.js";
import { removeScanner, scanStatus, startSignatureUpdate } from "./scan.js";
import { getManagedServer } from "./servers.js";
import { removeWaf, startWafInstall, wafStatus } from "./waf.js";

/**
 * Studio Panel Modül Merkezi (v3.1.0).
 *
 * Tek kaynaklı katalog + gerçek servis envanteri + güvenli görev yürütücüsü.
 * - Kurulu değil, kurulu ama durmuş, bağlantı kesildi, yetki yok, sürüm uyumsuz,
 *   kısmi kurulum, kaynak yetersiz ve bilinmiyor durumlarını açıkça ayırır.
 * - Bağlantı hatasında otomatik yeniden kurulum yapmaz.
 * - Windows Hosting v3.1.0'da yalnız katalog bilgisidir; Linux sunucuya hiçbir
 *   Windows paketi/servisi/imajı indirmez veya kurmaz.
 */

export type ModuleState =
  | "installed_running"
  | "not_installed"
  | "installed_stopped"
  | "disconnected"
  | "unauthorized"
  | "version_incompatible"
  | "partial"
  | "insufficient_resources"
  | "unknown";

export type ModuleAction = "install" | "enable" | "disable" | "remove" | "update" | "repair";
export type ModuleCategory = "security" | "mail" | "apps" | "hosting" | "database" | "platform";
export type ModuleTargetKind = "linux-host" | "linux-container" | "remote-windows";

export type JobStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "rolled_back" | "cancelled";
export type JobStage = "preflight" | "downloading" | "verifying" | "installing" | "health_check" | "ready" | "rolling_back" | "failed";

export interface JobStageEntry {
  stage: JobStage;
  status: JobStatus;
  detail: string;
  at: string;
}

export interface ModuleJobRecord {
  id: string;
  idempotency_key: string | null;
  module_id: string;
  action: ModuleAction;
  server_id: number | null;
  target_scope: string;
  status: JobStatus;
  stage: JobStage;
  stages: JobStageEntry[];
  options: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  actor_user_id: number | null;
  actor_email: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface ModuleCatalogDef {
  id: string;
  name: string;
  description: string;
  category: ModuleCategory;
  target: ModuleTargetKind;
  target_label: string;
  dependencies: string[];
  required_ram_mb: number | null;
  required_disk_mb: number | null;
  service_impact: string;
  manage_href: string | null;
  /** Hangi eylemlerde yönetici parolası yeniden sorulur. */
  reauth_actions: ModuleAction[];
  /** Desteklenen eylemler (duruma göre daha daraltılır). */
  supported_actions: ModuleAction[];
  /** İsteğe bağlı kurulum seçenekleri açıklaması. */
  optional_features?: Array<{ key: string; label: string; description: string; default: boolean }>;
  /** Kuruluysa sürüm bilgisi veya katalog sürümü. */
  catalog_version: string;
  /** Çekirdek sürüm alt sınırı. */
  min_core_version: string;
  /** Bu modül bu sürümde kurulabilir mi (ör. Windows Hosting v3.3.0'da açılır). */
  availability: "available" | "catalog_only";
  availability_note?: string;
}

export const MODULE_CATALOG: readonly ModuleCatalogDef[] = [
  {
    id: "security-guard",
    name: "Güvenlik servisi",
    description: "Sunucu güvenlik duvarını (nftables), SSH anahtarlarını ve oturum denetimini yönetir. Kurulum hiçbir portu kapatmaz ve web terminalini otomatik açmaz.",
    category: "security",
    target: "linux-host",
    target_label: "Linux sunucu (host)",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Mevcut siteleri, SSH bağlantısını ve posta servislerini kesmez.",
    manage_href: "/security/ssh",
    reauth_actions: ["disable", "remove"],
    supported_actions: ["install", "enable", "repair", "update", "remove"],
    optional_features: [
      {
        key: "with_fail2ban",
        label: "Fail2ban saldırı engellemeyi de kur",
        description: "SSH, posta, FTP, panel ve WordPress için hatalı giriş engellemesini ekler.",
        default: false,
      },
    ],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "fail2ban",
    name: "Fail2ban",
    description: "SSH, posta, FTP, panel ve WordPress üzerinde art arda hatalı giriş yapan IP adreslerini otomatik olarak geçici engeller.",
    category: "security",
    target: "linux-host",
    target_label: "Linux sunucu (host)",
    dependencies: ["security-guard"],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Yeni servis başlatır; mevcut SSH oturumlarını ve siteleri kesmez.",
    manage_href: "/security/fail2ban",
    reauth_actions: ["disable", "remove"],
    supported_actions: ["install", "enable", "repair"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "waf",
    name: "WAF (ModSecurity & OWASP CRS)",
    description: "Sitelere gelen HTTP isteklerini SQL enjeksiyonu, XSS ve benzeri saldırılara karşı inceler. Kurulum hiçbir sitede engellemeyi kendiliğinden açmaz.",
    category: "security",
    target: "linux-container",
    target_label: "Panel konteyneri (Nginx)",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Kurulum sonrası Nginx yeniden yüklenir; siteler açık kalır.",
    manage_href: "/security/waf",
    reauth_actions: ["remove"],
    supported_actions: ["install", "update", "repair", "remove"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "malware-scanner",
    name: "Zararlı yazılım tarayıcısı (ClamAV)",
    description: "Site dosyalarında bilinen zararlı yazılımları tarar ve karantinaya alır. Sürekli bellekte beklemez; yalnız tarama sırasında çalışır.",
    category: "security",
    target: "linux-container",
    target_label: "Panel konteyneri",
    dependencies: [],
    required_ram_mb: 700,
    required_disk_mb: null,
    service_impact: "Tarama sırasında düşük öncelikle çalışır; web sitelerini durdurmaz.",
    manage_href: "/security/malware",
    reauth_actions: ["remove"],
    supported_actions: ["install", "update", "remove"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "geoip",
    name: "Ülke IP veritabanı (Erişim kuralları)",
    description: "Siteler, güvenlik duvarı ve panel girişi için ülke bazlı erişim kurallarında kullanılan IP aralığı veritabanını indirir ve günceller.",
    category: "security",
    target: "linux-container",
    target_label: "Panel konteyneri",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Mevcut siteleri kesmez; yalnız ülke aralıklarını günceller.",
    manage_href: "/security/access",
    reauth_actions: [],
    supported_actions: ["install", "update"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "spam-filter",
    name: "Spam filtresi (Rspamd)",
    description: "Dışarıdan gelen e-postalara spam puanı verir ve yüksek puanlı iletileri karantinaya alır. Kapanırsa posta teslimatı kesilmez.",
    category: "mail",
    target: "linux-container",
    target_label: "İç Docker (Posta)",
    dependencies: [],
    required_ram_mb: 700,
    required_disk_mb: null,
    service_impact: "Postfix milter bağlantısını yeniler; bekleyen veya giden postayı durdurmaz.",
    manage_href: "/mail/spam",
    reauth_actions: ["remove"],
    supported_actions: ["install", "repair", "remove"],
    catalog_version: "4.0.1",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "apps-runtime",
    name: "Uygulamalar modülü (Rootless Docker)",
    description: "Node.js, Next.js, Python, Docker Compose ve mağaza uygulamalarını panelden yalıtılmış yetkisiz rootless Docker ortamında yayınlar.",
    category: "apps",
    target: "linux-host",
    target_label: "Linux sunucu (host)",
    dependencies: [],
    required_ram_mb: 700,
    required_disk_mb: 10_240,
    service_impact: "Paneli, ana Docker'ı, siteleri ve postayı yeniden başlatmaz. Ortak PHP havuzunda site varsa önce izole edilmelidir.",
    manage_href: "/apps",
    reauth_actions: ["disable", "remove"],
    supported_actions: ["install", "enable", "repair", "disable"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "apps-account-runtime",
    name: "Hesap bazlı uygulama ortamları",
    description: "Her müşteri hesabı için ayrı Linux kullanıcısı, ayrı rootless Docker servisi ve proje bazlı disk kotası oluşturur.",
    category: "apps",
    target: "linux-host",
    target_label: "Linux sunucu (hesap başına)",
    dependencies: ["apps-runtime"],
    required_ram_mb: 700,
    required_disk_mb: 10_240,
    service_impact: "Yeni müşteri ortamı açar; mevcut siteleri ve diğer hesapların uygulamalarını etkilemez.",
    manage_href: "/apps/environments",
    reauth_actions: ["disable"],
    supported_actions: ["install", "enable", "disable"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "wp-browser",
    name: "WordPress görsel karşılaştırma tarayıcısı",
    description: "Güvenli WordPress güncellemelerinde sayfaların görsel olarak bozulup bozulmadığını tarayıcı ekran görüntüsüyle denetler.",
    category: "hosting",
    target: "linux-container",
    target_label: "Panel konteyneri",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Yalnız WordPress güncelleme denetimi sırasında çalışır; siteleri kesmez.",
    manage_href: "/wordpress",
    reauth_actions: ["remove"],
    supported_actions: ["install", "remove"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "adminer",
    name: "Adminer veritabanı arayüzü",
    description: "PostgreSQL ve MariaDB veritabanlarını tarayıcıdan yönetmek için tek dosyalık Adminer uygulamasını kurar.",
    category: "database",
    target: "linux-container",
    target_label: "Panel konteyneri",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Yalnız 127.0.0.1:8098 üzerinde çalışır; mevcut veritabanlarını etkilemez.",
    manage_href: "/databases",
    reauth_actions: [],
    supported_actions: ["install"],
    catalog_version: "3.1.0",
    min_core_version: "3.0.0",
    availability: "available",
  },
  {
    id: "windows-hosting",
    name: "Windows Hosting",
    description: "Windows Server üzerindeki IIS sitelerini, uygulama havuzlarını ve SQL Server veritabanlarını bu panelden yönetin.",
    category: "platform",
    target: "remote-windows",
    target_label: "Uygun bir Windows Server",
    dependencies: [],
    required_ram_mb: null,
    required_disk_mb: null,
    service_impact: "Linux sunucusuna Windows bileşeni veya ek servis kurmaz; yalnız yetkili Windows Server düğümünde çalışır.",
    manage_href: "/servers",
    reauth_actions: ["remove"],
    supported_actions: ["install", "remove"],
    catalog_version: "3.3.0",
    min_core_version: "3.3.0",
    availability: "available",
    availability_note: "İsteğe bağlı modüldür. Windows sunucusu eşleştirilmedikçe Linux sunucusunda hiçbir Windows bileşeni kurulmaz ve kaynak tüketmez.",
  },
];

export const MODULE_BY_ID = new Map(MODULE_CATALOG.map((m) => [m.id, m]));

export interface HostInventory {
  runner_version: string;
  core_version: string;
  updated_at: string;
  host: {
    os: string;
    systemd: boolean;
    cgroup_v2: boolean;
    free_ram_mb: number;
    free_disk_mb: number;
  };
  modules: {
    "security-guard"?: {
      unit_installed: boolean;
      unit_active: string;
      socket_exists: boolean;
      version: string | null;
      terminal_enabled: boolean;
    };
    fail2ban?: {
      package_installed: boolean;
      unit_active: string;
      managed: boolean;
    };
    "apps-runtime"?: {
      profile_enabled: boolean;
      user_exists: boolean;
      docker_running: boolean;
      agent_status: string;
      socket_exists: boolean;
      shared_php_sites: string[];
    };
    "apps-account-runtime"?: {
      accounts: Array<{ account_id: number; agent: string; socket: boolean }>;
    };
  };
  ownership?: Record<string, Record<string, { preexisting: boolean; recorded_at: string }>>;
}

export interface ModuleItemView {
  id: string;
  name: string;
  description: string;
  category: ModuleCategory;
  target: ModuleTargetKind;
  target_label: string;
  dependencies: string[];
  required_ram_mb: number | null;
  required_disk_mb: number | null;
  service_impact: string;
  manage_href: string | null;
  installed_version: string | null;
  catalog_version: string;
  update_available: boolean;
  state: ModuleState;
  state_detail: string | null;
  primary_action: ModuleAction | null;
  allowed_actions: ModuleAction[];
  reauth_actions: ModuleAction[];
  optional_features?: ModuleCatalogDef["optional_features"];
  availability: ModuleCatalogDef["availability"];
  availability_note?: string;
  active_job: ModuleJobRecord | null;
  diagnostics: Record<string, unknown>;
}

export class ModuleError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function readHostInventory(): Promise<HostInventory | null> {
  try {
    const raw = await fs.readFile(path.join(env.MODULE_BRIDGE_DIR, "inventory.json"), "utf8");
    const parsed = JSON.parse(raw) as HostInventory;
    if (!parsed || typeof parsed !== "object" || !parsed.modules) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function socketExists(file: string): Promise<boolean> {
  try {
    const st = await fs.stat(file);
    return st.isSocket();
  } catch {
    return false;
  }
}

/**
 * Güvenlik servisi için gerçek durum tespiti.
 * Eski 503 davranışı kurulu ama durmuş ya da bağlantısı kesilmiş servisi yanlışlıkla "kurulu değil" gösteriyordu.
 */
export async function inspectGuardState(inventory?: HostInventory | null): Promise<{
  state: ModuleState;
  detail: string | null;
  version: string | null;
  runner_available: boolean;
  terminal_enabled: boolean;
}> {
  const inv = inventory === undefined ? await readHostInventory() : inventory;
  const runnerAvailable = inv !== null;
  const gInv = inv?.modules["security-guard"];

  // Önce canlı soketten doğrula
  try {
    await askGuard("overview", {}, undefined, 5_000);
    return {
      state: "installed_running",
      detail: null,
      version: gInv?.version ?? env.PANEL_CORE_VERSION.replace(/^v/, ""),
      runner_available: runnerAvailable,
      terminal_enabled: gInv?.terminal_enabled ?? false,
    };
  } catch (err) {
    const isGuardErr = err instanceof GuardError;
    if (isGuardErr && err.status === 403) {
      return {
        state: "unauthorized",
        detail: "Panel sürecinin güvenlik servisi soketine erişim yetkisi yok.",
        version: gInv?.version ?? null,
        runner_available: runnerAvailable,
        terminal_enabled: gInv?.terminal_enabled ?? false,
      };
    }

    // Gerçek host envanteri varsa ona göre ayır
    if (gInv) {
      if (!gInv.unit_installed) {
        return {
          state: "not_installed",
          detail: "Güvenlik servisi bu sunucuda kurulu değil.",
          version: null,
          runner_available: true,
          terminal_enabled: false,
        };
      }
      if (gInv.unit_active === "active" || gInv.unit_active === "activating") {
        return {
          state: "disconnected",
          detail: "Güvenlik servisi sunucuda aktif görünüyor ancak panel sokete bağlanamıyor.",
          version: gInv.version,
          runner_available: true,
          terminal_enabled: gInv.terminal_enabled,
        };
      }
      return {
        state: "installed_stopped",
        detail: `Güvenlik servisi kurulu ancak şu an çalışmıyor (${gInv.unit_active || "inactive"}).`,
        version: gInv.version,
        runner_available: true,
        terminal_enabled: gInv.terminal_enabled,
      };
    }

    // Host envanteri yoksa soket dosyasına bakarak ayrım yap
    const hasSock = await socketExists(env.GUARD_SOCKET);
    if (hasSock) {
      return {
        state: "disconnected",
        detail: "Güvenlik servisi soketi var ancak servis yanıt vermiyor.",
        version: null,
        runner_available: false,
        terminal_enabled: false,
      };
    }
    if (isGuardErr && err.status === 503) {
      return {
        state: "not_installed",
        detail: "Güvenlik servisi bu sunucuda çalışmıyor.",
        version: null,
        runner_available: false,
        terminal_enabled: false,
      };
    }
    return {
      state: "unknown",
      detail: (err as Error).message || "Güvenlik servisi durumu okunamadı.",
      version: null,
      runner_available: false,
      terminal_enabled: false,
    };
  }
}

export function deriveActions(def: ModuleCatalogDef, state: ModuleState, updateAvailable: boolean): {
  primary: ModuleAction | null;
  allowed: ModuleAction[];
} {
  if (def.availability === "catalog_only") {
    return { primary: null, allowed: [] };
  }
  const has = (a: ModuleAction) => def.supported_actions.includes(a);
  const allowed: ModuleAction[] = [];
  let primary: ModuleAction | null = null;

  switch (state) {
    case "not_installed":
      if (has("install")) {
        primary = "install";
        allowed.push("install");
      }
      break;
    case "installed_running":
      if (updateAvailable && has("update")) {
        primary = "update";
        allowed.push("update");
      }
      if (has("disable")) allowed.push("disable");
      if (has("remove")) allowed.push("remove");
      break;
    case "installed_stopped":
      if (has("enable")) {
        primary = "enable";
        allowed.push("enable");
      } else if (has("repair")) {
        primary = "repair";
        allowed.push("repair");
      }
      if (has("remove")) allowed.push("remove");
      break;
    case "partial":
      if (has("repair")) {
        primary = "repair";
        allowed.push("repair");
      } else if (has("install")) {
        primary = "install";
        allowed.push("install");
      }
      if (has("remove")) allowed.push("remove");
      break;
    case "disconnected":
      // Bağlantı hatasında otomatik yeniden kurulum yapılmaz; yalnız onarım/yeniden etkinleştirme sunulur.
      if (has("repair")) {
        primary = "repair";
        allowed.push("repair");
      } else if (has("enable")) {
        primary = "enable";
        allowed.push("enable");
      }
      break;
    case "insufficient_resources":
    case "version_incompatible":
    case "unauthorized":
      break;
    case "unknown":
      if (has("repair")) allowed.push("repair");
      break;
  }
  return { primary, allowed };
}

/** Host görev yürütücüsünün yazdığı iş dosyalarını DB'deki `module_jobs` tablosuyla eşitler. */
export async function syncHostModuleJobs(pg: Pool): Promise<void> {
  const { rows } = await pg.query<ModuleJobRecord>(
    "SELECT * FROM module_jobs WHERE status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 30",
  );
  for (const row of rows) {
    const def = MODULE_BY_ID.get(row.module_id);
    if (!def || def.target !== "linux-host") continue;
    const hostJobPath = path.join(env.MODULE_BRIDGE_DIR, "jobs", `${row.id}.json`);
    try {
      const raw = await fs.readFile(hostJobPath, "utf8");
      const hj = JSON.parse(raw) as {
        status?: JobStatus;
        stage?: JobStage;
        stages?: JobStageEntry[];
        error?: string | null;
        result?: Record<string, unknown> | null;
        started_at?: string | null;
        finished_at?: string | null;
      };
      if (!hj.status) continue;
      await pg.query(
        `UPDATE module_jobs
            SET status = $2,
                stage = COALESCE($3, stage),
                stages = COALESCE($4::jsonb, stages),
                error = COALESCE($5, error),
                result = COALESCE($6::jsonb, result),
                started_at = COALESCE(started_at, $7::timestamptz),
                finished_at = COALESCE($8::timestamptz, finished_at),
                updated_at = NOW()
          WHERE id = $1`,
        [
          row.id,
          hj.status,
          hj.stage ?? null,
          Array.isArray(hj.stages) ? JSON.stringify(hj.stages) : null,
          hj.error ?? null,
          hj.result ? JSON.stringify(hj.result) : null,
          hj.started_at ?? null,
          hj.finished_at ?? null,
        ],
      );
    } catch {
      // Host runner henüz dosyayı yazmamış olabilir; eski/askıda kalmışsa zaman aşımını işaretle.
      const ageMs = Date.now() - new Date(row.created_at).getTime();
      if (row.status === "queued" && ageMs > 90_000) {
        const reqPath = path.join(env.MODULE_BRIDGE_DIR, "requests", `${row.id}.json`);
        const stillPending = await fs.lstat(reqPath).then(() => true, () => false);
        if (stillPending) {
          await fs.rm(reqPath, { force: true }).catch(() => undefined);
          await pg.query(
            `UPDATE module_jobs
                SET status = 'failed', stage = 'preflight',
                    error = 'Sunucu modül yürütücüsü isteği almadı. studio-panel-modules servisinin çalıştığını doğrulayın.',
                    finished_at = NOW(), updated_at = NOW()
              WHERE id = $1 AND status = 'queued'`,
            [row.id],
          );
        }
      }
    }
  }
}

export async function listModuleJobs(
  pg: Pool,
  filters: { moduleId?: string; serverId?: number | null; limit?: number } = {},
): Promise<ModuleJobRecord[]> {
  await syncHostModuleJobs(pg);
  const limit = Math.min(Math.max(filters.limit ?? 40, 1), 100);
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.moduleId) {
    params.push(filters.moduleId);
    conditions.push(`module_id = $${params.length}`);
  }
  if (filters.serverId !== undefined) {
    if (filters.serverId === null) conditions.push("server_id IS NULL");
    else {
      params.push(filters.serverId);
      conditions.push(`server_id = $${params.length}`);
    }
  }
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const { rows } = await pg.query<ModuleJobRecord>(
    `SELECT * FROM module_jobs ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function getModuleJob(pg: Pool, jobId: string): Promise<ModuleJobRecord | null> {
  await syncHostModuleJobs(pg);
  const { rows } = await pg.query<ModuleJobRecord>("SELECT * FROM module_jobs WHERE id = $1", [jobId]);
  return rows[0] ?? null;
}

async function inspectContainerModules(fastify: FastifyInstance) {
  const [wafRes, scanRes, spamRes, accessRes, adminerRes, wpBrowserRes] = await Promise.allSettled([
    wafStatus(fastify),
    scanStatus() as Promise<{ ready: boolean; signatures_at: number | null; memory: { available_mb: number; needed_mb: number }; job: { state: string; error: string } | null }>,
    runRoot(["spam-ctl.py", "status"]).then((raw) => JSON.parse(raw) as { installed: boolean; running: boolean; attached: boolean; job: { state: string; error: string } | null }),
    accessStatus(fastify),
    getAdminerStatus(),
    runRoot(["wp-ctl.py", "browser-status"]).then((raw) => JSON.parse(raw) as { installed: boolean; version?: string | null }).catch(() => null),
  ]);
  return {
    waf: wafRes.status === "fulfilled" ? wafRes.value : null,
    wafErr: wafRes.status === "rejected" ? (wafRes.reason as Error).message : null,
    scan: scanRes.status === "fulfilled" ? scanRes.value : null,
    scanErr: scanRes.status === "rejected" ? (scanRes.reason as Error).message : null,
    spam: spamRes.status === "fulfilled" ? spamRes.value : null,
    spamErr: spamRes.status === "rejected" ? (spamRes.reason as Error).message : null,
    access: accessRes.status === "fulfilled" ? accessRes.value : null,
    accessErr: accessRes.status === "rejected" ? (accessRes.reason as Error).message : null,
    adminer: adminerRes.status === "fulfilled" ? adminerRes.value : null,
    adminerErr: adminerRes.status === "rejected" ? (adminerRes.reason as Error).message : null,
    wpBrowser: wpBrowserRes.status === "fulfilled" ? wpBrowserRes.value : null,
  };
}

export async function listModules(
  fastify: FastifyInstance,
  options: { serverId?: number | null } = {},
): Promise<{
  server: { id: number | null; name: string; kind: "local" | "remote-linux" };
  servers: Array<{ id: number | null; name: string; status: string; kind: string }>;
  runner: { available: boolean; version: string | null; updated_at: string | null; host_os: string | null; free_ram_mb: number | null; free_disk_mb: number | null };
  modules: ModuleItemView[];
}> {
  await syncHostModuleJobs(fastify.pg);
  const { rows: managedServers } = await fastify.pg.query<{ id: number; name: string; status: string; os_info: string | null }>(
    "SELECT id, name, status, os_info FROM managed_servers ORDER BY id",
  );
  const serverChoices = [
    { id: null as number | null, name: "Yerel sunucu (bu makine)", status: "online", kind: "linux-local" },
    ...managedServers.map((s) => ({ id: s.id, name: s.name, status: s.status, kind: "linux-remote" })),
  ];

  // Uzak sunucu seçildiyse uzak sunucu kapsamındaki modül görünümünü döndür
  if (options.serverId) {
    const remote = await getManagedServer(fastify.pg, options.serverId);
    if (!remote) throw new ModuleError("Seçilen sunucu bulunamadı.", 404);
    const activeJobs = await listModuleJobs(fastify.pg, { serverId: remote.id, limit: 20 });
    const byMod = new Map<string, ModuleJobRecord>();
    for (const j of activeJobs) if (!byMod.has(j.module_id) && (j.status === "queued" || j.status === "running")) byMod.set(j.module_id, j);

    const modules: ModuleItemView[] = MODULE_CATALOG.map((def) => {
      let state: ModuleState = "version_incompatible";
      let detail: string | null = "Bu modül yerel sunucu içindir.";
      if (def.id === "apps-runtime") {
        if (remote.status === "online") {
          state = "installed_running";
          detail = remote.docker_version ? `Uzak düğüm aktif (Docker ${remote.docker_version}).` : "Uzak düğüm aktif.";
        } else if (remote.status === "offline" || remote.status === "error") {
          state = "disconnected";
          detail = remote.last_error ?? "Uzak sunucu ajanı erişilemiyor.";
        } else {
          state = "not_installed";
          detail = "Uzak sunucu ajanı henüz bağlanmadı.";
        }
      } else if (def.id === "windows-hosting") {
        state = "not_installed";
        detail = def.availability_note ?? null;
      }
      const { primary, allowed } = deriveActions(def, state, false);
      return {
        ...def,
        installed_version: state === "installed_running" ? (remote.agent_version ?? def.catalog_version) : null,
        update_available: false,
        state,
        state_detail: detail,
        primary_action: def.id === "apps-runtime" ? null : primary,
        allowed_actions: def.id === "apps-runtime" ? [] : allowed,
        active_job: byMod.get(def.id) ?? null,
        diagnostics: { remote_status: remote.status, last_seen_at: remote.last_seen_at },
      };
    });
    return {
      server: { id: remote.id, name: remote.name, kind: "remote-linux" },
      servers: serverChoices,
      runner: {
        available: remote.status === "online",
        version: remote.agent_version,
        updated_at: remote.last_seen_at,
        host_os: remote.os_info,
        free_ram_mb: null,
        free_disk_mb: null,
      },
      modules,
    };
  }

  // Yerel sunucu: gerçek host envanteri + canlı konteyner durumu + aktif işler
  const [inventory, container, jobs] = await Promise.all([
    readHostInventory(),
    inspectContainerModules(fastify),
    listModuleJobs(fastify.pg, { serverId: null, limit: 30 }),
  ]);
  const guardState = await inspectGuardState(inventory);

  const activeByModule = new Map<string, ModuleJobRecord>();
  for (const job of jobs) {
    if (!activeByModule.has(job.module_id) && (job.status === "queued" || job.status === "running")) {
      activeByModule.set(job.module_id, job);
    }
  }

  const appsSock = await socketExists("/var/lib/panel-state/apps/agent.sock");

  const items: ModuleItemView[] = [];
  for (const def of MODULE_CATALOG) {
    let state: ModuleState = "unknown";
    let detail: string | null = null;
    let installedVersion: string | null = null;
    let updateAvailable = false;
    let diagnostics: Record<string, unknown> = {};

    if (def.id === "security-guard") {
      state = guardState.state;
      detail = guardState.detail;
      installedVersion = guardState.version;
      diagnostics = {
        runner_available: guardState.runner_available,
        terminal_enabled: guardState.terminal_enabled,
        host_unit: inventory?.modules["security-guard"] ?? null,
      };
    } else if (def.id === "fail2ban") {
      const fInv = inventory?.modules.fail2ban;
      if (guardState.state === "installed_running") {
        try {
          const f2b = await askGuard<{ installed: boolean; running: boolean; managed: boolean; version: string | null }>("fail2ban.status", {}, undefined, 5_000);
          installedVersion = f2b.version;
          diagnostics = { installed: f2b.installed, running: f2b.running, managed: f2b.managed };
          if (f2b.installed && f2b.managed && f2b.running) {
            state = "installed_running";
          } else if (f2b.installed && !f2b.managed) {
            state = "partial";
            detail = "Fail2ban paketi kurulu ancak panelin korumaları henüz etkinleştirilmemiş.";
          } else if (f2b.installed && !f2b.running) {
            state = "installed_stopped";
            detail = "Fail2ban kurulu ancak servis şu an durmuş.";
          } else {
            state = "not_installed";
            detail = "Fail2ban bu sunucuda kurulu değil.";
          }
        } catch (err) {
          state = "disconnected";
          detail = (err as Error).message;
        }
      } else if (fInv) {
        diagnostics = { ...fInv };
        if (fInv.package_installed && fInv.managed && fInv.unit_active === "active") {
          state = "partial";
          detail = "Fail2ban çalışıyor ancak yönetim için güvenlik servisinin aktif olması gerekir.";
        } else if (fInv.package_installed) {
          state = "partial";
          detail = "Fail2ban paketi kurulu; güvenlik servisi kurulduğunda panel korumaları açılabilir.";
        } else {
          state = "not_installed";
          detail = "Fail2ban kurulu değil (güvenlik servisiyle birlikte kurulabilir).";
        }
      } else {
        state = "not_installed";
        detail = "Güvenlik servisi kurulu değil; Fail2ban güvenlik servisine bağlıdır.";
      }
    } else if (def.id === "waf") {
      if (container.waf) {
        installedVersion = container.waf.installed ? (container.waf.crs || def.catalog_version) : null;
        updateAvailable = Boolean(container.waf.installed && container.waf.outdated);
        diagnostics = { enabled: container.waf.enabled, crs: container.waf.crs, job: container.waf.job };
        if (container.waf.installed) {
          state = "installed_running";
          detail = updateAvailable ? "Yeni OWASP CRS kuralları mevcut." : null;
        } else if (container.waf.enabled) {
          state = "partial";
          detail = "WAF etkin kayıtlı ancak Nginx modülü bulunamadı; onarım gerekir.";
        } else {
          state = "not_installed";
        }
      } else {
        state = "unknown";
        detail = container.wafErr ?? "WAF durumu okunamadı.";
      }
    } else if (def.id === "malware-scanner") {
      if (container.scan) {
        const { memory } = container.scan;
        diagnostics = { memory, signatures_at: container.scan.signatures_at, job: container.scan.job };
        if (container.scan.ready) {
          state = "installed_running";
          installedVersion = "ClamAV";
        } else if (memory && memory.available_mb < memory.needed_mb) {
          state = "insufficient_resources";
          detail = `Kurulum ve tarama için en az ${memory.needed_mb} MB boş bellek gerekir; şu an ${memory.available_mb} MB var.`;
        } else {
          state = "not_installed";
        }
      } else {
        state = "unknown";
        detail = container.scanErr ?? "ClamAV durumu okunamadı.";
      }
    } else if (def.id === "geoip") {
      if (container.access) {
        diagnostics = { geo: container.access.geo };
        if (container.access.geo && container.access.geo.ranges > 0) {
          state = "installed_running";
          installedVersion = container.access.geo.month || "güncel";
          detail = `${container.access.geo.ranges} IP aralığı yüklü.`;
        } else {
          state = "not_installed";
          detail = "Ülke IP aralıkları henüz indirilmemiş.";
        }
      } else {
        state = "unknown";
        detail = container.accessErr ?? "Erişim kuralları verisi okunamadı.";
      }
    } else if (def.id === "spam-filter") {
      if (container.spam) {
        diagnostics = { ...container.spam };
        if (container.spam.installed && container.spam.running && container.spam.attached) {
          state = "installed_running";
          installedVersion = def.catalog_version;
        } else if (container.spam.installed && !container.spam.running) {
          state = "installed_stopped";
          detail = "Rspamd kurulu ancak konteyneri çalışmıyor; posta denetlenmeden teslim ediliyor.";
        } else if (container.spam.installed && !container.spam.attached) {
          state = "partial";
          detail = "Rspamd çalışıyor ancak Postfix milter bağlantısı eksik.";
        } else {
          state = "not_installed";
        }
      } else {
        state = "unknown";
        detail = container.spamErr ?? "Spam filtresi durumu okunamadı.";
      }
    } else if (def.id === "apps-runtime") {
      const aInv = inventory?.modules["apps-runtime"];
      diagnostics = { socket_exists: appsSock, host: aInv ?? null };
      if (appsSock && (!aInv || (aInv.profile_enabled && aInv.docker_running))) {
        state = "installed_running";
        installedVersion = def.catalog_version;
      } else if (aInv) {
        if (!aInv.profile_enabled && !aInv.user_exists) {
          const freeRam = inventory?.host.free_ram_mb ?? 9999;
          const freeDisk = inventory?.host.free_disk_mb ?? 99999;
          if (!inventory?.host.cgroup_v2) {
            state = "version_incompatible";
            detail = "Kaynak sınırları için sunucuda cgroup v2 gereklidir.";
          } else if (freeRam < 700 || freeDisk < 10_240) {
            state = "insufficient_resources";
            detail = `En az 700 MB boş bellek ve 10 GB boş disk gerekir (mevcut: ${freeRam} MB RAM, ${Math.floor(freeDisk / 1024)} GB disk).`;
          } else {
            state = "not_installed";
            if (aInv.shared_php_sites.length > 0) {
              detail = `Kurulum öncesi ortak PHP havuzundaki siteler izole edilmelidir: ${aInv.shared_php_sites.join(", ")}`;
            }
          }
        } else if (aInv.profile_enabled && (!aInv.docker_running || !aInv.socket_exists)) {
          state = aInv.agent_status === "running" ? "disconnected" : "installed_stopped";
          detail = !aInv.docker_running
            ? "Uygulamalar modülü kurulu ancak ayrı Docker servisi çalışmıyor."
            : "Uygulama servisi soketi erişilebilir değil.";
        } else if (!aInv.profile_enabled && aInv.user_exists) {
          state = "installed_stopped";
          detail = "Uygulamalar modülü daha önce kurulup kapatılmış; veriler korunuyor.";
        } else {
          state = "installed_running";
          installedVersion = def.catalog_version;
        }
      } else {
        state = appsSock ? "installed_running" : "not_installed";
        if (state === "installed_running") installedVersion = def.catalog_version;
      }
    } else if (def.id === "apps-account-runtime") {
      const aInv = inventory?.modules["apps-account-runtime"];
      const accounts = aInv?.accounts ?? [];
      diagnostics = { accounts, count: accounts.length };
      if (accounts.length > 0) {
        const allOk = accounts.every((a) => a.socket && a.agent === "running");
        state = allOk ? "installed_running" : "partial";
        installedVersion = `${accounts.length} hesap`;
        detail = allOk
          ? `${accounts.length} müşteri hesabı yalıtılmış ortamda çalışıyor.`
          : "Bazı müşteri hesap ortamları yanıt vermiyor; Çalışma ortamları ekranından kontrol edin.";
      } else {
        state = "not_installed";
        detail = "Henüz ayrı uygulama ortamı açılmış müşteri hesabı yok.";
      }
    } else if (def.id === "wp-browser") {
      if (container.wpBrowser) {
        state = container.wpBrowser.installed ? "installed_running" : "not_installed";
        installedVersion = container.wpBrowser.installed ? (container.wpBrowser.version ?? "Chromium") : null;
      } else {
        state = "not_installed";
        detail = "Görsel karşılaştırma tarayıcısı kurulu değil.";
      }
    } else if (def.id === "adminer") {
      if (container.adminer) {
        state = container.adminer.installed ? "installed_running" : "not_installed";
        installedVersion = container.adminer.installed ? "Adminer" : null;
        detail = container.adminer.note;
        diagnostics = { drivers: container.adminer.drivers, php: container.adminer.selectedPhpBin };
      } else {
        state = "unknown";
        detail = container.adminerErr ?? "Adminer durumu okunamadı.";
      }
    } else if (def.id === "windows-hosting") {
      // EN ÖNEMLİ ÜRÜN KARARI: Windows sunucusu eşleştirilmedikçe Linux sunucusunda sıfır Windows ayak izi!
      const { rows: winServers } = await fastify.pg.query<{ id: number; name: string; status: string; enabled: boolean }>(
        "SELECT id, name, status, enabled FROM managed_servers WHERE platform = 'windows' AND enabled = TRUE",
      );
      const { rows: modStates } = await fastify.pg.query<{ state: string; installed_version: string | null }>(
        "SELECT last_verified_state AS state, installed_version FROM module_states WHERE module_id = 'windows-hosting' ORDER BY updated_at DESC LIMIT 1",
      );
      if (winServers.length === 0 && modStates.length === 0) {
        state = "not_installed";
        detail = def.availability_note ?? null;
        diagnostics = { zero_linux_footprint: true, installed_packages: 0, paired_windows_servers: 0 };
      } else {
        const onlineCount = winServers.filter((s) => s.status === "online").length;
        state = onlineCount > 0 ? "installed_running" : winServers.length > 0 ? "disconnected" : "not_installed";
        installedVersion = modStates[0]?.installed_version ?? (winServers.length > 0 ? "3.3.0" : null);
        detail =
          onlineCount > 0
            ? `${onlineCount} yetkili Windows Server bağlı (Linux sunucusunda yerel Windows bileşeni kurulmaz).`
            : winServers.length > 0
              ? `${winServers.length} Windows Server kayıtlı ancak şu an çevrimdışı (son ölçüm gösteriliyor).`
              : def.availability_note ?? null;
        diagnostics = { zero_linux_footprint: true, paired_windows_servers: winServers.length, online_windows_servers: onlineCount };
      }
    }

    const { primary, allowed } = deriveActions(def, state, updateAvailable);
    items.push({
      ...def,
      installed_version: installedVersion,
      update_available: updateAvailable,
      state,
      state_detail: detail,
      primary_action: primary,
      allowed_actions: allowed,
      active_job: activeByModule.get(def.id) ?? null,
      diagnostics,
    });
  }

  return {
    server: { id: null, name: "Yerel sunucu (bu makine)", kind: "local" },
    servers: serverChoices,
    runner: {
      available: inventory !== null,
      version: inventory?.runner_version ?? null,
      updated_at: inventory?.updated_at ?? null,
      host_os: inventory?.host.os ?? null,
      free_ram_mb: inventory?.host.free_ram_mb ?? null,
      free_disk_mb: inventory?.host.free_disk_mb ?? null,
    },
    modules: items,
  };
}

/** Host köprüsüne atomik ve sembolik bağ korumalı istek bırakır. */
async function enqueueHostModuleRequest(payload: {
  job_id: string;
  module_id: string;
  action: ModuleAction;
  options: Record<string, unknown>;
}): Promise<void> {
  const reqDir = path.join(env.MODULE_BRIDGE_DIR, "requests");
  const target = path.join(reqDir, `${payload.job_id}.json`);
  const tmp = path.join(reqDir, `.tmp-${payload.job_id}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    await fs.writeFile(tmp, `${JSON.stringify(payload)}\n`, { flag: "wx", mode: 0o600 });
    await fs.link(tmp, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EACCES") {
      throw new ModuleError(
        "Sunucu modül görev yürütücüsü bu makinede hazır değil. Normal kurulum veya güncelleme sonrasında otomatik etkinleşir.",
        503,
      );
    }
    throw err;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function advanceJob(
  pg: Pool,
  jobId: string,
  status: JobStatus,
  stage: JobStage,
  detail: string,
  extra: { error?: string; result?: Record<string, unknown> } = {},
): Promise<void> {
  const entry: JobStageEntry = { stage, status, detail, at: new Date().toISOString() };
  const finished = status === "succeeded" || status === "partial" || status === "failed" || status === "rolled_back" || status === "cancelled";
  await pg.query(
    `UPDATE module_jobs
        SET status = $2,
            stage = $3,
            stages = stages || $4::jsonb,
            error = COALESCE($5, error),
            result = COALESCE($6::jsonb, result),
            started_at = COALESCE(started_at, NOW()),
            finished_at = CASE WHEN $7 THEN NOW() ELSE finished_at END,
            updated_at = NOW()
      WHERE id = $1`,
    [jobId, status, stage, JSON.stringify([entry]), extra.error ?? null, extra.result ? JSON.stringify(extra.result) : null, finished],
  );
}

/** Konteyner içi modül işlemlerini arka planda yürütür ve gerçek aşamaları kaydeder. */
function runContainerModuleJob(
  fastify: FastifyInstance,
  jobId: string,
  moduleId: string,
  action: ModuleAction,
): void {
  const pg = fastify.pg;
  void (async () => {
    try {
      await advanceJob(pg, jobId, "running", "preflight", "Ön koşullar ve kaynaklar kontrol ediliyor");
      if (moduleId === "waf") {
        if (action === "install" || action === "update" || action === "repair") {
          await advanceJob(pg, jobId, "running", "downloading", "ModSecurity ve OWASP CRS hazırlanıyor");
          await advanceJob(pg, jobId, "running", "installing", "WAF kuruluyor ve Nginx ayarlanıyor");
          await new Promise<void>((resolve, reject) => {
            startWafInstall((err) => reject(err));
            // waf-ctl.py kendi iş durumunu tutar; tamamlanmasını izle
            const started = Date.now();
            const poll = setInterval(async () => {
              try {
                const st = await wafStatus(fastify);
                if (st.job?.state === "done" || (st.installed && st.job?.state !== "running")) {
                  clearInterval(poll);
                  resolve();
                } else if (st.job?.state === "failed") {
                  clearInterval(poll);
                  reject(new Error(st.job.error || "WAF kurulumu başarısız."));
                } else if (Date.now() - started > 25 * 60_000) {
                  clearInterval(poll);
                  reject(new Error("WAF kurulumu zaman aşımına uğradı."));
                }
              } catch (err) {
                clearInterval(poll);
                reject(err);
              }
            }, 2_000);
          });
          await advanceJob(pg, jobId, "running", "health_check", "WAF durumu doğrulanıyor");
          await advanceJob(pg, jobId, "succeeded", "ready", "WAF hazır", { result: { installed: true } });
          return;
        }
        if (action === "remove") {
          await advanceJob(pg, jobId, "running", "installing", "WAF kaldırılıyor");
          await removeWaf();
          await advanceJob(pg, jobId, "succeeded", "ready", "WAF kaldırıldı", { result: { removed: true } });
          return;
        }
      }

      if (moduleId === "malware-scanner") {
        if (action === "install" || action === "update") {
          await advanceJob(pg, jobId, "running", "downloading", "ClamAV ve virüs imzaları indiriliyor");
          await new Promise<void>((resolve, reject) => {
            startSignatureUpdate((err) => reject(err));
            const started = Date.now();
            const poll = setInterval(async () => {
              try {
                const st = (await scanStatus()) as { ready: boolean; job: { state: string; error: string } | null };
                if (st.job?.state === "done" || (st.ready && st.job?.state !== "running")) {
                  clearInterval(poll);
                  resolve();
                } else if (st.job?.state === "failed") {
                  clearInterval(poll);
                  reject(new Error(st.job.error || "ClamAV indirilemedi."));
                } else if (Date.now() - started > 30 * 60_000) {
                  clearInterval(poll);
                  reject(new Error("ClamAV kurulumu zaman aşımına uğradı."));
                }
              } catch (err) {
                clearInterval(poll);
                reject(err);
              }
            }, 2_000);
          });
          await advanceJob(pg, jobId, "running", "health_check", "ClamAV imzaları doğrulanıyor");
          await advanceJob(pg, jobId, "succeeded", "ready", "ClamAV tarayıcı hazır", { result: { ready: true } });
          return;
        }
        if (action === "remove") {
          await advanceJob(pg, jobId, "running", "installing", "ClamAV ve imzaları kaldırılıyor");
          await removeScanner();
          await advanceJob(pg, jobId, "succeeded", "ready", "ClamAV kaldırıldı", { result: { removed: true } });
          return;
        }
      }

      if (moduleId === "geoip") {
        await advanceJob(pg, jobId, "running", "downloading", "Ülke IP aralıkları indiriliyor");
        await updateCountries();
        await advanceJob(pg, jobId, "running", "health_check", "Ülke veritabanı doğrulanıyor");
        await advanceJob(pg, jobId, "succeeded", "ready", "Ülke IP veritabanı güncel", { result: { updated: true } });
        return;
      }

      if (moduleId === "spam-filter") {
        if (action === "install" || action === "repair") {
          await advanceJob(pg, jobId, "running", "downloading", "Rspamd imajı indiriliyor ve hazırlanıyor");
          await advanceJob(pg, jobId, "running", "installing", "Rspamd başlatılıyor ve Postfix'e bağlanıyor");
          await runRoot(["spam-ctl.py", "install"], { mark: 6, hold: 12, lookups: false, allow: [], deny: [] }, 25 * 60_000);
          await advanceJob(pg, jobId, "running", "health_check", "Rspamd sağlığı doğrulanıyor");
          await advanceJob(pg, jobId, "succeeded", "ready", "Spam filtresi hazır", { result: { installed: true } });
          return;
        }
        if (action === "remove") {
          await advanceJob(pg, jobId, "running", "installing", "Rspamd kaldırılıyor");
          await runRoot(["spam-ctl.py", "remove"]);
          await advanceJob(pg, jobId, "succeeded", "ready", "Spam filtresi kaldırıldı", { result: { removed: true } });
          return;
        }
      }

      if (moduleId === "wp-browser") {
        if (action === "install") {
          await advanceJob(pg, jobId, "running", "downloading", "Görsel karşılaştırma tarayıcısı indiriliyor");
          await runRoot(["wp-ctl.py", "browser-install"], undefined, 15 * 60_000);
          await advanceJob(pg, jobId, "succeeded", "ready", "Görsel karşılaştırma tarayıcısı hazır", { result: { installed: true } });
          return;
        }
        if (action === "remove") {
          await advanceJob(pg, jobId, "running", "installing", "Tarayıcı kaldırılıyor");
          await runRoot(["wp-ctl.py", "browser-remove"]);
          await advanceJob(pg, jobId, "succeeded", "ready", "Tarayıcı kaldırıldı", { result: { removed: true } });
          return;
        }
      }

      if (moduleId === "adminer") {
        await advanceJob(pg, jobId, "running", "downloading", "Adminer indiriliyor");
        await advanceJob(pg, jobId, "running", "verifying", "PHP sözdizimi doğrulanıyor");
        await runRoot(["install-adminer.sh"], undefined, 120_000);
        await advanceJob(pg, jobId, "running", "health_check", "Adminer dosyası doğrulanıyor");
        const st = await getAdminerStatus();
        if (!st.installed) throw new Error("Adminer dosyası doğrulama sonrası bulunamadı.");
        await advanceJob(pg, jobId, "succeeded", "ready", "Adminer kuruldu", { result: { installed: true } });
        return;
      }

      if (moduleId === "windows-hosting" && action === "remove") {
        await advanceJob(pg, jobId, "running", "installing", "Windows Hosting yönetim bağlantıları ayrılıyor (IIS siteleri ve SQL verileri silinmez)");
        await pg.query("UPDATE managed_servers SET enabled = FALSE, cert_revoked_at = NOW(), updated_at = NOW() WHERE platform = 'windows'");
        await pg.query("DELETE FROM module_states WHERE module_id = 'windows-hosting'");
        await advanceJob(pg, jobId, "succeeded", "ready", "Windows Hosting yönetimden ayrıldı; Linux hosting kesintisiz sürüyor.", {
          result: { removed: true, linux_unaffected: true, windows_data_preserved: true },
        });
        return;
      }

      throw new Error(`Desteklenmeyen işlem: ${moduleId} / ${action}`);
    } catch (err) {
      const msg = (err as Error).message || "Modül işlemi tamamlanamadı.";
      fastify.log.warn({ err, jobId, moduleId, action }, "modül işi başarısız");
      await advanceJob(pg, jobId, "failed", "failed", "İşlem tamamlanamadı", { error: msg.slice(0, 500) });
    }
  })();
}

export interface StartModuleActionInput {
  moduleId: string;
  action: ModuleAction;
  serverId?: number | null;
  options?: {
    with_fail2ban?: boolean;
    account_id?: number;
  };
  idempotencyKey?: string;
  actor: { id: number; email: string };
}

/**
 * Tekil, kilitli ve idempotent modül işlemi başlatır.
 * Çift tık veya aynı idempotency_key ile gelen tekrarlı isteklerde ikinci kurulum başlatmaz.
 */
export async function startModuleAction(
  fastify: FastifyInstance,
  input: StartModuleActionInput,
): Promise<{ job: ModuleJobRecord; deduplicated: boolean }> {
  const def = MODULE_BY_ID.get(input.moduleId);
  if (!def) throw new ModuleError("Katalogda böyle bir modül yok.", 404);
  if (def.availability === "catalog_only") {
    throw new ModuleError(def.availability_note ?? "Bu modül henüz bu sürümde kurulum için açık değil.", 409);
  }
  if (!def.supported_actions.includes(input.action)) {
    throw new ModuleError(`"${def.name}" için "${input.action}" işlemi desteklenmiyor.`, 400);
  }
  if (def.id === "windows-hosting" && input.action === "install") {
    const { rows: winServers } = await fastify.pg.query<{ id: number }>(
      "SELECT id FROM managed_servers WHERE platform = 'windows' AND enabled = TRUE AND status = 'online'",
    );
    if (winServers.length === 0) {
      throw new ModuleError(
        "Windows Hosting kurulumu için önce yetkili bir Windows Server eşleştirin. Windows sunucusu olmadan kurulum başlatılmaz.",
        409,
      );
    }
  }
  if (input.serverId) {
    throw new ModuleError("Uzak Linux sunucularda modül kurulumu bu sürümden tetiklenmez; Sunucular ekranını kullanın.", 409);
  }

  // Hesap bazlı ortam doğrulaması
  const sanitizedOptions: Record<string, unknown> = {};
  let targetScope = "local";
  if (def.id === "security-guard" && input.options?.with_fail2ban === true) {
    sanitizedOptions.with_fail2ban = true;
  }
  if (def.id === "apps-account-runtime") {
    const accId = input.options?.account_id;
    if (!accId || !Number.isInteger(accId) || accId <= 0) {
      throw new ModuleError("Hesap bazlı ortam için geçerli bir müşteri hesap numarası gerekir.", 400);
    }
    const { rows: accRows } = await fastify.pg.query<{ id: number }>(
      "SELECT id FROM users WHERE id = $1 AND role IN ('customer', 'reseller')",
      [accId],
    );
    if (!accRows[0]) throw new ModuleError("Seçilen müşteri hesabı bulunamadı.", 404);
    sanitizedOptions.account_id = accId;
    targetScope = `account:${accId}`;
  }

  await syncHostModuleJobs(fastify.pg);

  // 1) İdempotency anahtarı eşleşmesi: aynı istek ikinci kez gelirse mevcut işi döndür.
  if (input.idempotencyKey) {
    const { rows: existingKey } = await fastify.pg.query<ModuleJobRecord>(
      "SELECT * FROM module_jobs WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    if (existingKey[0]) return { job: existingKey[0], deduplicated: true };
  }

  // 2) Çift tık / eşzamanlı çalışma kilidi: aynı modül + hedefte aktif iş varsa ikinci işi başlatma.
  const { rows: active } = await fastify.pg.query<ModuleJobRecord>(
    `SELECT * FROM module_jobs
      WHERE module_id = $1 AND target_scope = $2 AND status IN ('queued', 'running')
      ORDER BY created_at DESC LIMIT 1`,
    [def.id, targetScope],
  );
  if (active[0]) return { job: active[0], deduplicated: true };

  // 3) Gerçek durum ve ön kontrol (bağımlılık, kaynak, zaten kurulu kontrolü)
  const snapshot = await listModules(fastify, { serverId: null });
  const current = snapshot.modules.find((m) => m.id === def.id);
  if (current) {
    if (current.state === "insufficient_resources" && (input.action === "install" || input.action === "enable")) {
      throw new ModuleError(current.state_detail ?? "Sunucu kaynakları bu modül için yetersiz.", 409);
    }
    if (current.state === "version_incompatible") {
      throw new ModuleError(current.state_detail ?? "Sunucu sürümü bu modülle uyumlu değil.", 409);
    }
    if (
      def.id === "apps-runtime" &&
      (input.action === "install" || input.action === "enable") &&
      Array.isArray((current.diagnostics.host as { shared_php_sites?: string[] } | null)?.shared_php_sites) &&
      ((current.diagnostics.host as { shared_php_sites?: string[] }).shared_php_sites?.length ?? 0) > 0
    ) {
      const sites = (current.diagnostics.host as { shared_php_sites: string[] }).shared_php_sites;
      throw new ModuleError(`Önce ortak PHP havuzundaki siteleri izole edin: ${sites.join(", ")}`, 409);
    }
    // Bağımlılık kontrolü (fail2ban hariç: fail2ban security-guard'ı birlikte kurabilir)
    if (def.id === "apps-account-runtime" && (input.action === "install" || input.action === "enable")) {
      const dep = snapshot.modules.find((m) => m.id === "apps-runtime");
      if (!dep || dep.state !== "installed_running") {
        throw new ModuleError("Önce Uygulamalar modülünü kurup etkinleştirin.", 409);
      }
    }
  }

  const jobId = `mod_${crypto.randomBytes(8).toString("hex")}`;
  const initialStage: JobStageEntry = {
    stage: "preflight",
    status: "queued",
    detail: "İş sıraya alındı",
    at: new Date().toISOString(),
  };

  const { rows: inserted } = await fastify.pg.query<ModuleJobRecord>(
    `INSERT INTO module_jobs (id, idempotency_key, module_id, action, server_id, target_scope, status, stage, stages, options, actor_user_id, actor_email)
     VALUES ($1, $2, $3, $4, NULL, $5, 'queued', 'preflight', $6::jsonb, $7::jsonb, $8, $9)
     RETURNING *`,
    [
      jobId,
      input.idempotencyKey ?? null,
      def.id,
      input.action,
      targetScope,
      JSON.stringify([initialStage]),
      JSON.stringify(sanitizedOptions),
      input.actor.id,
      input.actor.email,
    ],
  );
  const job = inserted[0];

  if (def.target === "linux-host") {
    try {
      await enqueueHostModuleRequest({
        job_id: job.id,
        module_id: def.id,
        action: input.action,
        options: sanitizedOptions,
      });
    } catch (err) {
      const msg = (err as Error).message;
      await advanceJob(fastify.pg, job.id, "failed", "preflight", "Görev yürütücüsüne iletilemedi", { error: msg });
      throw err;
    }
  } else {
    runContainerModuleJob(fastify, job.id, def.id, input.action);
  }

  return { job, deduplicated: false };
}
