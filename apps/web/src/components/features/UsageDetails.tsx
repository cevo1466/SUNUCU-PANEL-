"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AccountUsage, type UsageLevel, type UsagePart } from "@/lib/api";
import { formatCount, formatBytes, formatDateTime, percentOf } from "@/lib/format";
import { Badge, LoadingRow, Meter, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";

const PARTS: Array<[UsagePart, string]> = [
  ["web", "Site dosyaları"],
  ["mail", "Posta kutuları"],
  ["mysql", "MariaDB veritabanları"],
  ["postgres", "PostgreSQL veritabanları"],
  ["apps", "Uygulama dosyaları"],
  ["volumes", "Uygulama verileri"],
];
/** Pakete sayılmaz: günlük ve yedeği panel tutar, FTP klasörleri site dosyalarının içindedir. */
const EXTRA: Array<[UsagePart, string]> = [
  ["ftp", "FTP klasörleri (site dosyalarının içinde)"],
  ["logs", "Site günlükleri"],
  ["backups", "Yedekler"],
];
const threshold = (level: UsageLevel) => (level === "full" || level === "critical" ? "err" : level === "warning" ? "warn" : "ok");

function Bar({ label, used, limit, level, text }: { label: string; used: number; limit: number | null; level: UsageLevel; text: (value: number) => string }) {
  return (
    <Meter
      label={label}
      percent={limit ? percentOf(used, limit) : null}
      valueText={limit ? `${text(used)} / ${text(limit)}` : `${text(used)} · sınırsız`}
      threshold={threshold(level)}
    />
  );
}

function Enforcement({ enforced }: { enforced: boolean }) {
  return enforced ? <Badge tone="ok">Sınır uygulanıyor</Badge> : <Badge tone="warn">Yalnız ölçülüyor</Badge>;
}

const count = (value: number) => formatCount(value);

/** Hesabın kullanımı. `customerId` yoksa oturumun kendi hesabı. */
export function UsageDetails({ customerId }: { customerId?: number }) {
  const [data, setData] = useState<AccountUsage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (refresh: boolean) => {
      setBusy(true);
      setProblem(null);
      try {
        setData(await (customerId ? api.customerUsage(customerId, refresh) : api.accountUsage(refresh)));
      } catch (err) {
        setProblem(err instanceof ApiError ? err.message : "Panele ulaşılamadı.");
      } finally {
        setBusy(false);
      }
    },
    [customerId],
  );
  useEffect(() => {
    void load(false);
  }, [load]);

  if (!data) return problem ? <Note tone="warn">{problem}</Note> : <LoadingRow label="Kullanım ölçülüyor" />;
  const { disk, inodes, traffic, parts, group } = data;
  const first = data.history[0];
  return (
    <div className="sp-stack">
      {problem && <Note tone="warn">{problem}</Note>}
      {disk.level === "full" && (
        <Note tone="warn">
          Disk doldu. {disk.enforced ? "Yeni dosya yazılamaz, gelen postalar gönderende bekler." : "Panelden dosya yüklenemez."} Var olan
          dosyalar silinmedi; yer açın veya paketi yükseltin.
        </Note>
      )}
      {traffic.paused && <Note tone="warn">Aylık trafik dolduğu için siteler durduruldu. Yeni ayda veya paket yükseltilince kendiliğinden açılır.</Note>}
      <Bar label={disk.complete ? "Disk" : "Disk (bir bölümü ölçülemedi, en az)"} used={disk.bytes} limit={disk.limit} level={disk.level} text={formatBytes} />
      {disk.limit !== null && <div><Enforcement enforced={disk.enforced} /></div>}
      {inodes.used !== null && <Bar label="Dosya sayısı" used={inodes.used} limit={inodes.limit} level={inodes.level} text={count} />}
      <Bar label="Bu ayki trafik" used={traffic.bytes} limit={traffic.limit} level={traffic.level} text={formatBytes} />
      {traffic.limit !== null && (
        <p className="sp-hint">{traffic.policy === "pause" ? "Trafik dolunca siteler ay sonuna dek durdurulur." : "Trafik dolunca yalnız uyarı verilir."}</p>
      )}
      {group && <p className="sp-hint">Yukarıdaki toplamlar {group.customers} müşterinizi de içerir. Aşağıdaki bölümler yalnız kendi hesabınızındır.</p>}
      {parts && (
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead>
              <tr>
                <th>Bölüm</th>
                <th>Alan</th>
              </tr>
            </thead>
            <tbody>
              {PARTS.map(([key, label]) => (
                <tr key={key}>
                  <td data-label="Bölüm">{label}</td>
                  <td data-label="Alan">{parts[key] === null ? "Ölçülemedi" : formatBytes(parts[key])}</td>
                </tr>
              ))}
              {EXTRA.map(([key, label]) => (
                <tr key={key}>
                  <td data-label="Bölüm">
                    {label} <span className="sp-hint">pakete sayılmaz</span>
                  </td>
                  <td data-label="Alan">{parts[key] === null ? "Ölçülemedi" : formatBytes(parts[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.months.length > 0 && (
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead>
              <tr>
                <th>Ay</th>
                <th>Trafik</th>
                <th>İstek</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map((row) => (
                <tr key={row.month}>
                  <td data-label="Ay">{row.month}</td>
                  <td data-label="Trafik">{formatBytes(row.bytes)}</td>
                  <td data-label="İstek">{count(row.requests)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="sp-hint">
        {data.history.length > 1 && `${first.day} tarihinde ${formatBytes(first.bytes)} idi. `}
        Son ölçüm: {formatDateTime(data.measured_at)}.
      </p>
      <div>
        <Button size="sm" loading={busy} disabled={busy} onClick={() => void load(true)}>
          Yeniden ölç
        </Button>
      </div>
    </div>
  );
}
