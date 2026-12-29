import { request } from "./api";

export interface PhpExtension { name: string; installed: boolean; enabled: boolean; locked: boolean; needs: string[]; needed_by: string[] }
export interface PhpVersion { id: string; name: string; full: string; enabled: boolean; sites: string[]; builtin: string[]; extensions: PhpExtension[]; support: { bugfix: string; security: string } | null }
const put = (path: string, enabled: boolean) => request<unknown>(path, { method: "PUT", body: JSON.stringify({ enabled }) });
export const serverPhp = {
  read: () => request<{ default: string; versions: PhpVersion[] }>("/api/php"),
  version: (name: string, enabled: boolean) => put(`/api/php/${name}`, enabled),
  extension: (version: string, name: string, enabled: boolean) => put(`/api/php/${version}/extensions/${name}`, enabled),
};
