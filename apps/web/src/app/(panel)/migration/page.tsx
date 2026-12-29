"use client";

import Link from "next/link";
import { ArrowsRightLeftIcon } from "@heroicons/react/24/outline";
import { formatDateTime } from "@/lib/format";
import { isBusy, KIND_TEXT, migrations, STATUS } from "@/lib/migrations";
import { useResource } from "@/lib/useResource";
import { PageHeader } from "@/components/layout/AppShell";
import { NewMigration } from "@/components/features/migration/ArchiveInbox";
import { Badge, EmptyState } from "@/components/ui/Bits";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function MigrationsPage() {
  const data = useResource(migrations.list, 15_000);
  return (
    <>
      <PageHeader title="Taşıma Merkezi" sub="cPanel, Plesk, DirectAdmin veya başka bir Studio Panel yedeğinden site taşıyın. Eski sunucu, siz DNS'i çevirene kadar yayında kalır." />
      <Loaded resource={data} rows={5}>
        {({ migrations: list, inbox }) => (
          <div className="sp-stack">
            <Panel><PanelHead title="Yeni taşıma" note="Yedeği yükleyin, seçin ve okutun" /><PanelBody><NewMigration inbox={inbox} onChange={data.reload} /></PanelBody></Panel>
            <Panel>
              <PanelHead title="Taşımalar" />
              <PanelBody flush>
                {list.length === 0 ? <EmptyState icon={ArrowsRightLeftIcon} title="Henüz taşıma yok" text="Tek site, müşteri hesabı ya da birden çok site aynı yoldan taşınır." /> : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Taşıma</th><th>Kaynak</th><th>Durum</th><th className="sp-num">Site</th><th>Başlangıç</th></tr></thead>
                      <tbody>
                        {list.map((item) => (
                          <tr key={item.id}>
                            <td style={{ overflowWrap: "anywhere" }}><Link className="sp-link" href={`/migration/${item.id}`} translate="no">{item.files.map((file) => file.name).join(", ")}</Link></td>
                            <td data-label="Kaynak">{item.kind ? (KIND_TEXT[item.kind] ?? item.kind) : "Belirlenmedi"}</td>
                            <td data-label="Durum"><Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>{isBusy(item.status) && item.progress && <div className="sp-hint">{item.progress.text}</div>}{item.error && <div className="sp-field-error">{item.error}</div>}</td>
                            <td data-label="Site" className="sp-num">{item.domains}</td>
                            <td data-label="Başlangıç">{formatDateTime(item.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </div>
        )}
      </Loaded>
    </>
  );
}
