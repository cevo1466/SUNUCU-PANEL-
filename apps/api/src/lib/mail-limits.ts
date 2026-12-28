import { runRoot } from "./root.js";

/** Gönderim limitleri (ops/scripts/mail-limits.py). 0 sınırsız demektir. */
export interface SendLimit {
  hour: number;
  day: number;
}
export interface MailLimits {
  enabled: boolean;
  /** Hesap yalnız kendi alan adından gönderebilir. */
  own_domain: boolean;
  account: SendLimit;
  domain: SendLimit;
  overrides: Record<string, SendLimit>;
}

export const mailLimits = async () => JSON.parse(await runRoot(["mail-limits.py", "status"]));
export const saveMailLimits = (limits: MailLimits) => runRoot(["mail-limits.py", "save"], limits);
