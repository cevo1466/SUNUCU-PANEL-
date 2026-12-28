"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type NodeDnsPreview } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

const errorText = (err: unknown) => (err instanceof Error ? err.message : "Bilinmeyen hata.");

/** Uygulaması uzak sunucuda olan alan adının DNS ve sertifika durumu. */
export function NodeDns({ domainId }: { domainId: number }) {
  const toast = useToast();
  const [preview, setPreview] = useState<NodeDnsPreview | null>(null);
  const [confirm, setConfirm] = useState<"switch" | "restore" | null>(null);
  const [issuing, setIssuing] = useState(false);
  const load = useCallback(() => api.nodeDns(domainId).then((result) => setPreview(result.preview), () => undefined), [domainId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!preview) return null;
  const { site, address } = preview;

  async function apply() {
    try {
      const result = await api.setNodeDns(domainId, confirm!);
      setPreview(result.preview);
      toast.ok(confirm === "switch" ? "DNS uzak sunucuya çevrildi" : "DNS eski adresine döndü", preview!.domain_name);
    } catch (err) {
      toast.error("DNS değiştirilemedi", errorText(err));
      throw err;
    }
  }
  async function issue() {
    setIssuing(true);
    try {
      setPreview((await api.issueNodeCertificate(domainId)).preview);
      toast.ok("Sertifika alındı", preview!.domain_name);
    } catch (err) {
      toast.error("Sertifika alınamadı", errorText(err));
      await load();
    } finally {
      setIssuing(false);
    }
  }

  return (
    <div className="sp-stack">
      <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <strong>{preview.server_name}</strong>
        <Badge tone={site?.published ? "ok" : "warn"}>{site?.published ? "Uzak sunucuda yayında" : "Uzak sunucuda yayında değil"}</Badge>
        <Badge tone={site?.https ? "ok" : "warn"}>
          {site?.https ? `HTTPS: ${formatDateTime(site.https.expires_at)} tarihine kadar` : "Uzak sunucuda sertifika yok"}
        </Badge>
        <Badge tone={preview.switched ? "ok" : "neutral"}>{preview.switched ? "Ziyaretçi doğrudan gidiyor" : "Bu panel üzerinden aktarılıyor"}</Badge>
      </div>
      {preview.problem && <Note tone="warn">{preview.problem}</Note>}
      {site?.certificate_error && !site.https && (
        <Note tone="warn">
          Son sertifika denemesi başarısız: {site.certificate_error}
          {site.next_try_at && ` Kendiliğinden yeniden denenecek: ${formatDateTime(site.next_try_at)}.`}
        </Note>
      )}
      {preview.switched ? (
        <p className="sp-hint">Panel kapansa da site açık kalır. Sertifikayı uzak sunucu kendisi yeniler.</p>
      ) : (
        <Note>
          Site şu an çalışıyor ama ziyaretçiler önce bu panelin sunucusuna geliyor; panel kapanırsa site de kapanır. DNS&apos;i çevirince
          ziyaretçiler doğrudan {preview.server_name} sunucusuna gider.
          {preview.managed_by.length === 0 && address && (
            <>
              {" "}
              Bu alan adının DNS&apos;i panelden yönetilmiyor: DNS sağlayıcınızda <span className="sp-mono">@</span> ve{" "}
              <span className="sp-mono">www</span> A kayıtlarını <span className="sp-mono">{address}</span> yapın.
            </>
          )}
        </Note>
      )}
      <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
        {!preview.switched && preview.managed_by.length > 0 && (
          <Button variant="primary" disabled={Boolean(preview.problem)} onClick={() => setConfirm("switch")}>
            DNS&apos;i uzak sunucuya çevir
          </Button>
        )}
        {preview.can_restore && (
          <Button variant="secondary" onClick={() => setConfirm("restore")}>
            DNS&apos;i geri al
          </Button>
        )}
        {site && !site.https && (
          <Button variant="secondary" loading={issuing} onClick={() => void issue()}>
            Sertifikayı şimdi dene
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={apply}
        title={confirm === "switch" ? "DNS uzak sunucuya çevrilsin mi?" : "DNS eski adresine dönsün mü?"}
        description={
          confirm === "switch"
            ? `${preview.changes.map((change) => `${change.name}: ${change.from} → ${change.to}`).join(", ")}. E-posta ve diğer kayıtlar değişmez.`
            : "Web kayıtları değişiklikten önceki değerine döner; ziyaretçiler yeniden bu panel üzerinden aktarılır."
        }
        confirmLabel={confirm === "switch" ? "DNS'i çevir" : "Geri al"}
        destructive={false}
      />
    </div>
  );
}
