import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { DEFAULT_SCOPE, policyFor, readPolicies, type BackupPolicy } from "./backup-policy.js";
import { GENERATED_DIR } from "./domain.js";

const FLAG = path.join(GENERATED_DIR, "automatic-backups.enabled");

export interface BackupSchedule {
  enabled: boolean;
  backup_utc: string;
  verify_utc: string;
  policy: BackupPolicy;
}

export async function automaticBackups(): Promise<boolean> {
  try {
    await fs.access(FLAG);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

export async function getBackupSchedule(pg: Pick<Pool, "query">): Promise<BackupSchedule> {
  const enabled = await automaticBackups();
  const { inherited: _inherited, ...policy } = policyFor(await readPolicies(pg), DEFAULT_SCOPE);
  const at = `${String(policy.hour).padStart(2, "0")}:40`;
  return { enabled, backup_utc: { off: "off", "6h": `every 6h ${at}`, daily: `daily ${at}`, weekly: `Sunday ${at}` }[policy.frequency], verify_utc: "Sunday 04:20", policy };
}

export async function setBackupSchedule(pg: Pick<Pool, "query">, enabled: boolean): Promise<BackupSchedule> {
  if (enabled) {
    await fs.mkdir(GENERATED_DIR, { recursive: true });
    await fs.writeFile(FLAG, "enabled\n", { mode: 0o600 });
  } else {
    try {
      await fs.unlink(FLAG);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return getBackupSchedule(pg);
}
