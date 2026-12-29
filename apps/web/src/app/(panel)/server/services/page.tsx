"use client";

import { useState } from "react";
import {
  JobsPanel,
  ServerLogModal,
  ServerPageFrame,
  ServicesPanel,
  useServerHealth,
} from "@/components/features/server/Services";

/** Servis yönetimi: panelin servisleri ve zamanlanmış işler. */
export default function ServicesPage() {
  const state = useServerHealth();
  const [log, setLog] = useState<{ title: string; source: string } | null>(null);
  const showLog = (title: string, source: string) => setLog({ title, source });

  return (
    <ServerPageFrame title="Servis yönetimi" state={state}>
      {(state.health || !state.error) && (
        <>
          <ServicesPanel health={state.health} onLog={showLog} onChanged={state.load} />
          <JobsPanel health={state.health} onLog={showLog} />
        </>
      )}
      <ServerLogModal log={log} onClose={() => setLog(null)} />
    </ServerPageFrame>
  );
}
