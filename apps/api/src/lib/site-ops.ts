import {
  createEntry,
  deleteEntries,
  deleteEntry,
  extractArchive,
  listDirectory,
  readFileContent,
  renameEntry,
  updateFileContent,
} from "./files.js";

/** İzole sitede işçinin çalıştırabildiği dosya işlemleri. Başka hiçbir işlev çağrılamaz. */
export const SITE_OPS = {
  createEntry,
  deleteEntries,
  deleteEntry,
  extractArchive,
  listDirectory,
  readFileContent,
  renameEntry,
  updateFileContent,
};

/** İşçiye giden ilk satır. Yükleme gövdesi ardından parça parça gelir. */
export interface SiteRequest {
  op: keyof typeof SITE_OPS | "upload" | "download";
  args: unknown[];
}
/** İşçiden dönen ilk satır. İndirmede ardından dosyanın kendisi gelir. */
export type SiteResponse = { ok: true; result: unknown } | { ok: false; status: number; error: string };
