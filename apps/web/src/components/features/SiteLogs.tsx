"use client";

import { useCallback, useState } from "react";
import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { api } from "@/lib/api";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { LogView } from "@/components/ui/LogView";
import { RangePicker } from "@/components/chart/ResourceCharts";

const TYPES = [
  { id: "access" as const, label: "Ziyaretler" },
  { id: "error" as const, label: "Hatalar" },
];

export function SiteLogs({ domainId }: { domainId: number }) {
  const [type, setType] = useState<"access" | "error">("access");
  const load = useCallback(() => api.siteLog(domainId, type), [domainId, type]);

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <DocumentTextIcon aria-hidden="true" />
            Site günlüğü
          </>
        }
        actions={<RangePicker label="Günlük türü" options={TYPES} range={type} onChange={setType} />}
      />
      <PanelBody>
        <LogView label={type === "access" ? "Ziyaret günlüğü" : "Hata günlüğü"} load={load} />
      </PanelBody>
    </Panel>
  );
}
