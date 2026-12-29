import type { ReactNode } from "react";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import type { Resource } from "@/lib/useResource";
import { Note } from "./Bits";
import { Panel, PanelBody } from "./Panel";
import { Button } from "./button";

/** Okunan verinin üç hali: iskelet, hata ve yeniden dene, içerik. Yenileme başarısızsa son okunan içerik kalır. */
export function Loaded<T>({ resource, rows = 4, bare = false, children }: { resource: Pick<Resource<T>, "data" | "error" | "loading" | "reload">; rows?: number; bare?: boolean; children: (data: T) => ReactNode }) {
  const { data, error, loading, reload } = resource;
  const failure = error && (
    <div role="alert">
      <Note tone={data === null ? "err" : "warn"}>
        <div className="sp-row" style={{ justifyContent: "space-between" }}>
          <span>{data === null ? error : `Yenilenemedi, son okunan bilgi görünüyor: ${error}`}</span>
          <Button size="sm" loading={loading} onClick={() => void reload()}>
            <ArrowPathIcon aria-hidden="true" />
            Yeniden dene
          </Button>
        </div>
      </Note>
    </div>
  );
  if (data === null) {
    if (failure) return failure;
    return bare ? <Skeleton rows={rows} /> : <Panel><PanelBody><Skeleton rows={rows} /></PanelBody></Panel>;
  }
  return (
    <>
      {failure}
      {children(data)}
    </>
  );
}

/** Gelecek satırların yerini tutar; ekran okuyucuya yalnız "Yükleniyor" denir. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="sp-skeleton" role="status">
      <span className="sp-visually-hidden">Yükleniyor</span>
      {Array.from({ length: rows }, (_, index) => <span key={index} style={{ width: `${[92, 74, 84, 61][index % 4]}%` }} aria-hidden="true" />)}
    </div>
  );
}
