import Fastify, { LogController } from "fastify";
import multipart from "@fastify/multipart";
import { env } from "./env.js";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES } from "./lib/files.js";
import dbPlugin from "./plugins/db.js";
import corsPlugin from "./plugins/cors.js";
import authPlugin from "./plugins/auth.js";
import auditPlugin from "./plugins/audit.js";
import healthRoutes from "./routes/health.js";
import authRoutes from "./routes/auth.js";
import accountRoutes from "./routes/account.js";
import auditRoutes from "./routes/audit.js";
import metricsRoutes from "./routes/metrics.js";
import cronRoutes from "./routes/cron.js";
import serverLogsRoutes from "./routes/server-logs.js";
import domainsRoutes from "./routes/domains.js";
import filesRoutes from "./routes/files.js";
import backupsRoutes from "./routes/backups.js";
import offsiteRoutes from "./routes/offsite.js";
import dnsRoutes from "./routes/dns.js";
import dnsChangeRoutes from "./routes/dns-changes.js";
import dnsServerRoutes from "./routes/dns-server.js";
import sslRoutes from "./routes/ssl.js";
import ftpRoutes from "./routes/ftp.js";
import mailRoutes from "./routes/mail.js";
import mailRulesRoutes from "./routes/mail-rules.js";
import wordpressCenterRoutes from "./routes/wordpress.js";
import diagnoseRoutes from "./routes/diagnose.js";
import migrationsRoutes from "./routes/migrations.js";
import { resumeMigrations } from "./lib/migration.js";
import { closeStaleJobs } from "./lib/backup-jobs.js";
import { startDiagnosis } from "./lib/diagnose/incidents.js";
import { startWordPressCenter } from "./lib/wp-center.js";
import webmailRoutes from "./routes/webmail.js";
import databasesRoutes from "./routes/databases.js";
import runtimeRoutes from "./routes/runtime.js";
import webRoutes from "./routes/web.js";
import isolationRoutes from "./routes/isolation.js";
import { quotaChanged, startQuotaMonitor } from "./lib/quota.js";
import quotaRoutes from "./routes/quota.js";
import redisRoutes from "./routes/redis.js";
import securityRoutes from "./routes/security.js";
import mailServerRoutes from "./routes/mail-server.js";
import panelUpdateRoutes from "./routes/panel-update.js";
import modulesRoutes from "./routes/modules.js";
import windowsRoutes from "./routes/windows.js";
import adminerRoutes from "./routes/adminer.js";
import appsRoutes, { webhookRoutes, wordpressRoutes } from "./routes/apps.js";
import dockerRoutes from "./routes/docker.js";
import serversRoutes from "./routes/servers.js";
import githubAppsRoutes from "./routes/github-apps.js";
import brandingRoutes from "./routes/branding.js";
import customersRoutes from "./routes/customers.js";
import productRoutes from "./routes/product.js";
import tasksRoutes from "./routes/tasks.js";
import subscriptionsRoutes from "./routes/subscriptions.js";
import { startSecurityEvents } from "./lib/security-events.js";
import { startAlertMonitor } from "./lib/alerts.js";
import { startReleaseSync } from "./lib/apps.js";
import { startCronScheduler } from "./lib/cron.js";
import { startMetricsRecorder } from "./lib/metrics-history.js";
import { startAuditRetention } from "./lib/audit.js";
import { startServerHealthMonitor } from "./lib/servers.js";
import { startNodeSync } from "./lib/node-publishing.js";
import { startTelegramBot } from "./lib/telegram-bot.js";

/**
 * Log politikası — bilinçli olarak sessiz.
 *
 * Önceki ayar `logger: true` idi: her istek için iki satır ("incoming request"
 * + "request completed"). Panel kendi kendini sürekli yokluyor — kabuk 15
 * saniyede bir /api/health, kaynak sayfası açıkken /api/metrics/* — yani
 * kimse paneli kullanmasa bile log sonsuza kadar büyüyordu. Bu satırlar
 * dosyaya yazılırken bir yandan da supervisor'ın screen tamponunda BELLEKTE
 * birikiyor; 7 GB'lık bir konteynerde bedava değil.
 *
 * Artık: gürültü yok, olay var. Aşağıdaki onResponse kancası yalnızca sunucu
 * hatalarını yazar. Anlam taşıyan loglar (path-traversal reddi, DB kopması,
 * domain temizlik hatası) zaten warn/error seviyesinde ve olduğu gibi kalıyor.
 */
function loggerOptions() {
  const isProduction = process.env.NODE_ENV === "production";
  return {
    level: process.env.LOG_LEVEL ?? (isProduction ? "warn" : "info"),
  };
}

export async function buildServer() {
  const fastify = Fastify({
    logger: loggerOptions(),
    // Fastify'ın istek-başına iki satırlık otomatik günlüğü kapalı.
    // Üst düzey `disableRequestLogging` seçeneği fastify@6'da kaldırılacak;
    // önerilen yol LogController örneği vermek.
    logController: new LogController({ disableRequestLogging: true }),
  });

  // Beklenmedik istisnaların GERÇEK sebebi.
  //
  // NEDEN VAR: onResponse yalnızca durum kodunu yazıyordu. Bir yükleme
  // EACCES ile patladığında log "statusCode:500" diyor, kullanıcı ise çıplak
  // "Internal Server Error" görüyordu — ne mesaj ne yığın izi vardı, sebep
  // ancak elle deneme yanılmayla bulunabiliyordu. Artık hata sınıfı, kodu ve
  // yığını loga düşer.
  fastify.addHook("onError", async (request, reply, error) => {
    // Rotanın bilerek döndüğü "bulunamadı", "çakışıyor" gibi yanıtlar arıza değildir.
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status < 500) return;
    request.log.error(
      {
        method: request.method,
        url: request.url,
        requestId: request.id,
        errName: error.name,
        errCode: (error as NodeJS.ErrnoException).code,
        errMessage: error.message,
        stack: error.stack,
      },
      "istekte yakalanmamış hata",
    );
  });

  // Sınırı veya bir hesabın domainlerini değiştiren işlem çekirdek kotasını da günceller.
  fastify.addHook("onResponse", async (request, reply) => {
    if (request.method === "GET" || reply.statusCode >= 400) return;
    const url = request.routeOptions.url ?? "";
    if (/^\/api\/(plans|customers)(\/|$)/.test(url) || /^\/api\/domains(\/:id)?$/.test(url) || /customer-account|restore|isolation/.test(url)) quotaChanged();
  });
  // Otomatik günlük kapalı olduğu için sunucu hatalarını burada yakalıyoruz.
  // 4xx yazılmaz: geçersiz girdi ve 401 normal işleyişin parçası, hata değil.
  fastify.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode >= 500) {
      request.log.error(
        {
          method: request.method,
          url: request.url,
          statusCode: reply.statusCode,
          requestId: request.id,
        },
        "istek sunucu hatasıyla sonuçlandı",
      );
    }
  });

  // Boş gövdeli bir "application/json" isteği hata değil, boş nesnedir.
  //
  // Fastify'ın varsayılanı bunu FST_ERR_CTP_EMPTY_JSON_BODY ile 400'e düşürür.
  // Tarayıcı istemcisi başlığı gövdesiz isteklere de koyduğu için silme, yedek
  // alma, config üretme ve çıkış dahil yedi uç kullanılamaz haldeydi. İstemci
  // düzeltildi; bu ayrıştırıcı ise hatanın SINIFINI ortadan kaldırıyor:
  // hangi istemci gelirse gelsin aynı tuzağa bir daha düşülmez.
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      const raw = typeof body === "string" ? body.trim() : "";
      if (!raw) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(raw));
      } catch (err) {
        const error = err as Error & { statusCode?: number };
        error.statusCode = 400;
        done(error, undefined);
      }
    },
  );

  // Dosya yükleme. Sınır, public Nginx'teki client_max_body_size 50m ile
  // hizalı — büyük dosya panele hiç ulaşmadan Nginx tarafından kesilirdi.
  // files: klasör yüklemesi tek istekte yüzlerce dosya gönderir; her dosya
  // ayrıca kendi göreli yolunu taşıyan bir "relpath" alanı ile geldiğinden
  // fields sınırı da dosya sayısıyla birlikte artar.
  await fastify.register(multipart, {
    limits: {
      fileSize: MAX_UPLOAD_BYTES,
      files: MAX_UPLOAD_FILES,
      fields: MAX_UPLOAD_FILES + 10,
    },
  });

  await fastify.register(dbPlugin);
  await fastify.register(corsPlugin);
  await fastify.register(authPlugin);
  await fastify.register(auditPlugin);

  await fastify.register(healthRoutes);
  await fastify.register(authRoutes);
  await fastify.register(accountRoutes);
  await fastify.register(auditRoutes);
  await fastify.register(metricsRoutes);
  await fastify.register(serverLogsRoutes);
  await fastify.register(cronRoutes);
  await fastify.register(domainsRoutes);
  await fastify.register(customersRoutes);
  await fastify.register(subscriptionsRoutes);
  await fastify.register(productRoutes);
  await fastify.register(tasksRoutes);
  await fastify.register(brandingRoutes);
  await fastify.register(filesRoutes);
  await fastify.register(backupsRoutes);
  await fastify.register(offsiteRoutes);
  await fastify.register(dnsRoutes);
  await fastify.register(dnsChangeRoutes);
  await fastify.register(dnsServerRoutes);
  await fastify.register(sslRoutes);
  await fastify.register(ftpRoutes);
  await fastify.register(mailRoutes);
  await fastify.register(mailRulesRoutes);
  // Webmail: panel kimliginden AYRI bir dunya (bkz. routes/webmail.ts basligi).
  await fastify.register(webmailRoutes);
  await fastify.register(databasesRoutes);
  await fastify.register(runtimeRoutes);
  await fastify.register(webRoutes);
  await fastify.register(isolationRoutes);
  await fastify.register(redisRoutes);
  await fastify.register(quotaRoutes);
  await fastify.register(adminerRoutes);
  await fastify.register(dockerRoutes);
  await fastify.register(serversRoutes);
  await fastify.register(githubAppsRoutes);
  await fastify.register(appsRoutes);
  await fastify.register(webhookRoutes);
  await fastify.register(wordpressRoutes);
  await fastify.register(wordpressCenterRoutes);
  await fastify.register(diagnoseRoutes);
  await fastify.register(migrationsRoutes);
  await fastify.register(panelUpdateRoutes);
  await fastify.register(modulesRoutes);
  await fastify.register(windowsRoutes);
  await fastify.register(securityRoutes);
  await fastify.register(mailServerRoutes);

  return fastify;
}

async function main() {
  const fastify = await buildServer();

  // SON SAVUNMA HATTI. Node, yakalanmamis bir promise reddinde sureci
  // varsayilan olarak OLDURUR. Panelin API'si tam olarak bunun yuzunden
  // duserek 502 veriyordu: arka plandaki izleme turu HetrixTools'a
  // ulasamadiginda (DNS EAI_AGAIN / ConnectTimeout) red yakalanmiyordu.
  // Kok neden ilgili yerlerde ayrica duzeltildi; burasi bir daha AYNI
  // sinifta bir hata sizarsa panelin ayakta kalmasini garantiler.
  // Hatalar sessizce yutulmaz, loglanir.
  process.on("unhandledRejection", (reason) => {
    fastify.log.error({ err: reason }, "yakalanmamis promise reddi — surec ayakta tutuluyor");
  });
  process.on("uncaughtException", (err) => {
    fastify.log.error({ err }, "yakalanmamis istisna — surec ayakta tutuluyor");
  });
  try {
    await fastify.listen({ port: env.PORT, host: "0.0.0.0" });
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  // Güncelleme sırasında asıl API'nin yanında geçici açılan kopya: istek karşılar,
  // zamanlanmış işleri ikinci kez çalıştırmaz (ops/scripts/panel-switch.sh).
  if (process.env.PANEL_STANDBY === "1") return;
  // buildServer()'ın İÇİNDE değil BURADA başlatılır: self-test.ts
  // buildServer()'ı `.inject()` ile test etmek için import edip çağırıyor,
  // main() hiç çalışmıyor. Telegram bot'un long-poll döngüsü unref'siz bir
  // fetch tuttuğu için buildServer() içinde olsaydı self-test process'i asla
  // çıkış yapamazdı (gerçekten yaşandı — self-test "geçti" yazıp sonsuza
  // kadar asılı kaldı, bkz. Oturum notu).
  startCronScheduler(fastify.pg, (err) => fastify.log.error({ err }, "zamanlanmış görev çalıştırılamadı"));
  startQuotaMonitor(fastify.pg, (err) => fastify.log.warn({ err }, "kota turu tamamlanamadı"));
  startMetricsRecorder(fastify.pg, (err) => fastify.log.warn({ err }, "kaynak ölçümü kaydedilemedi"));
  startAlertMonitor(fastify.pg);
  startAuditRetention(fastify);
  startSecurityEvents(fastify.pg, (err) => fastify.log.warn({ err }, "güvenlik olayı kaynağı okunamadı"));
  startReleaseSync(fastify.pg, (err) => fastify.log.error({ err }, "uygulama yayını izlenemedi"));
  startServerHealthMonitor(fastify.pg, (err) => fastify.log.warn({ err }, "uzak sunucu sağlık kontrolü hatası"));
  startNodeSync(fastify.pg, (err) => fastify.log.warn({ err }, "uzak sunucu yayınları eşitlenemedi"));
  startWordPressCenter(fastify.pg, (err) => fastify.log.error({ err }, "WordPress merkezi turu tamamlanamadı"));
  await closeStaleJobs(fastify.pg);
  await resumeMigrations(fastify.pg, fastify.log);
  startDiagnosis(fastify.pg, (err) => fastify.log.error({ err }, "zamanlanmış teşhis tamamlanamadı"));
  startTelegramBot();
}

// Bu dosya doğrudan çalıştırıldığında sunucuyu başlat (self-test'in server'ı
// import edip başlatmadan test edebilmesi için `main` otomatik tetiklenmez).
if (process.argv[1] && process.argv[1].endsWith("server.ts")) {
  main();
} else if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  main();
}
