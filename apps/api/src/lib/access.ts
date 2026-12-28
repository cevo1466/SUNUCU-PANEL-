import type { FastifyInstance } from "fastify";
import { GuardError } from "./guard.js";
import { runRoot } from "./root.js";

/**
 * Sitelere ve panel girişine IP ve ülke kuralları (ops/scripts/access-ctl.py).
 * Kuralların aslı sunucudadır; siteler panel kapalıyken de kurala uyar.
 */
export interface AccessPolicy {
  countries: "any" | "only" | "except";
  codes: string[];
  allow: string[];
  deny: string[];
}
interface Verdict {
  allowed: boolean;
  /** Bilinmiyorsa boş. */
  country: string;
}
interface Saved {
  sites: Record<string, AccessPolicy>;
  panel: AccessPolicy | null;
  geo: { month: string; at: number; ranges: number } | null;
}

const SCRIPT = "access-ctl.py";
const saved = async () => JSON.parse(await runRoot([SCRIPT, "status"])) as Saved;

export async function accessStatus(fastify: FastifyInstance) {
  const [state, { rows }] = await Promise.all([
    saved(),
    fastify.pg.query<{ domain_name: string }>("SELECT domain_name FROM domains ORDER BY domain_name"),
  ]);
  return {
    geo: state.geo,
    panel: state.panel,
    sites: rows.map(({ domain_name: domain }) => ({ domain, policy: state.sites[domain.toLowerCase()] ?? null })),
  };
}

export const accessStats = async () => JSON.parse(await runRoot([SCRIPT, "stats"])) as unknown;
export const testAccess = async (policy: AccessPolicy, ip: string) => JSON.parse(await runRoot([SCRIPT, "test"], { policy, ip })) as Verdict;
export const setSiteAccess = (domain: string, policy: AccessPolicy | null) => runRoot([SCRIPT, "site"], { domain, policy });
export const updateCountries = async () => {
  await runRoot([SCRIPT, "update"], undefined, 200_000);
};
/** Güvenlik duvarının port kuralında kullanacağı ülkelerin aralıklarını hazırlar. */
export const prepareCountries = (codes: string[]) => runRoot([SCRIPT, "lists", ...codes]);

let panelRule: boolean | null = null;

/** Yönetici kendini dışarıda bırakacak kuralı kaydedemez. */
export async function setPanelAccess(policy: AccessPolicy | null, ip: string): Promise<void> {
  if (policy && !(await testAccess(policy, ip)).allowed) {
    throw new GuardError(`Bu kuralla kendiniz de giremezsiniz: şu anki adresiniz ${ip} izinli değil. Adresinizi izin verilenlere ekleyin.`, 409);
  }
  panelRule = null;
  await runRoot([SCRIPT, "panel"], { policy });
}

/**
 * Bu adresten panele girilebilir mi. Kural yoksa (varsayılan) betik yalnız bir kez çalışır.
 * Sunucuda `panel-off` ile kapatılan kural, kural varken her girişte sorulduğu için hemen kalkar.
 */
export async function panelLoginAllowed(ip: string): Promise<boolean> {
  panelRule ??= (await saved()).panel !== null;
  if (!panelRule) return true;
  return (JSON.parse(await runRoot([SCRIPT, "panel-check", ip])) as Verdict).allowed;
}
