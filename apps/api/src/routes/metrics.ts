import type { FastifyPluginAsync } from "fastify";
import { alertThresholdsSchema, metricsHistoryRangeSchema, MONITORING_RANGES, type Monitoring } from "@studio-panel/shared";
import { DEFAULT_THRESHOLDS, getAlertThresholds, listAlertEvents, saveAlertThresholds } from "../lib/alerts.js";
import { fetchHetrixUptimeMonitors } from "../lib/hetrix.js";
import {
  getHistory,
  getLatestHost,
  getLatestMetrics,
  getMonitoringHistory,
  startMetricsSampler,
} from "../lib/metrics-history.js";
import { readServerHealth } from "../lib/server-health.js";
import { isTelegramConfigured } from "../lib/telegram.js";
import { invalidInput } from "../lib/validation.js";

const metricsRoutes: FastifyPluginAsync = async (fastify) => {
  // Bu uçlar sunucunun CPU/RAM/disk kullanımını ve izleme hedeflerini taşır;
  // diğer veri rotaları gibi oturum ister. (Önceden korumasızdı.)
  fastify.addHook("preHandler", fastify.requireAuth);

  startMetricsSampler();

  fastify.get("/api/metrics/resources", async (_request, reply) => {
    try {
      // Örnekleyicinin son okuması. cgroup'u burada tekrar okumuyoruz:
      // CPU yüzdesi ardışık iki okumanın farkından hesaplanıyor ve ikinci bir
      // okuyucu referans noktasını bozar. Bkz. lib/metrics-history.ts.
      return await getLatestMetrics();
    } catch (err) {
      reply.code(500);
      return { error: "cgroup metrikleri okunamadı", detail: String(err) };
    }
  });

  fastify.get("/api/metrics/history", async (request, reply) => {
    const parsed = metricsHistoryRangeSchema.safeParse(
      (request.query as { range?: string } | undefined)?.range ?? "30m",
    );
    if (!parsed.success) {
      reply.code(400);
      return { error: "Geçersiz aralık. Kullanılabilir: 5m, 30m, 1h" };
    }
    return getHistory(parsed.data);
  });

  /**
   * Sunucu sagligi: servislerin GERCEK durumu, sertifika envanteri ve
   * zamanlanmis isler. Panelde hicbiri gorunmuyordu (bkz. lib/server-health.ts).
   */
  fastify.get("/api/server/health", { preHandler: fastify.requireAdmin }, async () => readServerHealth());

  /** Sunucu ve panel konteyneri ayrı ayrı; geçmiş en çok 30 gün. */
  fastify.get("/api/server/monitoring", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const requested = (request.query as { range?: string }).range ?? "1h";
    const range = MONITORING_RANGES.find((value) => value === requested);
    if (!range) {
      reply.code(400);
      return { error: `Geçersiz aralık. Kullanılabilir: ${MONITORING_RANGES.join(", ")}` };
    }
    const [panel, host, history] = await Promise.all([
      getLatestMetrics(),
      getLatestHost(),
      getMonitoringHistory(fastify.pg, range),
    ]);
    return { host, panel, range, ...history } satisfies Monitoring;
  });

  fastify.get("/api/server/alerts", { preHandler: fastify.requireAdmin }, async () => ({
    thresholds: await getAlertThresholds(fastify.pg),
    defaults: DEFAULT_THRESHOLDS,
    telegram: isTelegramConfigured(),
    events: await listAlertEvents(fastify.pg),
  }));

  fastify.put("/api/server/alerts", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const parsed = alertThresholdsSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    await saveAlertThresholds(fastify.pg, parsed.data);
    return { thresholds: parsed.data };
  });

  fastify.get("/api/metrics/uptime", { preHandler: fastify.requireAdmin }, async (_request, reply) => {
    const result = await fetchHetrixUptimeMonitors();
    if (!result.configured) {
      reply.code(200);
      return { status: "not_configured" as const };
    }
    if (!result.ok) {
      reply.code(502);
      return {
        status: "error" as const,
        httpStatus: result.status,
        message: result.message,
      };
    }
    return { status: "ok" as const, monitors: result.monitors };
  });
};

export default metricsRoutes;
