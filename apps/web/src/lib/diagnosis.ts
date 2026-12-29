import { request } from "./api";

export type Service = "web" | "ssl" | "dns" | "mail" | "wordpress" | "resource";
export type Severity = "critical" | "warning" | "info";
export interface Finding {
  cause: string;
  service: Service;
  severity: Severity;
  certainty: "certain" | "probable";
  title: string;
  confidence: string;
  expected: string;
  actual: string;
  evidence: Array<{ at: string; source: string; vantage: string; text: string }>;
  action: string;
  next_check?: string;
  repair?: { kind: string; label: string };
}
export interface Check {
  key: string;
  service: Service;
  label: string;
  state: "ok" | "problem" | "warning" | "unknown" | "info";
  detail: string;
  at: string | null;
  source: string;
  vantage: string;
}
export interface DiagnosisRun {
  id: string;
  symptom: string;
  symptom_label: string;
  reason: "manual" | "scheduled" | "change" | "repair";
  created_at: string;
  duration_ms: number;
  changes: Array<{ at: string; label: string }>;
  findings: Finding[];
  checks: Check[];
}
export interface Incident {
  id: number;
  domain_id: number;
  domain_name: string;
  cause: string;
  service: Service;
  severity: Severity;
  title: string;
  finding: Finding;
  history: Array<{ at: string; text: string }>;
  opened_at: string;
  last_at: string;
  closed_at: string | null;
}
export interface SiteDiagnosisData {
  latest: DiagnosisRun | null;
  runs: Array<{ id: string; symptom_label: string; reason: DiagnosisRun["reason"]; created_at: string; problems: number; unknown: number }>;
  incidents: Incident[];
}
export interface DiagnosisCenter {
  symptoms: Array<{ key: string; label: string }>;
  domains: Array<{ id: number; domain_name: string; checked_at: string | null }>;
  incidents: Incident[];
}
export interface RepairPreview {
  label: string;
  changes: string[];
  keeps: string[];
  interruption: string;
  rollback: string;
}
export interface RepairOutcome {
  outcome: "fixed" | "reverted" | "unchanged" | "unverified";
  message: string;
  run: DiagnosisRun;
}

export const SERVICE_LABEL: Record<Service, string> = { web: "Web", ssl: "SSL", dns: "DNS", mail: "E-posta", wordpress: "WordPress", resource: "Kaynak" };
export const REASON_LABEL: Record<DiagnosisRun["reason"], string> = { manual: "elle", scheduled: "günlük kontrol", change: "değişiklik sonrası", repair: "onarım sonrası" };
export const SYMPTOMS = [
  { key: "site_down", label: "Site açılmıyor" },
  { key: "ssl", label: "SSL hatası" },
  { key: "mail_in", label: "Mail alamıyorum" },
  { key: "mail_out", label: "Mail gönderemiyorum" },
  { key: "slow", label: "Site yavaş" },
  { key: "wordpress", label: "WordPress sorunu" },
  { key: "full", label: "Tam kontrol" },
] as const;

export const diagnosisCenter = () => request<DiagnosisCenter>("/api/diagnosis");
export const siteDiagnosis = (id: number) => request<SiteDiagnosisData>(`/api/domains/${id}/diagnosis`);
export const runDiagnosis = (id: number, symptom: string) => request<DiagnosisRun>(`/api/domains/${id}/diagnosis`, { method: "POST", body: JSON.stringify({ symptom }) });
export const diagnosisRun = (id: number, run: string) => request<DiagnosisRun>(`/api/domains/${id}/diagnosis/${run}`);
export const diagnosisTexts = (id: number, run: string) => request<{ technical: string; reply: string }>(`/api/domains/${id}/diagnosis/${run}/texts`);
export const repairPreview = (id: number, incident: number) => request<RepairPreview>(`/api/domains/${id}/diagnosis/incidents/${incident}/repair`);
export const repair = (id: number, incident: number) => request<RepairOutcome>(`/api/domains/${id}/diagnosis/incidents/${incident}/repair`, { method: "POST", body: JSON.stringify({ confirm: true }) });
