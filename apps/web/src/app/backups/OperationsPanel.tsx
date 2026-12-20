"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Operations } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { Panel, PanelHead, PanelBody } from "@/components/ui/Panel";
import { Button, ButtonLink } from "@/components/ui/button";
import { Badge, Note } from "@/components/ui/Bits";
import { useToast } from "@/components/ui/Toast";

const tabs = ["Görevler", "Çöp kutusu", "Uzak kopyalar", "Kaynaklar", "İşlem geçmişi", "Geri yüklemeler"] as const;
const labels: Record<string,string> = { queued:"Sırada",running:"Çalışıyor",partial:"Kısmi",failed:"Başarısız",ok:"Tamamlandı",
  snapshot:"Yedek al",verify:"Doğrula",remote:"Uzak doğrulama" };

export function OperationsPanel({ refresh }: { refresh: () => void }) {
  const [tab, setTab] = useState<typeof tabs[number]>("Görevler");
  const [data, setData] = useState<Operations>();
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.processUsage>>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const revision = useRef(0);
  const running = useRef(false);
  const load = useCallback(async () => {
    const request = ++revision.current;
    try {
      const result = await api.operations();
      if (request !== revision.current) return;
      const next = result.jobs.some(j => j.state === "queued" || j.state === "running");
      if (running.current && !next) refresh();
      running.current = next;
      setData(result);
      setError("");
    } catch { setError("İşlemler okunamadı. Yeniden deneyin."); }
  }, [refresh]);

  useEffect(() => {
    void load();
    function changed() { running.current = true; setTab("Görevler"); void load(); }
    window.addEventListener("panel-jobs", changed);
    const timer = window.setInterval(() => { if (running.current && !document.hidden) void load(); }, 3000);
    return () => { window.clearInterval(timer); window.removeEventListener("panel-jobs", changed); };
  }, [load]);

  async function perform(fn: () => Promise<unknown>, title?: string) {
    setBusy(true);
    try {
      await fn();
      if (title) toast.ok(title);
      await load();
    } catch (err) { toast.error("İşlem tamamlanmadı", err instanceof ApiError ? err.message : "Tekrar deneyin."); }
    finally { setBusy(false); }
  }

  function choose(t: typeof tabs[number]) {
    setTab(t);
    if (t === "Kaynaklar") void perform(async () => setUsage(await api.processUsage()));
    else void load();
  }

  return <Panel>
    <PanelHead title="Yedekleme ve işlemler" actions={<Button size="sm" loading={busy} onClick={() => choose(tab)}>Yenile</Button>} />
    <PanelBody>
      <div className="sp-stack">
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}} role="group" aria-label="Yönetim görünümü">
          {tabs.map(t => <Button key={t} size="sm" variant={tab === t ? "primary":"secondary"} aria-pressed={tab===t} onClick={() => choose(t)}>{t}</Button>)}
        </div>
        {error && <Note tone="warn">{error}</Note>}
        {!data && !error && <p>İşlemler okunuyor…</p>}
        {data && tab === "Görevler" && <>
          <p>Son 30 görev. Sayfayı kapatsanız da sıraya alınan yedeklemeler sunucuda devam eder.</p>
          {!data.jobs.length && <Note>Henüz görev yok. Yukarıdan bir domain için yedek alabilirsiniz.</Note>}
          {data.jobs.map(j => <div key={j.id} style={{overflowWrap:"anywhere"}}>
            <Badge tone={j.state==="ok"?"ok":j.state==="failed"?"err":"warn"}>{labels[j.state]}</Badge>{" "}
            <strong>#{j.id} · {j.domain_name}</strong> · {labels[j.task]} · {formatDateTime(j.created_at)}
            {j.detail && <div className="sp-hint">{j.detail}</div>}
          </div>)}
        </>}
        {data && tab === "Çöp kutusu" && <>
          <Note>Öğeler 30 gün saklanır. Silinmiş domainler için kurtarma arşivini indirip ayrı bir ortamda açın. Temizliği bekleyenler otomatik silinmez.</Note>
          {!data.trash.length && <p>Çöp kutusu boş.</p>}
          {data.trash.map(item => <div key={item.id} style={{overflowWrap:"anywhere"}}>
            <strong>{item.domain_name}</strong> · {formatDateTime(item.created_at)} · {item.item}{" "}
            {item.state === "pending" && <Badge tone="warn">Temizlik bekliyor</Badge>}{" "}
            {item.kind === "domain" ? <ButtonLink size="sm" download href={"/api/operations/trash/"+item.id+"/archive"}>Arşivi indir</ButtonLink> :
              <Button size="sm" disabled={busy} onClick={() => void perform(() => api.restoreFile(item.id), "Dosya geri alındı")}>Geri al</Button>}
          </div>)}
        </>}
        {data && tab === "Uzak kopyalar" && <>
          <Note>{data.enabled ? "S3 uyumlu hedef tanımlı. Liste, yeniden indirilip içeriği karşılaştırılan kopyaları gösterir." :
            "Uzak hedef kapalı. Etkinleştirmek için kurulumdaki S3 ayarlarını tanımlayın."}</Note>
          {!data.remote.length && <p>Doğrulanmış uzak kopya yok.</p>}
          {data.remote.map(item => <div key={item.id} style={{overflowWrap:"anywhere"}}>
            <strong>{item.domain_name}</strong> · {item.archive} · {formatDateTime(item.verified_at)}{" "}
            <Button size="sm" disabled={busy || !data.enabled} onClick={() => void perform(async () => {
              await api.queue(item.domain_id,"remote",item.archive);
              setTab("Görevler");
            }, "Arşiv ve SQL doğrulaması sıraya alındı")}>Geri yüklemeyi sına</Button>
          </div>)}
        </>}
        {tab === "Kaynaklar" && <>
          <Note>Yalnızca çalışma dizini site altında olan süreçler ölçülür. Paylaşımlı PHP, veritabanı ve Nginx hariçtir. CPU yüzdesinde bir çekirdek %100’dür.</Note>
          {usage && <div className="sp-table-wrap"><table className="sp-table"><thead><tr><th>Domain</th><th>Süreç</th><th>CPU</th><th>Bellek</th><th>Disk</th></tr></thead>
            <tbody>{usage.items.map(u => <tr key={u.domain_name}><td>{u.domain_name}</td><td>{u.processes}</td><td>{u.processes ? "%"+u.cpu.toFixed(1) : "—"}</td><td>{u.processes ? formatBytes(u.rss) : "—"}</td><td>{u.bytes===null ? "—":formatBytes(u.bytes)}</td></tr>)}</tbody></table></div>}
        </>}
        {data && tab === "İşlem geçmişi" && <>
          <Note>Son 50 değişiklik isteği ve HTTP yanıt kodları. Arka plan görevinin sonucunu Görevler bölümünden kontrol edin.</Note>
          {data.activity.map(a => <div key={a.id} style={{overflowWrap:"anywhere"}}>{formatDateTime(a.created_at)} · <strong>{a.username ?? a.actor}</strong> · {a.action} {a.domain_id && " · #"+a.domain_id} · HTTP {a.status}</div>)}
        </>}
        {data && tab === "Geri yüklemeler" && <>
          <Note>Son 20 geri yüklemenin kurtarma konumları. Başarısız işlemlerde konumların varlığını kontrol edin. Eski veritabanları otomatik silinmez.</Note>
          {data.recoveries.map((r,i) => <div key={i} style={{overflowWrap:"anywhere"}}>{formatDateTime(r.started_at)} · <strong>{r.domain_name}</strong> · {labels[r.status]}<br/>
            {r.manifest.quarantine}
            {Object.entries(r.manifest.recovery_databases ?? {}).map(([name,db]) => <div key={name}>{name} → {db}</div>)}
          </div>)}
        </>}
      </div>
    </PanelBody>
  </Panel>;
}
