import { runRoot } from "./root.js";

/** Gelen posta için Rspamd (ops/scripts/spam-ctl.py). */
export interface SpamConfig {
  /** Bu puandan sonra konuya [SPAM] yazılır. */
  mark: number;
  /** Bu puandan sonra ileti karantinaya alınır. */
  hold: number;
  /** Gönderen IP'si dış kara listelerde sorgulansın mı? */
  lookups: boolean;
  allow: string[];
  deny: string[];
}

export const spamStatus = async () => JSON.parse(await runRoot(["spam-ctl.py", "status"]));
export const saveSpam = (config: SpamConfig) => runRoot(["spam-ctl.py", "save"], config, 180_000);
export const removeSpam = () => runRoot(["spam-ctl.py", "remove"], undefined, 120_000);

/** İndirme dakikalar sürebilir; istek beklemez, sonuç `status` içindeki `job` ile izlenir. */
export function installSpam(config: SpamConfig, onError: (err: unknown) => void): void {
  runRoot(["spam-ctl.py", "install"], config, 1_800_000).catch(onError);
}
