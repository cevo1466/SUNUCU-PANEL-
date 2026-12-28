import { runRoot } from "./root.js";

/** Sunucunun kendi yetkili DNS'i (ops/scripts/zone-ctl.py). */
export interface Secondary {
  name: string;
  ip: string;
}

export const dnsServerStatus = async () => JSON.parse(await runRoot(["zone-ctl.py", "status"], undefined, 120_000));
export const dnsZone = async (domain: string) => JSON.parse(await runRoot(["zone-ctl.py", "zone", domain], undefined, 120_000));
export const changeDnssec = (action: "enable" | "disable" | "rollover", domain: string) => runRoot(["zone-ctl.py", `dnssec-${action}`, domain], undefined, 120_000);
export const saveSecondaries = (secondaries: Secondary[]) => runRoot(["zone-ctl.py", "primary"], { secondaries });
export const pairingCode = async (ip: string) => JSON.parse(await runRoot(["zone-ctl.py", "pairing"], { ip })) as { code: string };
export const joinPrimary = (code: string) => runRoot(["zone-ctl.py", "join"], { code });
export const leavePrimary = () => runRoot(["zone-ctl.py", "leave"]);
