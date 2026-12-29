"use client";

import { useEffect, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { Button } from "./button";

/** Uzun listeyi sayfalara böler. `resetKey` (arama, süzgeç) değişince ilk sayfaya döner. */
export function usePages<T>(rows: T[], size = 25, resetKey = "") {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey]);
  const pages = Math.max(1, Math.ceil(rows.length / size)), at = Math.min(page, pages - 1);
  return { items: rows.slice(at * size, (at + 1) * size), page: at, pages, total: rows.length, size, setPage };
}

export function Pager({ page, pages, total, size, setPage }: { page: number; pages: number; total: number; size: number; setPage: (page: number) => void }) {
  if (pages < 2) return null;
  return (
    <nav className="sp-toolbar" aria-label="Sayfalar">
      <span className="sp-hint" role="status">
        {total} kayıttan {page * size + 1}–{Math.min(total, (page + 1) * size)} arası
      </span>
      <div className="sp-toolbar-end sp-row">
        <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeftIcon aria-hidden="true" />Önceki</Button>
        <Button size="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Sonraki<ChevronRightIcon aria-hidden="true" /></Button>
      </div>
    </nav>
  );
}
