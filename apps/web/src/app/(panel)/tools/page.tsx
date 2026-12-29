"use client";

import { useState } from "react";
import Link from "next/link";
import { MagnifyingGlassIcon, WrenchScrewdriverIcon } from "@heroicons/react/24/outline";
import { isNavItemVisible, TOOL_GROUPS } from "@/lib/nav";
import { matches } from "@/lib/search";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { EmptyState } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

/** Sunucunun seyrek kullanılan bütün araçları: aranabilir, gruplu dizin. */
export default function ToolsPage() {
  const { user, appsModule } = useShell();
  const [query, setQuery] = useState("");
  if (user && user.role !== "admin") return <><PageHeader title="Araçlar ve ayarlar" /><Panel><EmptyState icon={WrenchScrewdriverIcon} title="Bu sayfa yalnız yöneticiye açık" /></Panel></>;
  const groups = TOOL_GROUPS.map((group) => ({ ...group, items: group.items.filter((item) => isNavItemVisible(item, user, appsModule) && matches(query, item.label, item.description, group.title, ...item.keywords)) })).filter((group) => group.items.length > 0);
  return (
    <>
      <PageHeader title="Araçlar ve ayarlar" sub="Sunucunun tamamını etkileyen ayarlar" />
      <div className="sp-stack">
        <div className="sp-toolbar">
          <div className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><input className="sp-input" type="search" aria-label="Araç ara" placeholder="Araç veya ayar ara" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <span className="sp-toolbar-end" role="status">{groups.reduce((sum, group) => sum + group.items.length, 0)} araç</span>
        </div>
        {groups.length === 0 ? <Panel><EmptyState title="Bu aramaya uyan araç yok" text="Bir siteye ait ayarları alan adının sayfasında bulabilirsiniz." action={<Button onClick={() => setQuery("")}>Aramayı temizle</Button>} /></Panel> : (
          <div className="sp-tools">
            {groups.map((group) => (
              <Panel key={group.title}>
                <PanelHead title={group.title} />
                <PanelBody flush>
                  <ul className="sp-tool-list">
                    {group.items.map((item) => <li key={item.href}><Link className="sp-tool" href={item.href}><item.icon aria-hidden="true" /><span><span className="sp-tool-name">{item.label}</span>{item.description && <span className="sp-hint">{item.description}</span>}</span></Link></li>)}
                  </ul>
                </PanelBody>
              </Panel>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
