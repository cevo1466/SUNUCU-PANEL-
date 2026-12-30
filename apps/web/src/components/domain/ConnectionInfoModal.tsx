"use client";

import type { Domain, DomainOverview } from "@/lib/api";
import type { DomainTab } from "@/lib/domain-tabs";
import { runtimeText } from "./DomainStatus";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Modal } from "@/components/ui/Modal";
import { Note } from "@/components/ui/Bits";

export function ConnectionInfoModal({
  open,
  onClose,
  domain,
  overview,
  allowedTabs,
  onOpenTab,
}: {
  open: boolean;
  onClose: () => void;
  domain: Domain;
  overview: DomainOverview | null;
  allowedTabs: Set<DomainTab>;
  onOpenTab: (tab: DomainTab) => void;
}) {
  const isWindows = domain.hosting_platform === "windows";
  const host = overview?.server_ip ?? domain.domain_name;
  const siteUrl = `${domain.ssl_status ? "https" : "http"}://${domain.domain_name}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Bağlantı bilgileri"
      footer={
        <>
          {allowedTabs.has("ftp") && (
            <Button
              onClick={() => {
                onClose();
                onOpenTab("ftp");
              }}
            >
              FTP hesapları
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Kapat
          </Button>
        </>
      }
    >
      <div className="sp-stack">
        <Note tone="info">
          Güvenlik gereği parolalar saklanmaz ve bu ekranda gösterilmez. FTP veya veritabanı parolasını ilgili yönetim ekranından yenileyebilirsiniz.
        </Note>
        <dl className="sp-facts">
          <div>
            <dt>Web adresi</dt>
            <dd className="sp-row">
              <span className="sp-mono" translate="no">{siteUrl}</span>
              <CopyButton size="sm" text={siteUrl} label="Adresi kopyala" />
            </dd>
          </div>
          <div>
            <dt>Platform</dt>
            <dd>{isWindows ? "Windows Hosting (Microsoft IIS)" : `Linux Hosting · ${runtimeText(domain)}`}</dd>
          </div>
          <div>
            <dt>Site kökü</dt>
            <dd className="sp-row">
              <span className="sp-mono" translate="no">{overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")}</span>
              <CopyButton size="sm" text={overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")} label="Yolu kopyala" />
            </dd>
          </div>
          {overview?.server_ip && (
            <div>
              <dt>Sunucu IP adresi</dt>
              <dd className="sp-row">
                <span className="sp-mono" translate="no">{overview.server_ip}</span>
                <CopyButton size="sm" text={overview.server_ip} label="IP kopyala" />
              </dd>
            </div>
          )}
          {overview?.system_user && (
            <div>
              <dt>{isWindows ? "Application Pool" : "Sistem kullanıcısı"}</dt>
              <dd className="sp-mono" translate="no">{overview.system_user}</dd>
            </div>
          )}
          {allowedTabs.has("ftp") && (
            <div>
              <dt>FTP / FTPS sunucusu</dt>
              <dd className="sp-row">
                <span className="sp-mono" translate="no">{host} · Port 21</span>
                <CopyButton size="sm" text={host} label="Sunucuyu kopyala" />
              </dd>
            </div>
          )}
          {(allowedTabs.has("databases") || allowedTabs.has("mssql")) && (
            <div>
              <dt>Veritabanı sunucusu</dt>
              <dd className="sp-mono" translate="no">{isWindows ? "MSSQL (localhost, 1433)" : "localhost (3306 / 5432)"}</dd>
            </div>
          )}
        </dl>
      </div>
    </Modal>
  );
}
