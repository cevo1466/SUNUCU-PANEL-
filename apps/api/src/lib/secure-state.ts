import fs from "node:fs/promises";
import path from "node:path";
import { BackupError } from "./backup-snapshot.js";
import type { SettingsResult } from "./backup-settings.js";
import { askGuard, type GuardActor, GuardError } from "./guard.js";
import { withPanelArchive } from "./panel-backup.js";
import { RootError, runRoot } from "./root.js";

/**
 * Panel yedeğinin şifreli bölümü: DNSSEC özel anahtarları ve güvenlik ayarları.
 * Toplayan, şifreleyen ve açan ops/scripts/state-ctl.py'dir; özel anahtarlar
 * panel sürecine düz metin olarak hiç gelmez.
 */
export const SECURE_FILE = "_studio-panel/secure-state.age";

interface FirewallPart {
  rules?: Record<string, unknown>;
  jails?: Record<string, Record<string, unknown>>;
}
interface DnsPlan {
  zones: Array<{ domain: string; action: "install" | "keep" | "wait" | "manual" | "failed"; why: string }>;
  transfer: { action: string; why: string } | null;
  /** Üst bölgede DS'i olan ama bu sunucuda ona uyan anahtarı bulunmayan alan adları. */
  broken: string[];
}

async function stateCtl<T>(command: string, input?: unknown, timeoutMs = 120_000): Promise<T> {
  try {
    return JSON.parse(await runRoot(["state-ctl.py", command], input, timeoutMs)) as T;
  } catch (err) {
    if (err instanceof RootError) throw new BackupError(err.message, 409);
    throw err;
  }
}

async function firewallPart(): Promise<FirewallPart | null> {
  try {
    const rules = await askGuard<Record<string, unknown>>("firewall.export");
    const fail2ban = await askGuard<{ jails: FirewallPart["jails"] }>("fail2ban.settings").catch((err: unknown) => {
      // Sunucudaki modül panelden eski olabilir; o sürüm bu işlemi tanımaz.
      if (err instanceof GuardError && err.status === 404) return null;
      throw err;
    });
    return { rules, jails: fail2ban?.jails };
  } catch (err) {
    // Güvenlik modülü isteğe bağlıdır; kurulu değilse yedeklenecek kuralı da yoktur.
    if (err instanceof GuardError && err.status === 503) return null;
    throw err;
  }
}

export async function exportSecureState(): Promise<{ file: string | null; key_id: string; parts: string[]; warnings: string[] }> {
  const warnings: string[] = [];
  let firewall: FirewallPart | null = null;
  try {
    firewall = await firewallPart();
  } catch (err) {
    warnings.push(`Güvenlik duvarı kuralları yedeğe alınamadı: ${(err as Error).message}`);
  }
  try {
    const made = await stateCtl<{ file: string; key_id: string; parts: string[] }>("export", { extra: firewall });
    return { ...made, warnings };
  } catch (err) {
    return { file: null, key_id: "", parts: [], warnings: [...warnings, `DNSSEC anahtarları ve güvenlik ayarları yedeğe alınamadı: ${(err as Error).message}`] };
  }
}

export const recoveryKeyStatus = () => stateCtl<{ exists: boolean; id: string | null; created_at: number | null; saved_at: number | null }>("key-status");
export const recoveryKey = () => stateCtl<{ key: string }>("key-show");
export const markRecoveryKeySaved = () => stateCtl<object>("key-saved");

async function readSecure(work: string): Promise<string | null> {
  return fs.readFile(path.join(work, SECURE_FILE), "utf8").catch(() => null);
}

/** Zamanlanmış arşiv denetimi: bölüm bu sunucunun anahtarıyla açılıyor mu? */
export async function checkSecureState(work: string): Promise<void> {
  const file = await readSecure(work);
  if (file) await stateCtl("check", { file });
}

/** Hiçbir şeyi değiştirmeden neyin yükleneceğini ve DNSSEC zincirinin ne olacağını gösterir. */
export async function inspectSecureState(name: string, key: string | null) {
  const file = await withPanelArchive(name, readSecure);
  if (file) return { encrypted: true, ...(await stateCtl<{ created_at: number; parts: string[]; dns: DnsPlan | null }>("inspect", { file, key }, 330_000)) };
  const dns = JSON.parse(await runRoot(["zone-ctl.py", "restore"], { dry: true, zones: {} }, 330_000)) as DnsPlan;
  return { encrypted: false, created_at: null, parts: [], dns };
}

/**
 * @returns firewall_pending doluysa kurallar geçici uygulanmıştır: yönetici süre
 * dolmadan onaylamazsa sunucu eski kurallara kendiliğinden döner.
 */
export async function restoreSecureState(name: string, key: string | null, actor: GuardActor): Promise<SettingsResult & { firewall_pending: unknown }> {
  const file = await withPanelArchive(name, readSecure);
  if (!file) throw new BackupError("Bu yedek şifreli güvenlik bölümü olmadan alınmış; DNSSEC anahtarı ve güvenlik kuralı içermiyor.", 409);
  const { firewall, dns: _dns, ...result } = await stateCtl<SettingsResult & { firewall: FirewallPart | null; dns: DnsPlan | null }>(
    "restore",
    { file, key, actor_ip: actor.ip },
    900_000,
  );
  let pending: unknown = null;
  if (firewall?.rules) {
    try {
      const applied = await askGuard<{ summary: string; pending: unknown }>("firewall.apply", { kind: "import", data: { rules: firewall.rules }, seconds: 180 }, actor);
      pending = applied.pending;
      result.restored.push(`güvenlik duvarı kuralları${pending ? " (onayınızı bekliyor)" : ""}`);
    } catch (err) {
      if (!(err instanceof GuardError)) throw err;
      if (err.status === 503) result.notes.push("Güvenlik modülü bu sunucuda kurulu değil; güvenlik duvarı kuralları yüklenmedi. Modülü kurup bu işlemi yineleyin.");
      else result.failed.push({ name: "Güvenlik duvarı", error: err.message });
    }
    for (const [jail, settings] of Object.entries(firewall.jails ?? {})) {
      try {
        await askGuard("fail2ban.save", { name: jail, ...settings }, actor);
      } catch (err) {
        if (!(err instanceof GuardError)) throw err;
        if (err.status !== 503) result.failed.push({ name: `Fail2ban ${jail}`, error: err.message });
      }
    }
  }
  return { ...result, firewall_pending: pending };
}
