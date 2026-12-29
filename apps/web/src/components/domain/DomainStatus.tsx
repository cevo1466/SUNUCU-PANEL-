"use client";

import type { Domain } from "@/lib/api";
import { Badge } from "@/components/ui/Bits";
import { useShell } from "@/components/layout/AppShell";

const DAY = 86_400_000;
export const sslDaysLeft = (domain: Domain): number | null => (domain.ssl_status && domain.ssl_expiry ? Math.floor((new Date(domain.ssl_expiry).getTime() - Date.now()) / DAY) : null);

/** Kurulumda sıradaki adım: ne eksik ve nerede tamamlanır. Yayın önce gelir, sertifika yayındaki siteyi doğrular. */
export function pendingStep(domain: Domain): { reason: string; action: string; tab: "nginx" | "ssl" } | null {
  if (!domain.nginx_deployed && !domain.publish_paused) return { reason: "Site henüz yayında değil", action: "Yayına al", tab: "nginx" };
  if (!domain.ssl_status) return { reason: "SSL sertifikası yok", action: "Sertifika al", tab: "ssl" };
  return null;
}

export const domainState = (domain: Domain): "ok" | "paused" | "pending" => (domain.publish_paused ? "paused" : pendingStep(domain) ? "pending" : "ok");

/** Durum yalnız dikkat isteyen bilgiyi ayrıca söyler; her şey yolundaysa iki rozet yeter. */
export function DomainStatusBadges({ domain }: { domain: Domain }) {
  const { user } = useShell();
  const days = sslDaysLeft(domain);
  return (
    <>
      {!domain.directory_exists && <Badge tone="err">Site klasörü yok</Badge>}
      {domain.publish_paused ? <Badge tone="warn">Yayın durduruldu</Badge> : domain.nginx_deployed ? <Badge tone="ok">Yayında</Badge> : <Badge tone="warn">Yayın ayarı eksik</Badge>}
      {!domain.ssl_status ? (
        <Badge tone="warn">SSL yok</Badge>
      ) : days !== null && days < 0 ? (
        <Badge tone="err">SSL süresi doldu</Badge>
      ) : days !== null && days < 21 ? (
        <Badge tone="warn">SSL {days} gün</Badge>
      ) : (
        <Badge tone="ok">SSL geçerli</Badge>
      )}
      {domain.shared_php && user?.role === "admin" && <Badge tone="warn">PHP ortak kullanıcıda</Badge>}
    </>
  );
}

export const runtimeText = (domain: Domain): string =>
  domain.runtime_type === "php" ? `PHP ${domain.php_version ?? "?"}` : domain.runtime_type === "proxy" ? `Ters vekil, port ${domain.proxy_port ?? "?"}` : domain.runtime_type === "app" ? "Uygulama" : "Statik site";
