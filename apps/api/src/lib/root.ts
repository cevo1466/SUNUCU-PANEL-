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
