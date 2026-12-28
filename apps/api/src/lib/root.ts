import { spawn } from "node:child_process";

/**
 * Panelin root'a çıkabildiği tek kapı; bkz. ops/scripts/root.sh.
 *
 * Yol bilerek sabit: sudoers yalnız imajdaki, root'a ait kopyaya izin verir.
 */
const ROOT_CTL = "/opt/panel-template/ops/scripts/root.sh";

/** `execFile("sudo", rootArgs("deploy-vhost.sh", domain))` biçiminde kullanılır. */
export function rootArgs(action: string, ...args: string[]): string[] {
  return ["-n", ROOT_CTL, action, ...args];
}

/** Betiğin "HATA: ..." satırıyla açıkladığı başarısızlık; kullanıcıya olduğu gibi gösterilebilir. */
export class RootError extends Error {}

/** Root betiğini çalıştırır; girdi JSON olarak verilir, standart çıktı döner. */
export function runRoot(args: [string, ...string[]], input?: unknown, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("sudo", rootArgs(...args), { timeout: timeoutMs });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => (out += part));
    child.stderr.setEncoding("utf8").on("data", (part: string) => (err += part));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new RootError(/^HATA: (.+)$/m.exec(err)?.[1] ?? "İşlem yapılamadı; ayrıntı panel günlüğünde."));
    });
    child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}
