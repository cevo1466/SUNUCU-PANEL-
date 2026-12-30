import crypto from "node:crypto";
import https from "node:https";
import net from "node:net";
import type { Pool } from "pg";
import { AppsAgentError } from "./apps-agent.js";
import { generateServerCertBundle, sealSecret, type ManagedServerRow } from "./servers.js";
import { secretBox } from "./secret-box.js";

const box = secretBox("panel-secret.key");
const openSecret = (value: string) => box.decrypt(value);

/**
 * Resmî Microsoft SQL Server Express sürüm sınırları (learn.microsoft.com).
 * Üretime asla Developer veya Evaluation sürümü kendiliğinden kurulmaz.
 */
export const MSSQL_EXPRESS_LIMITS = {
  "2022": {
    edition: "SQL Server 2022 Express",
    max_db_size_gb: 10,
    max_buffer_pool_mb: 1410,
    max_compute: "1 soket veya 4 çekirdek (hangisi küçükse)",
    license_note: "Ücretsiz üretim kullanımına uygundur; Microsoft SQL Server Express lisans koşullarına tabidir.",
  },
  "2025": {
    edition: "SQL Server 2025 Express",
    max_db_size_gb: 50,
    max_buffer_pool_mb: 1410,
    max_compute: "1 soket veya 4 çekirdek (hangisi küçükse)",
    license_note: "Ücretsiz üretim kullanımına uygundur; Microsoft SQL Server Express lisans koşullarına tabidir.",
  },
} as const;

export interface WindowsCapabilities {
  iis_static?: boolean;
  aspnet_core_bundle?: boolean;
  aspnet_framework_4x?: boolean;
  classic_asp?: boolean;
  url_rewrite?: boolean;
  mssql_present?: boolean;
}

export interface WindowsCompatibilityReport {
  os_caption?: string;
  os_version?: string;
  os_build?: string;
  cpu_cores?: number;
  memory_total_bytes?: number;
  memory_free_bytes?: number;
  disk_c_free_bytes?: number;
  disk_c_total_bytes?: number;
  iis_installed?: boolean;
  iis_running?: boolean;
  port_80_free?: boolean;
  port_443_free?: boolean;
  existing_sites?: string[];
  existing_app_pools?: string[];
  capabilities?: WindowsCapabilities;
  sql_services?: Array<{ name: string; status: string }>;
  certificates?: Array<{ subject: string; thumbprint: string; not_after: string }>;
  pending_reboot?: boolean;
}

export class WindowsHostingError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Windows Hosting modülü gerçekten kurulup etkinleştirilmiş mi?
 * Temiz Linux kurulumunda ve v3.0.0–v3.2.0 yükseltmesinde her zaman false döner;
 * hiçbir arka plan sorgusu, servis veya indirme tetiklemez.
 */
export async function windowsModuleEnabled(pg: Pool): Promise<boolean> {
  const { rows } = await pg.query<{ enabled: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM module_states WHERE module_id = 'windows-hosting' AND last_verified_state IN ('installed_running', 'partial'))
       OR EXISTS (SELECT 1 FROM managed_servers WHERE platform = 'windows' AND enabled = TRUE AND status <> 'pending')
     ) AS enabled`,
  );
  return Boolean(rows[0]?.enabled);
}

export function hashPairingCode(code: string): string {
  return crypto.createHash("sha256").update(code.trim()).digest("hex");
}

/**
 * Tek kullanımlık, kısa süreli (15 dk) ve hedefe bağlı Windows eşleştirme kaydı oluşturur.
 * Kalıcı Windows yönetici parolası asla istenmez ve saklanmaz.
 */
export async function createWindowsPairing(
  pg: Pool,
  input: { name: string; slug: string; host: string; port: number; public_ip: string | null; notes: string | null },
): Promise<{ server: ManagedServerRow; pairing_code: string; expires_at: string }> {
  const bundle = await generateServerCertBundle(input.host, input.slug);
  const pairingCode = `spw_${crypto.randomBytes(24).toString("base64url")}`;
  const pairingHash = hashPairingCode(pairingCode);
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

  const { rows } = await pg.query<ManagedServerRow>(
    `INSERT INTO managed_servers
       (name, slug, host, port, notes, token_encrypted, ca_cert_pem, client_cert_pem, client_key_encrypted,
        agent_cert_pem, agent_key_encrypted, public_ip, platform, pairing_token_hash, pairing_expires_at, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'windows', $13, $14, 'pending')
     RETURNING *`,
    [
      input.name,
      input.slug,
      input.host,
      input.port,
      input.notes,
      sealSecret(bundle.token),
      bundle.caCertPem,
      bundle.clientCertPem,
      sealSecret(bundle.clientKeyPem),
      bundle.agentCertPem,
      sealSecret(bundle.agentKeyPem),
      input.public_ip,
      pairingHash,
      expiresAt,
    ],
  );
  return { server: rows[0], pairing_code: pairingCode, expires_at: expiresAt };
}

/** Tek kullanımlık eşleştirme kodunu tüketir ve Windows ajanına mTLS sertifika demetini tek sefer verir. */
export async function completeWindowsPairing(
  pg: Pool,
  pairingCode: string,
  machineName?: string,
  listenPort?: number,
): Promise<{
  server_id: number;
  ca_cert_pem: string;
  agent_cert_pem: string;
  agent_key_pem: string;
  token: string;
}> {
  const hash = hashPairingCode(pairingCode);
  const { rows } = await pg.query<ManagedServerRow>(
    `UPDATE managed_servers
        SET pairing_used_at = NOW(),
            pairing_token_hash = NULL,
            status = 'online',
            os_info = COALESCE($2, os_info),
            port = COALESCE($3, port),
            last_seen_at = NOW(),
            updated_at = NOW()
      WHERE platform = 'windows'
        AND pairing_token_hash = $1
        AND pairing_used_at IS NULL
        AND pairing_expires_at > NOW()
      RETURNING *`,
    [hash, machineName ? `Windows Server (${machineName})` : null, listenPort ?? null],
  );
  const row = rows[0];
  if (!row) {
    throw new WindowsHostingError(401, "Eşleştirme kodu geçersiz, süresi dolmuş veya daha önce kullanılmış.");
  }
  await pg.query(
    `INSERT INTO module_states (module_id, target_key, server_id, last_verified_state, installed_version, last_checked_at, updated_at)
     VALUES ('windows-hosting', 'windows-' || $1::text, $1, 'installed_running', '3.3.0', NOW(), NOW())
     ON CONFLICT (module_id, target_key) DO UPDATE
       SET last_verified_state = 'installed_running', installed_version = '3.3.0', last_checked_at = NOW(), updated_at = NOW()`,
    [row.id],
  );
  return {
    server_id: row.id,
    ca_cert_pem: row.ca_cert_pem,
    agent_cert_pem: row.agent_cert_pem,
    agent_key_pem: openSecret(row.agent_key_encrypted),
    token: openSecret(row.token_encrypted),
  };
}

/**
 * Windows ajanına mTLS + Bearer + X-SP-Timestamp replay korumalı istek gönderir.
 * Linux'a özgü Docker/Nginx/systemd yolları bu kanaldan asla gönderilmez.
 */
export function callWindowsAgent<T>(
  server: Pick<ManagedServerRow, "name" | "host" | "port" | "ca_cert_pem" | "client_cert_pem" | "client_key_encrypted" | "token_encrypted" | "platform">,
  method: "GET" | "POST" | "PUT" | "DELETE",
  reqPath: string,
  body?: unknown,
  timeoutMs = 30_000,
): Promise<T> {
  if (server.platform !== "windows") {
    return Promise.reject(new WindowsHostingError(400, "Bu sunucu bir Windows hedefi değil."));
  }
  if (!reqPath.startsWith("/windows/")) {
    return Promise.reject(new WindowsHostingError(400, "Yalnız izin listeli Windows ajan uçlarına istek gönderilebilir."));
  }
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const token = openSecret(server.token_encrypted);
  const clientKey = openSecret(server.client_key_encrypted);
  const ts = String(Math.floor(Date.now() / 1000));

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: server.host,
        port: server.port,
        method,
        path: `/v1${reqPath}`,
        ca: server.ca_cert_pem,
        cert: server.client_cert_pem,
        key: clientKey,
        rejectUnauthorized: true,
        ...(net.isIP(server.host) === 0 ? { servername: server.host } : {}),
        headers: {
          authorization: `Bearer ${token}`,
          "x-sp-timestamp": ts,
          ...(payload && { "content-type": "application/json", "content-length": payload.length }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 8 * 1024 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          const status = res.statusCode ?? 500;
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            /* */
          }
          if (status < 400 && parsed !== null) return resolve(parsed as T);
          const msg = (parsed as { error?: string } | null)?.error ?? `Windows ajanı hata döndürdü (${status}).`;
          reject(new AppsAgentError(status < 400 ? 502 : status, msg));
        });
      },
    );
    const timer = setTimeout(() => req.destroy(new Error("zaman aşımı")), timeoutMs);
    req.on("close", () => clearTimeout(timer));
    req.on("error", (err) => reject(new AppsAgentError(503, `Windows sunucusuna (${server.name}) ulaşılamadı: ${err.message}`)));
    req.end(payload);
  });
}

/**
 * IIS ve Windows Hosting hata kodlarını tek başına kesin neden saymadan gerçek kanıtlarla ayrıştırır.
 * Kapsam: W3SVC, Application Pool, HTTP 500.19, 500.30, 500.31, 502.5, 503, eksik .NET runtime,
 * hatalı web.config, NTFS izin sorunları, MSSQL bağlantı sorunları, SSL binding sorunları.
 */
export function interpretIisFailure(input: {
  http_status: number | null;
  substatus?: number | null;
  web_config_valid: boolean;
  web_config_error?: string | null;
  app_pool_running: boolean;
  ancm_v2_installed: boolean;
  aspnet_fx4_installed: boolean;
  site_kind: string;
  iis_running?: boolean | null;
  ntfs_ok?: boolean | null;
  ntfs_error?: string | null;
  mssql_ok?: boolean | null;
  mssql_error?: string | null;
  ssl_binding_ok?: boolean | null;
  ssl_binding_error?: string | null;
  agent_reachable?: boolean | null;
  agent_error?: string | null;
}): { code: string; title: string; certain: boolean; detail: string; action: string } | null {
  if (input.agent_reachable === false) {
    return {
      code: "iis:agent-unreachable",
      title: "Windows sunucu ajanına ulaşılamıyor",
      certain: false,
      detail: input.agent_error ?? "Windows Server ajanı yanıt vermedi; IIS ve site durumu doğrulanamadı.",
      action: "Sunucular ekranından Windows sunucusunun ağ bağlantısını ve StudioPanelWindowsAgent servisini kontrol edin.",
    };
  }
  if (input.iis_running === false) {
    return {
      code: "iis:service-stopped",
      title: "IIS servisi (W3SVC) çalışmıyor",
      certain: true,
      detail: "Hedef Windows sunucusunda World Wide Web Publishing Service (W3SVC) durmuş görünüyor.",
      action: "Windows sunucusunda IIS (W3SVC) servisini başlatın ve Olay Günlüğü (System) kayıtlarını inceleyin.",
    };
  }
  if (!input.web_config_valid) {
    return {
      code: "iis:500.19",
      title: "web.config yapılandırması geçersiz (IIS 500.19 kanıtlandı)",
      certain: true,
      detail: input.web_config_error ?? "web.config XML doğrulamasından geçemedi.",
      action: "web.config sözdizimini düzeltin veya son sağlam IIS yapılandırma yedeğine dönün.",
    };
  }
  if (input.ntfs_ok === false) {
    return {
      code: "iis:ntfs-permissions",
      title: "NTFS dosya izinleri site kimliğiyle uyumsuz",
      certain: true,
      detail: input.ntfs_error ?? "Application Pool kimliği site kök klasörünü okuyamıyor.",
      action: "Site dizininde IIS AppPool kimliği için okuma/çalıştırma NTFS izinlerini yeniden uygulayın.",
    };
  }
  if (!input.app_pool_running) {
    return {
      code: "iis:503",
      title: "Application Pool durmuş (IIS 503 kanıtlandı)",
      certain: true,
      detail: "Siteye ait IIS uygulama havuzu çalışmıyor; üst üste çökme nedeniyle Rapid-Fail Protection tetiklenmiş olabilir.",
      action: "Havuz kimliği ve uygulama günlüğünü inceleyip yalnızca bu uygulamanın havuzunu yeniden başlatın.",
    };
  }
  if (input.site_kind === "aspnet_core" && !input.ancm_v2_installed) {
    return {
      code: "iis:500.31",
      title: "ASP.NET Core Hosting Bundle eksik (IIS 500.31 kanıtlandı)",
      certain: true,
      detail: "AspNetCoreModuleV2 (aspnetcorev2.dll) hedef Windows sunucuda bulunamadı.",
      action: "Modül Merkezi üzerinden yalnızca bu hedef sunucuya ASP.NET Core Hosting Bundle ekleyin.",
    };
  }
  if (input.site_kind === "aspnet_framework" && !input.aspnet_fx4_installed) {
    return {
      code: "iis:handler-missing",
      title: ".NET Framework 4.x IIS işleyicisi eksik",
      certain: true,
      detail: "aspnet_isapi.dll kurulu değil; kaynak dosyaların düz metin sızması önlendi.",
      action: "Hedef Windows sunucuda ASP.NET Framework 4.x bileşenini etkinleştirin.",
    };
  }
  if (input.ssl_binding_ok === false) {
    return {
      code: "iis:ssl-binding",
      title: "IIS SSL binding veya sertifika bağlantısı hatalı",
      certain: true,
      detail: input.ssl_binding_error ?? "HTTPS binding için geçerli bir sertifika eşleşmesi bulunamadı.",
      action: "Windows SSL ayarlarından sertifikayı yeniden bağlayın veya yenileyin.",
    };
  }
  if (input.mssql_ok === false) {
    return {
      code: "iis:mssql-connection",
      title: "Microsoft SQL Server bağlantısı doğrulanamadı",
      certain: false,
      detail: input.mssql_error ?? "Bağlı SQL Server örneğine erişilemedi veya kimlik doğrulama reddedildi.",
      action: "SQL Server servisini, bağlantı dizesini ve veritabanı kullanıcı yetkilerini kontrol edin.",
    };
  }
  if (input.http_status === 502 && input.substatus === 5) {
    return {
      code: "iis:502.5",
      title: "ASP.NET Core süreci başlatılamadı (IIS 502.5)",
      certain: false,
      detail: "502.5 hatası süreç başlatma başarısızlığını gösterir; eksik .NET runtime sürümü veya hatalı başlangıç bağımsız değişkeni olabilir.",
      action: "Hedef .NET runtime sürümünün kurulu olduğunu doğrulayın ve stdout günlüğünü inceleyin.",
    };
  }
  if (input.http_status === 500 && input.substatus === 31) {
    return {
      code: "iis:500.31",
      title: "Hedef .NET Core çalışma zamanı bulunamadı (IIS 500.31)",
      certain: false,
      detail: "Uygulamanın hedeflediği ASP.NET Core / .NET sürümü sunucuda kurulu olmayabilir.",
      action: "Uygulamanın hedef framework sürümünü ve sunucudaki .NET Hosting Bundle sürümünü karşılaştırın.",
    };
  }
  if (input.http_status === 500 && input.substatus === 30) {
    return {
      code: "iis:500.30",
      title: "ASP.NET Core uygulaması başlangıçta kapandı (IIS 500.30)",
      certain: false,
      detail: "500.30 yanıtı tek başına kök neden değildir; eksik bağlantı dizesi, izin veya başlangıç istisnası olabilir.",
      action: "stdout günlüğünü ve Windows Olay Günlüğü (Application) kayıtlarını inceleyin.",
    };
  }
  if (input.http_status === 503) {
    return {
      code: "iis:503-unconfirmed",
      title: "IIS 503 Hizmet Kullanılamıyor (neden henüz kesinleşmedi)",
      certain: false,
      detail: "Application Pool çalışır görünüyor; kuyruk taşması veya geçici geri dönüşüm yaşanıyor olabilir.",
      action: "HTTP.sys hata günlüğünü ve havuz geri dönüşüm kayıtlarını kontrol edin.",
    };
  }
  return null;
}
