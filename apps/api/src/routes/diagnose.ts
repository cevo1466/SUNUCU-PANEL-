import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../lib/apps.js";
import { diagnosedDomain, INCIDENTS, runDiagnosis, visibleChecks, visibleFinding, type Incident, type Run } from "../lib/diagnose/incidents.js";
import { repairIncident, repairPreview } from "../lib/diagnose/repairs.js";
import { customerReply, technicalReport } from "../lib/diagnose/report.js";
import { SYMPTOMS, type Check, type Finding, type Symptom } from "../lib/diagnose/rules.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { RootError } from "../lib/root.js";
import { invalidInput } from "../lib/validation.js";

const runInput = z.object({ symptom: z.enum(Object.keys(SYMPTOMS) as [Symptom, ...Symptom[]]).default("full") });
/** Bir sitede dakikada en çok bu kadar elle ölçüm. */
const PER_MINUTE = 10;

interface RunRow {
  id: string;
  symptom: Symptom;
  reason: Run["reason"];
  ruleset: string;
  findings: Finding[];
  checks: Check[];
  context: { changes?: Run["changes"] };
  duration_ms: number;
  created_at: Date;
}
const asRun = ({ context, ...row }: RunRow): Run => ({ ...row, inapplicable: [], explained: [], changes: context.changes ?? [] });

const diagnoseRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  const guarded = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(request, reply);
    } catch (err) {
      if (err instanceof z.ZodError) {
        reply.code(400);
        return invalidInput(err.issues);
      }
      if (!(err instanceof AppError) && !(err instanceof RootError)) throw err;
      reply.code(err instanceof AppError ? err.status : 409);
      return { error: err.message };
    }
  };
  const admin = (request: FastifyRequest) => request.currentUser!.role === "admin";
  const domainOf = async (request: FastifyRequest) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const owned = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    const domain = owned && (await diagnosedDomain(fastify.pg, owned.id));
    if (!domain) throw new AppError(404, "Alan adı bulunamadı.");
    return domain;
  };
  const view = (run: Run, isAdmin: boolean) => ({
    id: run.id, symptom: run.symptom, symptom_label: SYMPTOMS[run.symptom].label, reason: run.reason, ruleset: run.ruleset, created_at: run.created_at, duration_ms: run.duration_ms, changes: run.changes,
    findings: run.findings.filter((finding) => isAdmin || !finding.admin_only).map((finding) => visibleFinding(finding, isAdmin)),
    checks: visibleChecks(run.checks, isAdmin),
  });
  const incidentView = (incident: Incident, isAdmin: boolean) => ({ ...incident, finding: visibleFinding(incident.finding, isAdmin) });
  const incidentOf = async (request: FastifyRequest, domainId: number) => {
    const id = parseIdParam((request.params as { incident: string }).incident);
    const { rows } = id === null ? { rows: [] } : await fastify.pg.query<Incident>(`${INCIDENTS} WHERE i.id = $1 AND i.domain_id = $2`, [id, domainId]);
    if (!rows[0] || (rows[0].finding.admin_only && !admin(request))) throw new AppError(404, "Olay bulunamadı.");
    return rows[0];
  };

  // Teşhis Merkezi: hesabın bütün sitelerindeki açık ve yakında kapanmış olaylar.
  fastify.get("/api/diagnosis", async (request) => {
    const { id, role } = request.currentUser!;
    const scope = role === "admin" ? "TRUE" : role === "reseller" ? "(d.user_id = $1 OR d.user_id IN (SELECT id FROM users WHERE reseller_id = $1))" : "d.user_id = $1";
    const params = role === "admin" ? [] : [id];
    const [incidents, domains] = await Promise.all([
      fastify.pg.query<Incident>(`${INCIDENTS} WHERE ${scope} AND (i.closed_at IS NULL OR i.closed_at > NOW() - INTERVAL '7 days') ORDER BY i.closed_at NULLS FIRST, i.severity, i.last_at DESC LIMIT 200`, params),
      fastify.pg.query(`SELECT d.id, d.domain_name, (SELECT MAX(created_at) FROM diagnosis_runs r WHERE r.domain_id = d.id) AS checked_at FROM domains d WHERE ${scope} ORDER BY d.domain_name`, params),
    ]);
    return { symptoms: Object.entries(SYMPTOMS).map(([key, { label }]) => ({ key, label })), domains: domains.rows, incidents: incidents.rows.filter((row) => role === "admin" || !row.finding.admin_only).map((row) => incidentView(row, role === "admin")) };
  });

  fastify.get("/api/domains/:id/diagnosis", guarded(async (request) => {
    const domain = await domainOf(request), isAdmin = admin(request);
    const [runs, incidents] = await Promise.all([
      fastify.pg.query<RunRow>("SELECT * FROM diagnosis_runs WHERE domain_id = $1 ORDER BY id DESC LIMIT 20", [domain.id]),
      fastify.pg.query<Incident>(`${INCIDENTS} WHERE i.domain_id = $1 ORDER BY i.closed_at NULLS FIRST, i.last_at DESC LIMIT 30`, [domain.id]),
    ]);
    const list = runs.rows.map(asRun);
    return { latest: list[0] ? view(list[0], isAdmin) : null, runs: list.map((run) => ({ id: run.id, symptom_label: SYMPTOMS[run.symptom].label, reason: run.reason, created_at: run.created_at, problems: run.findings.filter((finding) => (isAdmin || !finding.admin_only) && finding.severity !== "info").length, unknown: visibleChecks(run.checks, isAdmin).filter((check) => check.state === "unknown").length })), incidents: incidents.rows.filter((row) => isAdmin || !row.finding.admin_only).map((row) => incidentView(row, isAdmin)) };
  }));

  fastify.post("/api/domains/:id/diagnosis", guarded(async (request) => {
    const domain = await domainOf(request);
    const { symptom } = runInput.parse(request.body ?? {});
    const { rows } = await fastify.pg.query<{ count: number }>("SELECT count(*)::int AS count FROM diagnosis_runs WHERE domain_id = $1 AND reason = 'manual' AND created_at > NOW() - INTERVAL '1 minute'", [domain.id]);
    if (rows[0].count >= PER_MINUTE) throw new AppError(429, "Bu sitede bir dakika içinde çok sayıda teşhis yapıldı. Biraz sonra yeniden deneyin.");
    const { run } = await runDiagnosis(fastify.pg, domain, symptom, "manual");
    return view(run, admin(request));
  }));

  const runOf = async (request: FastifyRequest, domainId: number) => {
    const id = parseIdParam((request.params as { run: string }).run);
    const { rows } = id === null ? { rows: [] } : await fastify.pg.query<RunRow>("SELECT * FROM diagnosis_runs WHERE id = $1 AND domain_id = $2", [id, domainId]);
    if (!rows[0]) throw new AppError(404, "Ölçüm kaydı bulunamadı.");
    return asRun(rows[0]);
  };
  fastify.get("/api/domains/:id/diagnosis/:run", guarded(async (request) => {
    const domain = await domainOf(request);
    return view(await runOf(request, domain.id), admin(request));
  }));

  /** Teknik rapor ve müşteri taslağı: ikisi de yalnız metindir, panel hiçbir yere göndermez. */
  fastify.get("/api/domains/:id/diagnosis/:run/texts", guarded(async (request) => {
    const domain = await domainOf(request), run = await runOf(request, domain.id);
    const { rows: closed } = await fastify.pg.query<{ finding: Finding }>("SELECT finding FROM diagnosis_incidents WHERE domain_id = $1 AND closed_at BETWEEN $2::timestamptz - INTERVAL '1 day' AND $2::timestamptz + INTERVAL '1 minute'", [domain.id, run.created_at]);
    const fixed = closed.map((row) => row.finding).filter((finding) => finding.shareable && !finding.admin_only && !run.findings.some((item) => item.cause === finding.cause));
    return { technical: technicalReport(domain.domain_name, run, admin(request)), reply: customerReply(domain.domain_name, run, fixed) };
  }));

  fastify.get("/api/domains/:id/diagnosis/incidents/:incident/repair", guarded(async (request) => {
    const domain = await domainOf(request);
    return repairPreview(fastify.pg, domain, await incidentOf(request, domain.id));
  }));
  fastify.post("/api/domains/:id/diagnosis/incidents/:incident/repair", guarded(async (request) => {
    const domain = await domainOf(request), incident = await incidentOf(request, domain.id);
    z.object({ confirm: z.literal(true, "Onarımı başlatmak için onaylayın.") }).parse(request.body ?? {});
    request.auditTarget = `${domain.domain_name} (${incident.finding.repair?.label ?? "onarım yok"})`;
    const { run, ...result } = await repairIncident(fastify.pg, domain, incident, request.currentUser!.email);
    return { ...result, run: view(run, admin(request)) };
  }));
};
export default diagnoseRoutes;
