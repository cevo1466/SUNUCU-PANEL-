"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { GlobeAltIcon, MagnifyingGlassIcon, PlusIcon } from "@heroicons/react/24/outline";
import { api, type DiskUsageResponse, type Domain, type DomainDeletePreview } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { matches } from "@/lib/search";
import { useAction } from "@/lib/useResource";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { AddDomainDialog, AddSubdomainDialog, usePreview } from "@/components/domain/DomainDialogs";
import { DomainRow } from "@/components/domain/DomainRow";
import { domainState } from "@/components/domain/DomainStatus";
import { EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

const OPEN_KEY = "studio-panel:open-site";
const FILTERS = { all: "Bütün durumlar", ok: "Yayında", pending: "Bekleyen adımı var", paused: "Yayın durduruldu" } as const;

export default function DomainsPage() {
  const { domains, domainsError, reloadDomains, user, domain: current } = useShell();
  const isAdmin = user?.role === "admin";
  const canCreateDomain = isAdmin || (!user?.member && user?.rights?.domain_create === true);
  const canAddSub = isAdmin || (!user?.member && user?.rights?.subdomains !== false);
  const canDeleteDomain = useCallback(
    (item: Domain) => {
      if (isAdmin) return true;
      if (user?.member) return false;
      return item.parent_id ? user?.rights?.subdomains !== false : user?.rights?.domain_delete === true;
    },
    [isAdmin, user],
  );

  const toast = useToast();
  const { run } = useAction();
  const preview = usePreview();
  const [adding, setAdding] = useState(false);
  const [parent, setParent] = useState<Domain | null>(null);
  const [deleting, setDeleting] = useState<Domain | null>(null);
  const [deletePreview, setDeletePreview] = useState<DomainDeletePreview | null>(null);
  const [pausing, setPausing] = useState<Domain | null>(null);
  const [disk, setDisk] = useState<DiskUsageResponse | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  // undefined: henüz seçilmedi, son kullanılan site açık gelir. null: bilerek kapatıldı.
  const [open, setOpen] = useState<number | null | undefined>(undefined);

  // Ölçüm klasörü gerçekten gezdiği için yavaştır; liste onu beklemez.
  useEffect(() => {
    api.domainsDiskUsage(false).then(setDisk, () => undefined);
  }, []);
  useEffect(() => {
    if (sessionStorage.getItem(OPEN_KEY) === "0") setOpen(null);
  }, []);
  // Panel özetindeki bağlantılar: ?new=1 ekleme penceresini, ?durum= süzgeci açar.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search), state = wanted.get("durum");
    if (wanted.get("new") && canCreateDomain) setAdding(true);
    if (state && state in FILTERS) setFilter(state as keyof typeof FILTERS);
  }, [canCreateDomain]);

  useEffect(() => {
    if (!deleting) {
      setDeletePreview(null);
      return;
    }
    let cancelled = false;
    api.domainDeletePreview(deleting.id).then(
      (res) => !cancelled && setDeletePreview(res),
      () => !cancelled && setDeletePreview(null),
    );
    return () => {
      cancelled = true;
    };
  }, [deleting]);

  const toggle = useCallback((id: number, isOpen: boolean) => {
    setOpen(isOpen ? null : id);
    sessionStorage.setItem(OPEN_KEY, isOpen ? "0" : "1");
  }, []);

  const usage = useMemo(() => new Map((disk?.items ?? []).map((item) => [item.id, item])), [disk]);
  // Alt alan adı, bağlı olduğu alan adının hemen altında durur.
  const ordered = useMemo(() => {
    const roots = (domains ?? []).filter((item) => !item.parent_id || !domains!.some((other) => other.id === item.parent_id));
    return roots.flatMap((root) => [root, ...domains!.filter((item) => item.parent_id === root.id)]);
  }, [domains]);
  const shown = ordered.filter((item) => (filter === "all" || domainState(item) === filter) && matches(query, item.domain_name, item.customer_email));
  const pages = usePages(shown, 25, `${query}|${filter}`);
  const openId = open === undefined ? (current?.id ?? null) : open;

  const publish = (domain: Domain) =>
    run(async () => {
      await api.setPublishPaused(domain.id, !domain.publish_paused);
      await reloadDomains();
    }, domain.publish_paused ? `${domain.domain_name} yeniden yayında` : `${domain.domain_name} yayını durduruldu`);

  async function remove(domain: Domain) {
    const result = await run(() => api.deleteDomain(domain.id, domain.domain_name));
    if (!result) return;
    await reloadDomains();
    if (result.cleanup_status === "pending") toast.info(`${domain.domain_name} silindi`, "Bazı dosyalar temizleme kuyruğuna alındı ve birazdan kaldırılacak.");
    else toast.ok(`${domain.domain_name} silindi`);
  }

  const addButton = canCreateDomain && (
    <Button variant="primary" onClick={() => setAdding(true)}>
      <PlusIcon aria-hidden="true" />
      Alan adı ekle
    </Button>
  );

  const deleteSummaryItems = deletePreview
    ? [
        deletePreview.disk_bytes !== null ? `Site dosyaları (${formatBytes(deletePreview.disk_bytes)})` : "Site klasörü ve dosyaları",
        deletePreview.counts.databases > 0 ? `${deletePreview.counts.databases} veritabanı` : null,
        deletePreview.counts.mail > 0 ? `${deletePreview.counts.mail} e-posta kutusu` : null,
        deletePreview.counts.ftp > 0 ? `${deletePreview.counts.ftp} FTP hesabı` : null,
        deletePreview.counts.cron > 0 ? `${deletePreview.counts.cron} zamanlanmış görev` : null,
        deletePreview.counts.aliases > 0 ? `${deletePreview.counts.aliases} ek alan adı (alias)` : null,
        deletePreview.counts.backups > 0 ? `${deletePreview.counts.backups} yerel yedek arşivi` : null,
        deletePreview.counts.apps > 0 ? `${deletePreview.counts.apps} bağlı uygulama eşleşmesi` : null,
        deletePreview.counts.windows_sites > 0 ? `${deletePreview.counts.windows_sites} Windows IIS site kaydı` : null,
      ].filter((item): item is string => Boolean(item))
    : [];

  return (
    <>
      <PageHeader
        title="Alan adları"
        sub={domains && disk ? `${domains.length} alan adı, toplam ${formatBytes(disk.total_bytes)} disk${disk.total_count > disk.measured_count ? ` (${disk.total_count - disk.measured_count} tanesi ölçülemedi)` : ""}` : undefined}
        actions={addButton}
      />
      <div className="sp-stack">
        {domainsError && <Note tone="warn">{domainsError}</Note>}
        {domains === null ? (
          <Panel><PanelBody><Skeleton rows={6} /></PanelBody></Panel>
        ) : domains.length === 0 ? (
          <Panel>
            <PanelBody flush>
              <EmptyState
                icon={GlobeAltIcon}
                title="Henüz alan adı yok"
                text={
                  canCreateDomain
                    ? "İlk alan adınızı ekleyince site klasörü, önerilen DNS kayıtları ve barındırma ayarları otomatik hazırlanır."
                    : "Hosting sağlayıcınız size bir alan adı bağladığında veya paketinizde alan adı ekleme izni açıldığında burada görünür."
                }
                action={addButton || undefined}
              />
            </PanelBody>
          </Panel>
        ) : (
          <>
            <div className="sp-toolbar">
              <div className="sp-toolbar-search">
                <MagnifyingGlassIcon aria-hidden="true" />
                <input className="sp-input" type="search" placeholder="Alan adı veya müşteri ara" aria-label="Alan adı veya müşteri ara" value={query} onChange={(event) => setQuery(event.target.value)} />
              </div>
              <select className="sp-select" aria-label="Duruma göre süz" value={filter} onChange={(event) => setFilter(event.target.value as keyof typeof FILTERS)}>
                {Object.entries(FILTERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <span className="sp-toolbar-end sp-hint" role="status">{shown.length === domains.length ? `${domains.length} alan adı` : `${domains.length} alan adından ${shown.length} tanesi`}</span>
            </div>
            {shown.length === 0 ? (
              <Panel><PanelBody flush><EmptyState icon={MagnifyingGlassIcon} title="Eşleşen alan adı yok" action={<Button onClick={() => { setQuery(""); setFilter("all"); }}>Süzgeci temizle</Button>} /></PanelBody></Panel>
            ) : (
              <ul className="sp-stack sp-site-list">
                {pages.items.map((item) => (
                  <DomainRow
                    key={item.id}
                    domain={item}
                    disk={usage.get(item.id)}
                    open={openId === item.id}
                    onToggle={() => toggle(item.id, openId === item.id)}
                    onPreview={() => void preview.open(item)}
                    onPublish={() => (item.publish_paused ? void publish(item) : setPausing(item))}
                    onSubdomain={canAddSub && !item.parent_id ? () => setParent(item) : undefined}
                    onDelete={canDeleteDomain(item) ? () => setDeleting(item) : undefined}
                  />
                ))}
              </ul>
            )}
            <Pager {...pages} />
          </>
        )}
      </div>

      {canCreateDomain && <AddDomainDialog open={adding} onClose={() => setAdding(false)} onAdded={setOpen} />}
      <AddSubdomainDialog parent={parent} onClose={() => setParent(null)} onAdded={setOpen} />
      <ConfirmDialog
        open={pausing !== null}
        onClose={() => setPausing(null)}
        onConfirm={async () => { if (pausing) await publish(pausing); }}
        title={`${pausing?.domain_name} yayını durdurulsun mu?`}
        confirmLabel="Yayını durdur"
        description="Ziyaretçiler “yayın durduruldu” sayfasını görür. Dosyalar, posta ve DNS çalışmaya devam eder; yayını istediğiniz an sürdürebilirsiniz."
      />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={async () => { if (deleting) await remove(deleting); }}
        title={`${deleting?.domain_name} silinsin mi?`}
        confirmLabel="Alan adını sil"
        confirmPhrase={deleting?.domain_name}
        busyText="Dosyalar ve kayıtlar siliniyor. Pencereyi kapatmayın."
        description={
          <div className="sp-stack">
            <p>
              Sitenin dosyaları, posta kutuları, veritabanları, FTP hesapları, DNS kayıtları ve bu sunucudaki yedekleri kalıcı olarak silinir.{" "}
              <strong>Geri alınamaz.</strong> Sunucu dışındaki yedekler durur.
            </p>
            {deletePreview && deletePreview.counts.subdomains > 0 && (
              <Note tone="warn">
                Bu alan adına bağlı <strong>{deletePreview.counts.subdomains} alt alan adı</strong> bulunuyor. Önce alt alan adlarını silmeniz gerekir.
              </Note>
            )}
            {deleteSummaryItems.length > 0 && (
              <div>
                <strong>Kalıcı olarak silinecek veriler:</strong>
                <ul style={{ margin: "6px 0 0 18px" }}>
                  {deleteSummaryItems.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        }
      />
    </>
  );
}
