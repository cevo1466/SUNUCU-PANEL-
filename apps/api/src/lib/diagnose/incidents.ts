import type { Pool } from "pg";
import { AppError } from "../apps.js";
import { clip, formatAlertCard, isTelegramConfigured, sendTelegramMessage } from "../telegram.js";
import { collect, type DiagnosedDomain } from "./collect.js";
import type { Facts } from "./facts.js";
import { evaluate, recovered, type Check, type Diagnosis, type Finding, type Symptom } from "./rules.js";

/**
 * Ölçüm turu ve olay kaydı. Aynı neden ikinci kez ölçülünce yeni olay açılmaz; olay ancak aynı
 * kontrolün yeni ve eksiksiz ölçümü sağlıklı çıkınca kapanır.
 */
export type Reason = "manual" | "scheduled" | "change" | "repair";
export interface HistoryEntry {
  at: string;
  text: string;
}
export interface Incident {
  id: number;
  domain_id: number;
  domain_name: string;
  cause: string;
  service: string;
  severity: Finding["severity"];
  title: string;
  finding: Finding;
  history: HistoryEntry[];
  opened_at: Date;
  last_at: Date;
  closed_at: Date | null;
}
export interface Run extends Diagnosis {
  id: string;
  symptom: Symptom;
  reason: Reason;
  created_at: Date;
  duration_ms: number;
  changes: Array<{ at: string; label: string }>;
}

const KEEP_RUNS = 20;
const HISTORY_MAX = 40;
/** Aynı anda en çok bu kadar site ölçülür; fazlası sırada bekler, sıra dolunca yeni istek geri çevrilir. */
const PARALLEL = 2;
const WAITING_MAX = 8;
let active = 0;
const waiting: Array<() => void> = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= PARALLEL) {
    if (waiting.length >= WAITING_MAX) throw new AppError(429, "Şu anda çok sayıda teşhis çalışıyor. Bir dakika sonra yeniden deneyin.");
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else active++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export async function diagnosedDomain(pg: Pool, id: number): Promise<DiagnosedDomain | null> {
  const { rows } = await pg.query<DiagnosedDomain>(
    `SELECT d.id, d.domain_name, d.user_id, d.runtime_type, d.php_version, d.ssl_status, d.dns_provider, d.mail_routing,
            d.hosting_platform, d.windows_server_id,
            (SELECT server_id FROM apps WHERE apps.domain_id = d.id AND server_id IS NOT NULL LIMIT 1) AS node_id
       FROM domains d WHERE d.id = $1`, [id]);
  return rows[0] ?? null;
}

const running = new Map<string, Promise<{ run: Run; facts: Facts }>>();
/** Aynı sitenin aynı teşhisi zaten sürüyorsa ikinci istek onun sonucunu bekler. */
export function runDiagnosis(pg: Pool, domain: DiagnosedDomain, symptom: Symptom, reason: Reason): Promise<{ run: Run; facts: Facts }> {
  const key = `${domain.id}:${symptom}`;
  const existing = reason === "repair" ? undefined : running.get(key);
  if (existing) return existing;
  const work = slot(() => diagnose(pg, domain, symptom, reason)).finally(() => {
    if (running.get(key) === work) running.delete(key);
  });
  running.set(key, work);
  return work;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function diagnose(pg: Pool, domain: DiagnosedDomain, symptom: Symptom, reason: Reason): Promise<{ run: Run; facts: Facts }> {
  const started = performance.now();
  let facts = await collect(pg, domain, symptom), diagnosis = evaluate(facts, symptom);
  const { rows: open } = await pg.query<{ id: number; cause: string; finding: Finding }>("SELECT id, cause, finding FROM diagnosis_incidents WHERE domain_id = $1 AND closed_at IS NULL", [domain.id]);
  // Kimse beklemezken tek ölçümle olay açılmaz: yeniden yüklenen bir servis anlık hata gösterebilir.
  if (["scheduled", "change"].includes(reason) && diagnosis.findings.some((finding) => !open.some((item) => item.cause === finding.cause))) {
    const first = new Set(diagnosis.findings.map((finding) => finding.cause));
    await pause(15_000);
    facts = await collect(pg, domain, symptom);
    diagnosis = evaluate(facts, symptom);
    diagnosis.findings = diagnosis.findings.filter((finding) => first.has(finding.cause));
  }
  const changes = facts.changes?.value ?? [];
  const { rows } = await pg.query<{ id: string; created_at: Date; duration_ms: number }>(
    "INSERT INTO diagnosis_runs (domain_id, symptom, reason, ruleset, findings, checks, context, duration_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at, duration_ms",
    [domain.id, symptom, reason, diagnosis.ruleset, JSON.stringify(diagnosis.findings), JSON.stringify(diagnosis.checks), JSON.stringify({ changes }), Math.round(performance.now() - started)]);
  await pg.query("DELETE FROM diagnosis_runs WHERE domain_id = $1 AND id NOT IN (SELECT id FROM diagnosis_runs WHERE domain_id = $1 ORDER BY id DESC LIMIT $2)", [domain.id, KEEP_RUNS]);
  await track(pg, domain, diagnosis, reason);
  return { run: { ...rows[0], symptom, reason, ...diagnosis, changes }, facts };
}

const entry = (text: string) => JSON.stringify([{ at: new Date().toISOString(), text }]);
export const note = (pg: Pool, incidentId: number, text: string) =>
  pg.query(`UPDATE diagnosis_incidents SET history = (SELECT COALESCE(jsonb_agg(item ORDER BY n), '[]') FROM (SELECT item, n FROM jsonb_array_elements(history || $2::jsonb) WITH ORDINALITY AS h(item, n) ORDER BY n DESC LIMIT ${HISTORY_MAX}) recent) WHERE id = $1`, [incidentId, entry(text)]);

/** Genel "site 502 veriyor" olayı, nedeni bulunduğunda ayrı bir arıza değildir. */
const GENERIC = /^web:http-\d+$/;

async function track(pg: Pool, domain: DiagnosedDomain, diagnosis: Diagnosis, reason: Reason): Promise<void> {
  const { rows: open } = await pg.query<{ id: number; cause: string; severity: string; title: string; finding: Finding }>("SELECT id, cause, severity, title, finding FROM diagnosis_incidents WHERE domain_id = $1 AND closed_at IS NULL", [domain.id]);
  const opened: Finding[] = [];
  for (const finding of diagnosis.findings) {
    if (finding.severity === "info") continue;
    let known = open.find((item) => item.cause === finding.cause);
    // Önce belirtisi görülmüş arızanın nedeni şimdi bulundu: olay aynıdır, adı değişir.
    if (!known && /^(web|wordpress):/.test(finding.cause) && diagnosis.explained.includes("http")) known = open.find((item) => GENERIC.test(item.cause) && !diagnosis.findings.some((other) => other.cause === item.cause));
    if (!known) {
      const { rowCount } = await pg.query(
        `INSERT INTO diagnosis_incidents (domain_id, cause, service, severity, title, finding, history) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (domain_id, cause) WHERE closed_at IS NULL DO NOTHING`,
        [domain.id, finding.cause, finding.service, finding.severity, finding.title, JSON.stringify(finding), entry(`Olay açıldı: ${finding.title}`)]);
      if (rowCount) opened.push(finding);
      continue;
    }
    await pg.query("UPDATE diagnosis_incidents SET cause = $2, service = $3, severity = $4, title = $5, finding = $6, last_at = NOW() WHERE id = $1", [known.id, finding.cause, finding.service, finding.severity, finding.title, JSON.stringify(finding)]);
    if (known.cause !== finding.cause) await note(pg, known.id, `Nedeni bulundu: ${finding.title}`);
    else if (known.severity !== finding.severity || known.finding.actual !== finding.actual) await note(pg, known.id, `Durum değişti: ${known.finding.actual} yerine ${finding.actual}`);
    known.cause = finding.cause;
  }
  for (const item of open) {
    if (diagnosis.findings.some((finding) => finding.cause === item.cause)) continue;
    const reasonText = item.finding.check ? recovered(diagnosis, item.finding.check) : null;
    if (!reasonText) continue;
    await note(pg, item.id, `Olay kapandı. ${reasonText}`);
    await pg.query("UPDATE diagnosis_incidents SET closed_at = NOW(), last_at = NOW() WHERE id = $1", [item.id]);
  }
  const urgent = opened.filter((finding) => finding.severity === "critical");
  if (urgent.length && ["scheduled", "change"].includes(reason) && isTelegramConfigured()) {
    await sendTelegramMessage(formatAlertCard("down", domain.domain_name, urgent.slice(0, 3).map((finding) => [finding.service.toUpperCase(), clip(finding.title)] as [string, string]))).catch(() => undefined);
  }
}

export const INCIDENTS = `SELECT i.*, d.domain_name FROM diagnosis_incidents i JOIN domains d ON d.id = i.domain_id`;

/** Müşteri yalnız kendi kapsamını görür: sunucu geneli ve başka sitelerden gelen satırlar çıkarılır. */
const SERVER_CHECKS = new Set(["resource.server", "mail.ptr"]);
export const visibleFinding = (finding: Finding, admin: boolean): Finding => (admin ? finding : { ...finding, evidence: finding.evidence.filter((item) => item.source !== "Başka bir sitenin yanıtı") });
export const visibleChecks = (checks: Check[], admin: boolean): Check[] => (admin ? checks : checks.filter((check) => !SERVER_CHECKS.has(check.key)));

// --- zamanlama ---

const TICK_MS = 60_000;
/** Kendiliğinden tam kontrol aralığı ve değişiklikten sonra beklenen süre. */
const FULL_HOURS = 6;
const SETTLE_SECONDS = 45;
/** Değişiklik sonrası ölçüm aynı sitede bundan sık yapılmaz. */
const CHANGE_GAP_MINUTES = 5;

export function startDiagnosis(pg: Pool, onError: (err: unknown) => void): void {
  let busy = false;
  const tick = async () => {
    // Sunucu zaten yoğunsa arka plan ölçümü sırasını bekler; elle başlatılan etkilenmez.
    const os = await import("node:os");
    if (os.loadavg()[0] > os.cpus().length * 2) return;
    // Değişiklik işlem kaydından okunur: panel yeniden başlasa da ölçüm atlanmaz.
    const { rows: changed } = await pg.query<{ id: number }>(
      `SELECT d.id FROM domains d
        WHERE EXISTS (SELECT 1 FROM audit_events a WHERE a.kind = 'change' AND a.outcome = 'ok' AND a.created_at BETWEEN NOW() - INTERVAL '30 minutes' AND NOW() - make_interval(secs => $1)
                        AND (a.target = d.domain_name OR a.target LIKE d.domain_name || ' %' OR a.target LIKE '%@' || d.domain_name) AND a.action NOT LIKE '%/diagnosis%'
                        AND a.created_at > COALESCE((SELECT MAX(created_at) FROM diagnosis_runs r WHERE r.domain_id = d.id AND r.symptom = 'full'), '-infinity'))
          AND NOT EXISTS (SELECT 1 FROM diagnosis_runs r WHERE r.domain_id = d.id AND r.reason = 'change' AND r.created_at > NOW() - make_interval(mins => $2))
        LIMIT 3`, [SETTLE_SECONDS, CHANGE_GAP_MINUTES]);
    const { rows: due } = changed.length ? { rows: [] } : await pg.query<{ id: number }>(
      `SELECT d.id FROM domains d LEFT JOIN LATERAL (SELECT MAX(created_at) AS at FROM diagnosis_runs r WHERE r.domain_id = d.id AND r.symptom = 'full') last ON TRUE
        WHERE d.created_at < NOW() - INTERVAL '30 minutes' AND (last.at IS NULL OR last.at < NOW() - make_interval(hours => $1)) ORDER BY last.at NULLS FIRST LIMIT 1`, [FULL_HOURS]);
    for (const { id } of [...changed, ...due]) {
      const domain = await diagnosedDomain(pg, id);
      if (domain) await runDiagnosis(pg, domain, "full", changed.length ? "change" : "scheduled");
    }
    await pg.query("DELETE FROM diagnosis_incidents WHERE closed_at < NOW() - INTERVAL '90 days'");
  };
  setInterval(() => {
    if (busy) return;
    busy = true;
    void tick().catch(onError).finally(() => (busy = false));
  }, TICK_MS).unref();
}
