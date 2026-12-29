import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import { promisify } from "node:util";
import { rootArgs } from "./root.js";
import type { LogSource } from "./server-logs.js";
import { automaticBackups } from "./backup-schedule.js";

const execFileAsync = promisify(execFile);

/**
 * "Sunucu sagligi" sayfasinin verisi.
 *
 * NEDEN VAR: panel 11 servis calistiriyor ama hicbirinin durumu arayuzde
 * gorunmuyordu — yalnizca kabuktan `service.sh status` ile. Sunucudaki
 * sertifikalarin cogu da gorunmuyordu (`/ssl` yalnizca panel domainlerini
 * listeliyor; webmail ve panel sertifikalari hic yoktu) ve zamanlanmis
 * islerin calisip calismadigini gosteren hicbir yer yoktu. Bu oturumda
 * bulunan ciddi hatalarin cogu tam olarak bu korlukten cikti: php-fpm hic
 * kurulu degildi, opendkim tablolari okumuyordu, uc sertifika hic
 * yenilenmiyordu.
 */

export interface ServiceStatus {
  name: string;
  label: string;
  /** null = ağ portu yok; durumu süreçten okunur. */
  port: number | null;
  /** null = ölçülemedi. */
  running: boolean | null;
  /** Ne ise yaradigi — operatorun "bu neydi" diye sormamasi icin. */
  role: string;
  /** Hangi adreste dinledigi. Cogu 127.0.0.1; php-fpm koprude. */
  host: string;
  /** Günlük kaynağı (lib/server-logs.ts). */
  log?: LogSource;
  /** Panelden yeniden başlatılabiliyorsa, o sırada neyin etkileneceği. */
  restart?: string;
}

export interface CertificateStatus {
  name: string;
  domains: string[];
  expiresAt: string;
  daysLeft: number;
}

export interface ScheduledJob {
  label: string;
  schedule: string;
  command: string;
  /**
   * Log dosyasinin son degisme zamani.
   *
   * "SON CALISMA" DEGIL "SON CIKTI". Gozetmen isleri her dakika calisir ama
   * yalnizca GERCEKTEN mudahale ettiklerinde yazarlar (log sismesin diye).
   * watchdog.log 3 saat once yazilmis olabilir ve is hala dakikada bir
   * calisiyor olabilir — bu iki sey ayni degil ve "son calisma" demek
   * "gozetmen olmus" yanilgisi yaratirdi.
   */
  lastOutputAt: string | null;
  /** Bu is yalnizca mudahale ettiginde mi yazar? */
  quiet: boolean;
  logPath: string | null;
  /** Cron satırı kurulu olsa da kullanıcı otomatik yedeklemeyi kapatabilir. */
  enabled: boolean;
}

export interface ServerHealth {
  services: ServiceStatus[];
  certificates: CertificateStatus[];
  certificateError?: string;
  jobs: ScheduledJob[];
  jobsError?: string;
}

/**
 * Servis listesi. Port, o servisin GERCEKTEN dinledigi port.
 *
 * PID DOSYASINA BAKILMIYOR: bu projede tekrar eden hata sinifi tam olarak
 * "kayit X diyor, gercek Y" — ftp-ctl pidfile'a guvenip calisan servisi olu
 * saymisti, service.sh'in saglik dongusu de olu servisi saglikli
 * gostermisti. Tek durust olcum: porta baglanmayi denemek.
 */
const LOOPBACK = "127.0.0.1";
/**
 * php-fpm BILEREK loopback'te DEGIL, Docker koprusunde dinliyor: gercek nginx
 * ayri bir konteynerde ve oraya ancak koprü uzerinden ulasabiliyor. FastCGI'nin
 * kimlik dogrulamasi olmadigi icin 0.0.0.0 da kullanilmadi.
 *
 * Bu ayrimi atlamak SESSIZ BIR YALAN uretiyordu: ilk yazimda hepsi 127.0.0.1
 * ile sorulunca php-fpm "DURMUS" gorunuyordu, oysa calisiyordu. Kullaniciyi
 * olmayan bir arizanin pesine dusururdu.
 */
const BRIDGE = process.env.NGINX_UPSTREAM_HOST ?? "172.19.0.1";

export const SERVICES: Array<Omit<ServiceStatus, "running">> = [
  {
    name: "nginx",
    label: "Nginx",
    port: 80,
    host: LOOPBACK,
    role: "Sitelerin ve panelin web sunucusu",
    log: "nginx",
    restart: "Ayarlar önce denetlenir, sonra bağlantılar kesilmeden yeniden yüklenir.",
  },
  {
    name: "web",
    label: "Panel arayüzü",
    port: 3000,
    host: LOOPBACK,
    role: "Next.js — panelin kendisi",
    log: "web",
    restart: "Panel birkaç saniye açılmaz. Siteler ve e-posta etkilenmez.",
  },
  {
    name: "api",
    label: "Panel API",
    port: 3001,
    host: LOOPBACK,
    role: "Fastify — bütün panel işlemleri",
    log: "api",
    restart: "Panel birkaç saniye yanıt vermez; süren yükleme ve yedekler yarıda kalır. Siteler ve e-posta etkilenmez.",
  },
  { name: "postgres", label: "PostgreSQL", port: 5433, host: LOOPBACK, role: "Panelin kendi veritabanı", log: "postgres" },
  { name: "mariadb", label: "MariaDB", port: 3306, host: LOOPBACK, role: "Müşteri veritabanları", log: "mariadb" },
  { name: "redis", label: "Redis", port: null, host: "", role: "Sitelerin önbelleği" },
  {
    name: "php-fpm",
    label: "PHP-FPM",
    port: 9000,
    host: BRIDGE,
    role: "PHP çalıştıran siteler",
    log: "php",
    restart: "PHP ayarları yeniden okunur. Süren PHP istekleri kesilebilir.",
  },
  {
    name: "adminer",
    label: "Adminer",
    port: 8098,
    host: LOOPBACK,
    role: "Veritabanı yönetim arayüzü",
    log: "adminer",
    restart: "Adminer birkaç saniye açılmaz.",
  },
  {
    name: "postfix",
    label: "Postfix (SMTP)",
    port: 25,
    host: LOOPBACK,
    role: "Gelen posta",
    log: "mail",
    restart: "Posta alımı ve gönderimi birkaç saniye durur. Kuyruktaki iletiler kaybolmaz.",
  },
  { name: "submission", label: "Postfix (gönderim)", port: 587, host: LOOPBACK, role: "Giden posta — kimlik doğrulamalı", log: "mail" },
  {
    name: "dovecot",
    label: "Dovecot (IMAPS)",
    port: 993,
    host: LOOPBACK,
    role: "Posta kutularına erişim",
    log: "mail",
    restart: "Açık posta programları ve webmail birkaç saniye bağlantısını yitirir.",
  },
  {
    name: "opendkim",
    label: "OpenDKIM",
    port: 8891,
    host: LOOPBACK,
    role: "Giden postayı imzalar",
    log: "mail",
    restart: "Giden posta birkaç saniye bekler.",
  },
  {
    name: "pure-ftpd",
    label: "FTP",
    port: 21,
    host: LOOPBACK,
    role: "Dosya aktarımı",
    log: "ftp",
    restart: "Süren FTP aktarımları kesilir.",
  },
  {
    name: "named",
    label: "BIND9 (DNS)",
    port: 53,
    host: LOOPBACK,
    role: "Sunucunun kendi DNS'i",
    log: "dns",
    restart: "Bu sunucudaki alan adları birkaç saniye DNS yanıtı alamaz.",
  },
  { name: "docker", label: "Docker", port: null, host: "", role: "Nginx'i çalıştıran iç Docker", log: "docker" },
  { name: "crond", label: "Zamanlayıcı", port: null, host: "", role: "Yedekleme, SSL yenileme ve gözetmenler", log: "cron" },
  { name: "syslogd", label: "Günlük toplayıcı", port: null, host: "", role: "Posta, DNS ve FTP günlükleri" },
];

/**
 * Port GERCEKTEN baglanti kabul ediyor mu.
 *
 * Kisa zaman asimi bilincli: bu sayfa 12 servis sorgular ve hepsi ayni anda
 * calisir; takilan bir port sayfayi bekletmemeli. Zaman asimi "calismiyor"
 * sayilir — cunku kullanicinin gordugu de tam olarak budur.
 */
function portAccepting(host: string, port: number, timeoutMs = 1200): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host);
  });
}

/** Zamanlanmis isin insan tarafindan okunur adi ve ciktisinin gittigi log. */
function describeJob(command: string): { label: string; logPath: string | null } {
  const logMatch = />>\s*(\S+\.log)/.exec(command);
  const logPath = logMatch ? logMatch[1] : null;
  if (command.includes("ssl-renew.sh")) return { label: "SSL yenileme", logPath };
  if (command.includes("backup-scheduled.sh verify")) return { label: "Yedek doğrulama", logPath };
  if (command.includes("backup-scheduled.sh run")) return { label: "Yedek alma", logPath };
  if (command.includes("backup-verify.sh")) return { label: "Yedek doğrulama", logPath };
  if (command.includes("backup-run.sh")) return { label: "Yedek alma", logPath };
  if (command.includes("mail-ctl.sh")) return { label: "Posta gözetmeni", logPath };
  if (command.includes("ftp-ctl.sh")) return { label: "FTP gözetmeni", logPath };
  if (command.includes("dns-ctl.sh")) return { label: "DNS gözetmeni", logPath };
  if (command.includes("service-ctl.sh")) return { label: "DNS, posta, FTP ve Redis gözetmeni", logPath };
  if (command.includes("mail-limits.py")) return { label: "Gönderim limiti denetimi", logPath };
  if (command.includes("scan-ctl.py")) return { label: "Zamanlanmış zararlı yazılım taraması", logPath };
  if (command.includes("zone-ctl.py")) return { label: "DNS tutarlılık denetimi", logPath };
  if (command.includes("access-ctl.py")) return { label: "Ülke verisi güncellemesi", logPath };
  if (command.includes("ssl-bootstrap.sh")) return { label: "Bekleyen SSL sertifikaları", logPath };
  if (command.includes("rotate-logs.sh")) return { label: "Günlük sınırlama", logPath };
  if (command.includes("service.sh")) return { label: "Servis gözetmeni", logPath };
  return { label: command.split("/").pop() ?? command, logPath };
}

async function lastRunOf(logPath: string | null): Promise<string | null> {
  if (!logPath) return null;
  try {
    const stat = await fs.stat(logPath);
    return stat.mtime.toISOString();
  } catch {
    return null;
  }
}

export async function isServiceUp(name: string): Promise<boolean> {
  const service = SERVICES.find((item) => item.name === name);
  return Boolean(service?.port && (await portAccepting(service.host, service.port)));
}

export async function readServerHealth(): Promise<ServerHealth> {
  const services: ServiceStatus[] = await Promise.all(
    SERVICES.map(async (service) => ({
      ...service,
      running: service.port === null ? null : await portAccepting(service.host, service.port),
    })),
  );

  const certificates: CertificateStatus[] = [];
  const jobs: ScheduledJob[] = [];
  let certificateError: string | undefined;
  let jobsError: string | undefined;
  const backupSchedule = { enabled: await automaticBackups() };

  try {
    const { stdout } = await execFileAsync("sudo", rootArgs("server-status.sh"), {
      timeout: 20_000,
      maxBuffer: 1024 * 256,
    });
    const now = Date.now();
    for (const line of stdout.split("\n")) {
      const parts = line.split("\t");
      if (parts[0] === "CERT" && parts.length >= 4) {
        const expiresAt = new Date(parts[3]);
        if (Number.isNaN(expiresAt.getTime())) continue;
        certificates.push({
          name: parts[1],
          domains: parts[2] ? parts[2].split(",").filter(Boolean) : [],
          expiresAt: expiresAt.toISOString(),
          daysLeft: Math.floor((expiresAt.getTime() - now) / 86_400_000),
        });
      } else if (parts[0] === "PROC" && parts.length >= 3) {
        const service = services.find((item) => item.name === parts[1]);
        if (service) service.running = parts[2] === "1";
      } else if (parts[0] === "CRON" && parts.length >= 3) {
        const { label, logPath } = describeJob(parts[2]);
        jobs.push({
          label,
          schedule: parts[1],
          command: parts[2],
          logPath,
          lastOutputAt: await lastRunOf(logPath),
          quiet: /ensure|rotate-logs|mail-limits|scan-ctl|zone-ctl|access-ctl/.test(parts[2]),
          enabled: parts[2].includes("backup-scheduled.sh") ? backupSchedule.enabled : true,
        });
      }
    }
  } catch (err) {
    // SESSIZ GECILMEZ. Okunamayan bir sertifika listesini "sertifika yok"
    // diye gostermek, tam olarak bu panelde tekrar eden hata: kaydin
    // yoklugunu gercegin yoklugu sanmak.
    const message =
      (err as { stderr?: string }).stderr?.trim() || (err as Error).message || "okunamadı";
    certificateError = message;
    jobsError = message;
  }

  certificates.sort((a, b) => a.daysLeft - b.daysLeft);
  return { services, certificates, certificateError, jobs, jobsError };
}
