import { visibleChecks, visibleFinding, type Run } from "./incidents.js";
import { SYMPTOMS } from "./rules.js";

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
