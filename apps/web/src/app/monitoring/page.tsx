"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowsUpDownIcon,
  CircleStackIcon,
  CpuChipIcon,
  CubeIcon,
  LockClosedIcon,
  ScaleIcon,
  ServerStackIcon,
} from "@heroicons/react/24/outline";
import type { Monitoring, MonitoringRange, MonitoringSample } from "@studio-panel/shared";
import { api, ApiError } from "@/lib/api";
import { formatBytes, formatClock, formatDateTime, formatDuration, percentOf, thresholdOf } from "@/lib/format";
import { AppShell, PageHeader } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { EmptyState, LoadingRow, Meter, Note } from "@/components/ui/Bits";
import type { ChartPoint } from "@/components/chart/AreaChart";
import { ChartPanel, MetricValue, RangePicker } from "@/components/chart/ResourceCharts";
import { AlertSettingsPanel } from "@/components/features/AlertSettingsPanel";

const RANGES: Array<{ id: MonitoringRange; label: string }> = [
  { id: "1h", label: "1 saat" },
  { id: "24h", label: "24 saat" },
  { id: "7d", label: "7 gün" },
  { id: "30d", label: "30 gün" },
];

const NOT_MEASURED = "ölçülemedi";
const CHART_HEIGHT = 120;

const percent = (value: number) => `%${value.toFixed(0)}`;
const exactPercent = (value: number | null) => (value === null ? NOT_MEASURED : `%${value.toFixed(1).replace(".", ",")}`);
const rate = (value: number | null) => (value === null ? NOT_MEASURED : `${formatBytes(value)}/sn`);
const decimal = (value: number) => value.toFixed(value < 10 ? 1 : 0).replace(".", ",");

/** Panelin kapalı kaldığı aralık çizgiyle birleştirilmez, boşluk bırakılır. */
function toPoints(data: Monitoring, key: Exclude<keyof MonitoringSample, "t">): ChartPoint[] {
  const points: ChartPoint[] = [];
  for (const sample of data.samples) {
    const last = points.at(-1);
    if (last && sample.t - last.t > data.intervalMs * 1.5) points.push({ t: last.t + data.intervalMs, value: null });
    points.push({ t: sample.t, value: sample[key] });
  }
  return points;
}

/** Eksenin üst sınırı: en yüksek değerin üstündeki yuvarlak sayı (1, 2, 5 × basamak). */
function axisMax(points: ChartPoint[], floor: number, base: 10 | 1024): number {
  const peak = Math.max(floor, ...points.map((point) => point.value ?? 0));
  const unit = base ** Math.floor(Math.log(peak) / Math.log(base));
  const steps = base === 10 ? [1, 2, 5, 10] : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024];
  return (steps.find((step) => step * unit >= peak) ?? base) * unit;
}

function RateChart({
  data,
  title,
  field,
  now,
  sub,
  formatTime,
}: {
  data: Monitoring;
  title: string;
  field: "diskRead" | "diskWrite" | "netRx" | "netTx";
  now: number | null;
  sub: string;
  formatTime: (value: number) => string;
}) {
  const points = toPoints(data, field);
  return (
    <ChartPanel
      title={title}
      icon={field.startsWith("net") ? ArrowsUpDownIcon : ServerStackIcon}
      points={points}
      unitLabel="Saniyede"
      format={formatBytes}
      formatTime={formatTime}
      height={CHART_HEIGHT}
      yMax={axisMax(points, 1024, 1024)}
      padLeft={58}
      head={<MetricValue value={rate(now)} sub={sub} />}
    />
  );
}

function MonitoringView({ data }: { data: Monitoring }) {
  const { host, panel } = data;
  const formatTime = data.range === "1h" ? formatClock : (value: number) => formatDateTime(value);
  const chart = { formatTime, height: CHART_HEIGHT };

  const memoryPercent = host.memory && percentOf(host.memory.usedBytes, host.memory.totalBytes);
  const swapPercent = host.swap && percentOf(host.swap.usedBytes, host.swap.totalBytes);
  const diskPercent = percentOf(panel.disk.usedBytes, panel.disk.totalBytes);
  const inodePercent = host.inodes && percentOf(host.inodes.used, host.inodes.total);
  const loadPoints = toPoints(data, "load1");
  const panelMemory = toPoints(data, "panelMem").map(({ t, value }) => ({
    t,
    value: value === null ? null : percentOf(value, panel.memory.limitBytes),
  }));
  const panelMemoryNow = percentOf(panel.memory.usedBytes, panel.memory.limitBytes);

  return (
    <>
      <section className="sp-stack" aria-labelledby="izleme-sunucu">
        <div className="sp-row">
          <h2 id="izleme-sunucu" className="sp-label">
            Sunucu
          </h2>
          {host.uptimeSeconds !== null && (
            <span className="sp-hint">
              {host.uptimeSeconds >= 86_400
                ? `${Math.floor(host.uptimeSeconds / 86_400)} gün ${Math.floor((host.uptimeSeconds % 86_400) / 3600)} saattir`
                : `${formatDuration(host.uptimeSeconds)} süredir`}{" "}
              açık
            </span>
          )}
        </div>
        <div className="sp-metric-grid">
          <ChartPanel
            {...chart}
            title="İşlemci"
            icon={CpuChipIcon}
            points={toPoints(data, "cpu")}
            unitLabel="Kullanım"
            format={percent}
            head={
              <MetricValue
                value={exactPercent(host.cpu.percent)}
                threshold={thresholdOf(host.cpu.percent)}
                sub={host.cpu.cores ? `${host.cpu.cores} çekirdek üzerinden` : undefined}
              />
            }
          />
          <ChartPanel
            {...chart}
            title="Bellek"
            icon={CircleStackIcon}
            points={toPoints(data, "mem")}
            unitLabel="Kullanım"
            format={percent}
            head={
              <MetricValue
                value={host.memory ? formatBytes(host.memory.usedBytes) : NOT_MEASURED}
                threshold={thresholdOf(memoryPercent)}
                sub={host.memory ? `${formatBytes(host.memory.totalBytes)} belleğin ${exactPercent(memoryPercent)} kadarı` : undefined}
              />
            }
          />
          <ChartPanel
            {...chart}
            title="Yük ortalaması"
            icon={ScaleIcon}
            points={loadPoints}
            unitLabel="1 dakikalık yük"
            format={decimal}
            yMax={axisMax(loadPoints, 1, 10)}
            head={
              <MetricValue
                value={host.load ? host.load[0].toFixed(2).replace(".", ",") : NOT_MEASURED}
                sub={
                  host.load
                    ? `5 dk: ${host.load[1].toFixed(2).replace(".", ",")} · 15 dk: ${host.load[2].toFixed(2).replace(".", ",")}`
                    : undefined
                }
              />
            }
          />
          <Panel>
            <PanelHead
              title={
                <>
                  <ServerStackIcon aria-hidden="true" />
                  Disk ve takas alanı
                </>
              }
            />
            <PanelBody className="sp-metric">
              <MetricValue
                value={formatBytes(panel.disk.usedBytes)}
                threshold={thresholdOf(diskPercent)}
                sub={`${formatBytes(panel.disk.totalBytes)} toplam · ${formatBytes(panel.disk.availableBytes)} boş`}
              />
              <Meter
                label="Alan"
                percent={diskPercent}
                valueText={exactPercent(diskPercent)}
                threshold={thresholdOf(diskPercent)}
              />
              <Meter
                label="Dosya sayısı (inode)"
                percent={inodePercent}
                valueText={inodePercent === null ? "sınır yok" : exactPercent(inodePercent)}
                threshold={thresholdOf(inodePercent)}
              />
              <Meter
                label="Takas alanı (swap)"
                percent={swapPercent}
                valueText={
                  !host.swap
                    ? NOT_MEASURED
                    : host.swap.totalBytes === 0
                      ? "tanımlı değil"
                      : `${formatBytes(host.swap.usedBytes)} / ${formatBytes(host.swap.totalBytes)}`
                }
                threshold={thresholdOf(swapPercent)}
              />
            </PanelBody>
          </Panel>
          <RateChart
            data={data}
            title="Disk okuma"
            field="diskRead"
            now={host.diskIo.readBps}
            sub="bütün diskler"
            formatTime={formatTime}
          />
          <RateChart
            data={data}
            title="Disk yazma"
            field="diskWrite"
            now={host.diskIo.writeBps}
            sub="bütün diskler"
            formatTime={formatTime}
          />
        </div>
      </section>

      <section className="sp-stack" aria-labelledby="izleme-panel">
        <div>
          <h2 id="izleme-panel" className="sp-label">
            Barındırma
          </h2>
          <p className="sp-hint">
            Yalnız panelin konteyneri: siteler, e-posta, DNS, veritabanları ve panelin kendisi. Aynı sunucudaki başka
            programlar bu değerlere girmez.
          </p>
        </div>
        <div className="sp-metric-grid">
          <ChartPanel
            {...chart}
            title="Barındırma işlemcisi"
            icon={CubeIcon}
            points={toPoints(data, "panelCpu")}
            unitLabel="Kullanım"
            format={percent}
            head={
              <MetricValue
                value={exactPercent(panel.cpu.usagePercent)}
                threshold={thresholdOf(panel.cpu.usagePercent)}
                sub={panel.cpu.vcpus ? `${panel.cpu.vcpus} vCPU üzerinden` : undefined}
              />
            }
          />
          <ChartPanel
            {...chart}
            title="Barındırma belleği"
            icon={CubeIcon}
            points={panelMemory}
            unitLabel="Kullanım"
            format={percent}
            head={
              <MetricValue
                value={formatBytes(panel.memory.usedBytes)}
                threshold={thresholdOf(panelMemoryNow)}
                sub={panel.memory.limitBytes ? `kullanabileceği ${formatBytes(panel.memory.limitBytes)}` : undefined}
              />
            }
          />
          <RateChart
            data={data}
            title="Gelen trafik"
            field="netRx"
            now={host.network.rxBps}
            sub="siteler, e-posta, DNS, FTP"
            formatTime={formatTime}
          />
          <RateChart
            data={data}
            title="Giden trafik"
            field="netTx"
            now={host.network.txBps}
            sub="siteler, e-posta, DNS, FTP"
            formatTime={formatTime}
          />
        </div>
      </section>
    </>
  );
}

export default function MonitoringPage() {
  const [range, setRange] = useState<MonitoringRange>("1h");
  const [data, setData] = useState<Monitoring | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const load = useCallback(async (target: MonitoringRange, isCurrent: () => boolean) => {
    try {
      const next = await api.monitoring(target);
      if (!isCurrent()) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (!isCurrent()) return;
      setDenied(err instanceof ApiError && err.status === 403);
      setError(err instanceof ApiError ? err.message : "Panele ulaşılamıyor.");
    }
  }, []);

  useEffect(() => {
    let current = true;
    const refresh = () => {
      // Görünmeyen sekme için ölçüm istenmez.
      if (!document.hidden) void load(range, () => current);
    };
    refresh();
    const timer = setInterval(refresh, range === "1h" ? 10_000 : 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [range, load]);

  if (denied) {
    return (
      <AppShell>
        <PageHeader title="Kaynak izleme" breadcrumb="Sunucu" />
        <Panel>
          <EmptyState
            icon={LockClosedIcon}
            title="Bu sayfa yalnız yöneticiye açık"
            text="Sitelerinizin durumunu Domainler sayfasında görebilirsiniz."
          />
        </Panel>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <PageHeader
        title="Kaynak izleme"
        breadcrumb="Sunucu"
        actions={<RangePicker options={RANGES} range={range} onChange={setRange} />}
      />
      <div className="sp-stack">
        {error && (
          <div role="alert">
            <Note tone="warn">
              {error}
              {data && ` Gösterilen son ölçüm: ${formatDateTime(data.panel.sampledAt)}. Yeniden deneniyor.`}
            </Note>
          </div>
        )}
        {data && data.range !== range && (
          <p role="status" className="sp-hint">
            Seçilen aralık okunuyor. Grafikler şimdilik önceki aralığı gösteriyor:{" "}
            {RANGES.find((item) => item.id === data.range)?.label}.
          </p>
        )}
        {data ? (
          <MonitoringView data={data} />
        ) : (
          !error && (
            <Panel>
              <LoadingRow label="Ölçümler okunuyor" />
            </Panel>
          )
        )}
        <AlertSettingsPanel />
      </div>
    </AppShell>
  );
}
