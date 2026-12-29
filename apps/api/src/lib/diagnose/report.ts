import { visibleChecks, visibleFinding, type Run } from "./incidents.js";
import { SYMPTOMS, type Finding } from "./rules.js";

const when = (at: string | Date) => new Date(at).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "medium" });
const STATE = { ok: "sağlıklı", problem: "sorun", warning: "uyarı", unknown: "kontrol edilemedi", info: "bilgi" };
const CERTAINTY = { certain: "kesin bulgu", probable: "muhtemel neden" };

/** Teknik rapor: destek ekibine veya geliştiriciye yapıştırılır. Müşteri kapsamı dışındaki satırlar girmez. */
export function technicalReport(domain: string, run: Run, admin: boolean): string {
  const findings = run.findings.filter((finding) => admin || !finding.admin_only).map((finding) => visibleFinding(finding, admin));
  const lines = [`Studio Teşhis raporu: ${domain}`, `Belirti: ${SYMPTOMS[run.symptom].label}`, `Ölçüm: ${when(run.created_at)} (Türkiye), ${(run.duration_ms / 1000).toFixed(1)} sn, kural sürümü ${run.ruleset}`, ""];
  if (!findings.length) lines.push(run.checks.some((check) => check.state === "unknown") ? "Sorun bulunmadı, ancak bazı kontroller yapılamadı (aşağıda)." : "Sorun bulunmadı.");
  findings.forEach((finding, index) => {
    lines.push(`${index + 1}. ${finding.title} [${finding.service}, ${CERTAINTY[finding.certainty]}]`, `   Beklenen: ${finding.expected}`, `   Ölçülen: ${finding.actual}`, `   Dayanak: ${finding.confidence}`);
    for (const item of finding.evidence) lines.push(`   Kanıt (${item.source}, ${item.vantage}, ${when(item.at)}): ${item.text}`);
    lines.push(`   Önerilen işlem: ${finding.action}`);
    if (finding.next_check) lines.push(`   Sonraki kontrol: ${finding.next_check}`);
    lines.push("");
  });
  lines.push("", "Kontroller:");
  for (const check of visibleChecks(run.checks, admin)) lines.push(`- ${check.label}: ${STATE[check.state]}. ${check.detail}`);
  if (run.changes.length) lines.push("", "Son üç gündeki değişiklikler:", ...run.changes.map((change) => `- ${when(change.at)} ${change.label}`));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Müşteriye gidecek taslak. Yalnız paylaşılabilir ve ölçülmüş bulgular girer; muhtemel neden kesin
 * gibi yazılmaz ve yapılmamış işlem yapılmış gösterilmez. Metni kullanıcı düzenler, panel göndermez.
 */
export function customerReply(domain: string, run: Run, fixed: Finding[] = []): string {
  const shareable = run.findings.filter((finding) => finding.shareable && !finding.admin_only && finding.severity !== "info").slice(0, 4);
  const certain = shareable.filter((finding) => finding.certainty === "certain"), probable = shareable.filter((finding) => finding.certainty === "probable");
  const body: string[] = [];
  if (fixed.length) body.push(`${domain} için bildirdiğiniz sorunu inceledik. Son ölçümümüzde şu konunun giderildiğini gördük: ${fixed.map((finding) => finding.title.charAt(0).toLocaleLowerCase("tr") + finding.title.slice(1)).join("; ")}.`);
  else if (shareable.length) body.push(`${domain} alan adınızı inceledik.`);
  if (certain.length) body.push(certain.map((finding) => finding.shareable).join(" "));
  if (probable.length) body.push(`${certain.length ? "Ayrıca şu ihtimali inceliyoruz" : "Kesinleşmemiş olmakla birlikte şu ihtimali inceliyoruz"}: ${probable.map((finding) => finding.shareable).join(" ")}`);
  if (!shareable.length && !fixed.length) {
    const unknown = run.checks.some((check) => check.state === "unknown");
    body.push(`${domain} alan adınızı ${when(run.created_at)} itibarıyla kontrol ettik. ${unknown ? "Yapabildiğimiz kontrollerde bir sorun görmedik; bazı kontroller tamamlanamadı." : "Kontrollerimizde bir sorun görmedik."} Sorun sürüyorsa gördüğünüz hata iletisini ve saatini bizimle paylaşır mısınız?`);
  }
  return ["Merhaba,", "", body.join("\n\n"), "", "İyi Çalışmalar"].join("\n");
}
