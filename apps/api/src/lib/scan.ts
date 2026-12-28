import { runRoot } from "./root.js";

/**
 * Sitelerin dosyalarında ClamAV taraması ve karantina (ops/scripts/scan-ctl.py).
 * Raporlar ve karantina root'a ait dizindedir; panel onlara yalnız buradan ulaşır.
 */
const HOUR_MS = 3_600_000;

export const scanStatus = async () => JSON.parse(await runRoot(["scan-ctl.py", "status"]));
export const scanReport = async (id: string) => JSON.parse(await runRoot(["scan-ctl.py", "report", id]));
export const saveScanSchedule = (every: "off" | "daily" | "weekly", hour: number) => runRoot(["scan-ctl.py", "schedule"], { every, hour });
export const cancelScan = () => runRoot(["scan-ctl.py", "cancel"]);
export const removeScanner = () => runRoot(["scan-ctl.py", "remove"]);

/** Uzun sürerler; istek beklemez, ilerleme ve hata `status` içindeki `job` ile izlenir. */
export function startScan(target: { domain: string | null; path: string }, onError: (err: unknown) => void): void {
  runRoot(["scan-ctl.py", "scan"], target, 7 * HOUR_MS).catch(onError);
}
export function startSignatureUpdate(onError: (err: unknown) => void): void {
  runRoot(["scan-ctl.py", "update"], undefined, HOUR_MS).catch(onError);
}

export const quarantineFile = (report: string, index: number) => runRoot(["scan-ctl.py", "quarantine"], { report, index });
/** İkisi de dosyanın "alanadi/yol" biçimindeki asıl yerini döner. */
export const restoreFile = async (id: string) => (JSON.parse(await runRoot(["scan-ctl.py", "restore", id])) as { path: string }).path;
export const purgeFile = async (id: string) => (JSON.parse(await runRoot(["scan-ctl.py", "purge", id])) as { path: string }).path;
