import type { Pool } from "pg";
import type {
  CgroupMetrics,
  HostMetrics,
  MetricsHistoryRange,
  MetricsSample,
  MonitoringRange,
  MonitoringSample,
} from "@studio-panel/shared";
import { readCgroupMetrics } from "./cgroup.js";
import { sampleHost } from "./host-metrics.js";
import { env } from "../env.js";

/**
 * Kaynak kullanımı geçmişi — süreç içi halka tampon.
 *
 * Neden DB değil: grafik son bir saati gösteriyor, veri kalıcı olmak zorunda
 * değil ve her 5 saniyede bir satır yazmak PostgreSQL'e gereksiz yük. Tampon
 * sabit boyutlu, bu yüzden bellek kullanımı sabit (~720 × 4 sayı).
 *
 * ÖNEMLİ: readCgroupMetrics() içindeki CPU yüzdesi iki ardışık okuma arasındaki
 * usage_usec farkından hesaplanır ve bu fark modül seviyesinde tutulur. Bu
 * yüzden cgroup'u okuyan TEK yer burasıdır — HTTP istekleri readCgroupMetrics()
 * çağırmaz, son örneği okur. Aksi halde iki okuyucu birbirinin referans
 * noktasını ezer ve yüzde anlamsızlaşır.
 */

const INTERVAL_MS = 5_000;
const CAPACITY = 720; // 720 × 5 sn = 1 saat

const RANGE_MS: Record<MetricsHistoryRange, number> = {
  "5m": 5 * 60_000,
  "30m": 30 * 60_000,
  "1h": 60 * 60_000,
};

const buffer: MetricsSample[] = [];
let latest: CgroupMetrics | null = null;
/** Aynı turların sunucu ölçümleri; dakikalık özet ve izleme sayfası bunu okur. */
const monitoring: MonitoringSample[] = [];
let latestHost: HostMetrics | null = null;
let lastError: string | null = null;
let timer: NodeJS.Timeout | null = null;

const percentOf = (part: { usedBytes: number; totalBytes: number } | null): number | null =>
  part && part.totalBytes > 0 ? Number(((part.usedBytes / part.totalBytes) * 100).toFixed(1)) : null;

function toMonitoringSample(panel: CgroupMetrics, host: HostMetrics): MonitoringSample {
  return {
    t: panel.sampledAt.getTime(),
    cpu: host.cpu.percent,
    mem: percentOf(host.memory),
    swap: percentOf(host.swap),
    load1: host.load?.[0] ?? null,
    diskRead: host.diskIo.readBps,
    diskWrite: host.diskIo.writeBps,
    netRx: host.network.rxBps,
    netTx: host.network.txBps,
    panelCpu: panel.cpu.usagePercent,
    panelMem: panel.memory.usedBytes,
  };
}

function toSample(metrics: CgroupMetrics): MetricsSample {
  const { limitBytes, usedBytes } = metrics.memory;
  return {
    t: metrics.sampledAt.getTime(),
    cpuPercent: metrics.cpu.usagePercent,
    memPercent:
      limitBytes && limitBytes > 0
        ? Number(((usedBytes / limitBytes) * 100).toFixed(1))
        : null,
    memUsedBytes: usedBytes,
    // Kümülatif sayaç değil, YALNIZCA bu 5 saniyelik pencerenin farkı.
    // Grafik seçili aralıkta bunları toplar; böylece "son 30 dakikada"
    // gibi gerçekten bir zaman aralığına ait bir sayı gösterilebilir.
    throttledPeriods: metrics.cpu.throttledPeriodsDelta,
    periods: metrics.cpu.periodsDelta,
  };
}

async function sample(): Promise<void> {
  try {
    const [metrics, host] = await Promise.all([readCgroupMetrics(env.VHOSTS_ROOT), sampleHost(env.VHOSTS_ROOT)]);
    // Konteynere bellek sınırı verilmemişse (standart kurulum) gerçek sınır
    // sunucunun belleğidir; yüzde ve alarm ancak böyle hesaplanabilir.
    metrics.memory.limitBytes ??= host.memory?.totalBytes ?? null;
    latest = metrics;
    latestHost = host;
    lastError = null;

    monitoring.push(toMonitoringSample(metrics, host));
    if (monitoring.length > CAPACITY) monitoring.splice(0, monitoring.length - CAPACITY);

    buffer.push(toSample(metrics));
    if (buffer.length > CAPACITY) buffer.splice(0, buffer.length - CAPACITY);
  } catch (err) {
    // Örnekleyici hiçbir zaman ölmemeli: bir okuma başarısız olursa hatayı
    // saklayıp bir sonraki turda tekrar deniyoruz.
    lastError = err instanceof Error ? err.message : String(err);
  }
}

export function startMetricsSampler(): void {
  if (timer) return;
  void sample();
  timer = setInterval(() => void sample(), INTERVAL_MS);
  // Örnekleyici tek başına Node'un kapanmasını engellemesin.
  timer.unref?.();
}

export function stopMetricsSampler(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

/**
 * Son ölçüm. Örnekleyici henüz ilk turunu bitirmediyse bir kez bekler —
 * böylece sunucu açıldıktan hemen sonra gelen istek boş dönmez.
 */
export async function getLatestMetrics(): Promise<CgroupMetrics> {
  if (!latest) await sample();
  if (!latest) throw new Error(lastError ?? "cgroup metrikleri okunamadı");
  return latest;
}

/**
 * Bir zaman penceresindeki TOPLAM throttle sayilari.
 *
 * Neden gerekli: `metrics.cpu.throttledPeriodsDelta` yalnizca SON 5 saniyelik
 * ornegin farkidir. Alarm izleyicisi 30 saniyede bir baktigi icin tek bir
 * ornege bakmak, aradaki 25 saniyede yasanan throttle'i tamamen kacirir.
 * Halka tampon zaten pencere farklarini tutuyor; burada toplaniyor.
 */
export function getThrottleWindow(windowMs: number): {
  throttledPeriods: number | null;
  periods: number | null;
} {
  const since = Date.now() - windowMs;
  const samples = buffer.filter((s) => s.t >= since);
  if (samples.length === 0) return { throttledPeriods: null, periods: null };

  let throttled: number | null = null;
  let periods: number | null = null;
  for (const s of samples) {
    if (s.throttledPeriods !== null) throttled = (throttled ?? 0) + s.throttledPeriods;
    if (s.periods !== null) periods = (periods ?? 0) + s.periods;
  }
  return { throttledPeriods: throttled, periods };
}

export function getHistory(range: MetricsHistoryRange) {
  const since = Date.now() - RANGE_MS[range];
  return {
    samples: buffer.filter((s) => s.t >= since),
    intervalMs: INTERVAL_MS,
    capacity: CAPACITY,
    range,
  };
}

export async function getLatestHost(): Promise<HostMetrics> {
  await getLatestMetrics();
  return latestHost!;
}

/* ---------- kalıcı geçmiş ---------- */

const FIELDS = [
  ["cpu", "cpu"],
  ["mem", "mem"],
  ["swap", "swap"],
  ["load1", "load1"],
  ["disk_read", "diskRead"],
  ["disk_write", "diskWrite"],
  ["net_rx", "netRx"],
  ["net_tx", "netTx"],
  ["panel_cpu", "panelCpu"],
  ["panel_mem", "panelMem"],
] as const;

const RETENTION_DAYS = 30;

/** Ölçülemeyen örnekler ortalamaya sıfır olarak girmez; hiç ölçüm yoksa null. */
export function averageSamples(samples: MonitoringSample[], t: number): MonitoringSample {
  const average = (key: (typeof FIELDS)[number][1]) => {
    const values = samples.map((sample) => sample[key]).filter((value): value is number => value !== null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  return { t, ...Object.fromEntries(FIELDS.map(([, key]) => [key, average(key)])) } as MonitoringSample;
}

async function recordMinute(pg: Pool): Promise<void> {
  const now = Date.now();
  const recent = monitoring.filter((sample) => sample.t > now - 60_000);
  if (recent.length === 0) return;
  const minute = averageSamples(recent, Math.floor(now / 60_000) * 60_000);
  await pg.query(
    `INSERT INTO metrics_minutes (t, ${FIELDS.map(([column]) => column).join(", ")})
     VALUES (to_timestamp($1::float8 / 1000), ${FIELDS.map((_, index) => `$${index + 2}`).join(", ")})
     ON CONFLICT (t) DO NOTHING`,
    [minute.t, ...FIELDS.map(([, key]) => minute[key])],
  );
  if (new Date(now).getMinutes() === 0) {
    await pg.query("DELETE FROM metrics_minutes WHERE t < NOW() - make_interval(days => $1)", [RETENTION_DAYS]);
  }
}

let recorder: NodeJS.Timeout | null = null;

/** Dakikada bir satır yazar (30 günde en çok 43.200 satır). */
export function startMetricsRecorder(pg: Pool, onError: (err: unknown) => void): void {
  if (recorder) return;
  startMetricsSampler();
  recorder = setInterval(() => void recordMinute(pg).catch(onError), 60_000);
  recorder.unref?.();
}

const MONITORING_BUCKETS: Record<Exclude<MonitoringRange, "1h">, { hours: number; minutes: number }> = {
  "24h": { hours: 24, minutes: 5 },
  "7d": { hours: 24 * 7, minutes: 30 },
  "30d": { hours: 24 * 30, minutes: 120 },
};

export async function getMonitoringHistory(
  pg: Pool,
  range: MonitoringRange,
): Promise<{ samples: MonitoringSample[]; intervalMs: number }> {
  if (range === "1h") {
    // 720 ölçümü olduğu gibi yollamak yerine 30 saniyelik ortalamalar.
    const intervalMs = 30_000;
    const buckets = new Map<number, MonitoringSample[]>();
    for (const sample of monitoring) {
      const key = Math.floor(sample.t / intervalMs) * intervalMs;
      buckets.set(key, [...(buckets.get(key) ?? []), sample]);
    }
    return { samples: [...buckets].map(([t, samples]) => averageSamples(samples, t)), intervalMs };
  }
  const { hours, minutes } = MONITORING_BUCKETS[range];
  const { rows } = await pg.query<Record<string, number | null>>(
    `SELECT floor(extract(epoch FROM t) / ($1::int * 60))::float8 * $1::int * 60000 AS t,
            ${FIELDS.map(([column]) => `avg(${column})::float8 AS ${column}`).join(", ")}
     FROM metrics_minutes WHERE t > NOW() - make_interval(hours => $2)
     GROUP BY 1 ORDER BY 1`,
    [minutes, hours],
  );
  return {
    samples: rows.map(
      (row) => ({ t: row.t, ...Object.fromEntries(FIELDS.map(([column, key]) => [key, row[column]])) }) as MonitoringSample,
    ),
    intervalMs: minutes * 60_000,
  };
}
