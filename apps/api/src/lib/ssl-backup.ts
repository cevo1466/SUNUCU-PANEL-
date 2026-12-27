import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { assertValidDomainName } from "./domain.js";
import { rootArgs } from "./root.js";

const execFileAsync = promisify(execFile);

/** Domainin (ve webmail adının) sertifikaları; hiç yoksa boş metin. */
export async function exportCertificates(domainName: string): Promise<string> {
  assertValidDomainName(domainName);
  const { stdout } = await execFileAsync("sudo", rootArgs("ssl-backup.sh", "export", domainName), {
    timeout: 20_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

export interface RestoredCertificates {
  /** Bitiş tarihleri; o türden sertifika kurulamadıysa null. */
  custom: string | null;
  live: string | null;
  webmail: boolean;
  log: string;
}

/** Sertifikaları sunucuya kurar; HTTPS'i yayınlamak çağıranın işidir. */
export async function importCertificates(domainName: string, pem: string): Promise<RestoredCertificates> {
  assertValidDomainName(domainName);
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn("sudo", rootArgs("ssl-backup.sh", "restore", domainName), {
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 60_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(stderr.trim().slice(-500) || `ssl-backup.sh ${code}`)),
    );
    // Betik girdiyi okumadan durursa sebebi yukarıdaki stderr söyler.
    child.stdin.on("error", () => {});
    child.stdin.end(pem);
  });
  const result = /^SSL_RESULT domain=\S+ custom=(\S*) live=(\S*) webmail=([01])$/m.exec(output);
  if (!result) throw new Error("Sertifika betiği beklenen yanıtı vermedi.");
  return {
    custom: result[1] || null,
    live: result[2] || null,
    webmail: result[3] === "1",
    log: output.slice(0, result.index).trim(),
  };
}
