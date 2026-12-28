import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createDnsRecordInputSchema } from "@studio-panel/shared";
import type { NewRecord } from "./dns-plan.js";
import { assertValidDomainName } from "./domain.js";

const execFileAsync = promisify(execFile);

/** İçe aktarılamayan dosya; mesajı kullanıcıya gösterilir. */
export class ZoneImportError extends Error {}

/** "v=DKIM1; " "k=rsa" biçimindeki parçaları birleştirir, \" ve \195 kaçışlarını çözer. */
export function unquoteTxt(data: string): string {
  const parts = [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]);
  const bytes: number[] = [];
  for (const [, code, plain, char] of (parts.length ? parts.join("") : data).matchAll(/\\(\d{3})|\\(.)|([\s\S])/gu)) {
    if (code) bytes.push(Number(code) & 255);
    else bytes.push(...Buffer.from(plain ?? char, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** named-checkzone -D çıktısının bir satırı; panelin tuttuğu bir kayıt değilse null. */
export function parseCanonical(line: string, domain: string): NewRecord | { skipped: string } | null {
  const match = /^(\S+)\s+(\d+)\s+IN\s+(\S+)\s+(.*)$/.exec(line);
  if (!match) return null;
  const [, owner, ttl, type, data] = match;
  const name = owner.replace(/\.$/, "").toLowerCase();
  // Bunları panel ve BIND kendisi yazar.
  if (type === "SOA" || (type === "NS" && name === domain) || /^(RRSIG|NSEC|NSEC3|NSEC3PARAM|DNSKEY|CDS|CDNSKEY)$/.test(type)) return null;
  const host = (text: string) => text.replace(/\.$/, "");
  const fields = data.split(/\s+/);
  const base = { record_type: type, name: name === domain ? "@" : name.slice(0, -(domain.length + 1)), ttl: Math.min(86_400, Math.max(60, Number(ttl))) };
  const record =
    type === "MX" ? { ...base, priority: Number(fields[0]), content: host(fields[1]) }
    : type === "SRV" ? { ...base, priority: Number(fields[0]), weight: Number(fields[1]), port: Number(fields[2]), content: host(fields[3]) }
    : type === "TXT" ? { ...base, content: unquoteTxt(data) }
    : { ...base, content: type === "CNAME" || type === "NS" ? host(data) : data };
  const parsed = createDnsRecordInputSchema.safeParse(record);
  return parsed.success ? parsed.data : { skipped: `${type} ${name}` };
}

/** BIND biçimindeki bölge dosyasını okur. Çözümlemeyi BIND'in kendi aracı yapar. */
export async function parseZone(text: string, domain: string): Promise<{ records: NewRecord[]; skipped: string[] }> {
  assertValidDomainName(domain);
  // Bu yönergeler sunucudaki başka bir dosyayı okutabilir veya milyonlarca kayıt üretebilirdi.
  if (/^\s*\$(INCLUDE|GENERATE)/im.test(text)) throw new ZoneImportError("Dosyada $INCLUDE veya $GENERATE var; bunlar içe aktarılamaz.");
  const dir = await mkdtemp(path.join(os.tmpdir(), "bolge-"));
  try {
    const file = path.join(dir, "zone");
    // Çoğu sağlayıcının dışa aktarımında SOA veya NS yoktur; araç ikisini de ister.
    const head = (/\sSOA\s/i.test(text) ? "" : `@ 3600 IN SOA ns.invalid. h.invalid. 1 3600 900 604800 3600\n`) + "@ 3600 IN NS ns.invalid.\n";
    await writeFile(file, /\sSOA\s/i.test(text) ? `$TTL 3600\n${text}\n${head}` : `$TTL 3600\n${head}${text}\n`);
    const { stdout } = await execFileAsync(
      "named-checkzone",
      ["-q", "-D", "-i", "none", "-k", "ignore", "-n", "ignore", "-m", "ignore", "-r", "ignore", "-S", "ignore", "-o", "-", domain, file],
      { timeout: 10_000, maxBuffer: 4_000_000 },
    ).catch(async (err: { stdout?: string }) => {
      const reason = await execFileAsync("named-checkzone", ["-i", "none", domain, file], { timeout: 10_000 }).catch((again: { stdout?: string }) => again);
      const line = (reason.stdout ?? err.stdout ?? "").split("\n").find(Boolean)?.replaceAll(file, "dosya").replace(/^dns_\w+: /, "");
      throw new ZoneImportError(`Dosya bir BIND bölge dosyası olarak okunamadı${line ? `: ${line}` : "."}`);
    });
    const records: NewRecord[] = [];
    const skipped: string[] = [];
    for (const line of stdout.split("\n")) {
      const found = parseCanonical(line, domain);
      if (found && "skipped" in found) skipped.push(found.skipped);
      else if (found) records.push(found);
    }
    return { records, skipped };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
