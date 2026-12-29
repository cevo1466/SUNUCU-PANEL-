import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { cronJobInputSchema, nextCronRun, parseCron } from "@studio-panel/shared";
import { cronBlocked, enqueueJob, isJobActive, MAX_JOBS_PER_DOMAIN } from "../lib/cron.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { planned } from "../lib/plans.js";
import { invalidInput } from "../lib/validation.js";

interface JobRow {
  id: number;
  name: string;
  schedule: string;
  command: string;
  enabled: boolean;
}

const COLUMNS = "id, name, schedule, command, enabled";

const cronRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  const onError = (err: unknown) => fastify.log.error({ err }, "zamanlanmış görev kaydedilemedi");

  async function owned(request: FastifyRequest, reply: FastifyReply) {
    const id = parseIdParam((request.params as { id: string }).id);
    const { id: userId, role } = request.currentUser!;
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, userId, role);
    if (!domain) reply.code(404).send({ error: "Alan adı bulunamadı." });
    return domain;
  }

  async function ownedJob(request: FastifyRequest, reply: FastifyReply) {
    const domain = await owned(request, reply);
    if (!domain) return null;
    const jobId = parseIdParam((request.params as { jobId: string }).jobId);
    const { rows } = await fastify.pg.query<JobRow>(`SELECT ${COLUMNS} FROM cron_jobs WHERE id = $1 AND domain_id = $2`, [
      jobId ?? 0,
      domain.id,
    ]);
    if (!rows[0]) {
      reply.code(404).send({ error: "Görev bulunamadı." });
      return null;
    }
    return { domain, job: rows[0] };
  }

  fastify.get("/api/domains/:id/cron", async (request, reply) => {
    const domain = await owned(request, reply);
    if (!domain) return reply;
    const { rows } = await fastify.pg.query<JobRow & Record<string, unknown>>(
      `SELECT j.id, j.name, j.schedule, j.command, j.enabled,
              r.started_at AS last_started_at, r.finished_at AS last_finished_at, r.exit_code AS last_exit_code
         FROM cron_jobs j
         LEFT JOIN LATERAL (SELECT * FROM cron_runs WHERE job_id = j.id ORDER BY id DESC LIMIT 1) r ON TRUE
        WHERE j.domain_id = $1 ORDER BY j.name, j.id`,
      [domain.id],
    );
    const blocked = cronBlocked(domain.domain_name);
    const now = new Date();
    return {
      blocked,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      jobs: rows.map((job) => {
        const schedule = parseCron(job.schedule);
        return {
          ...job,
          active: isJobActive(job.id),
          next_run_at: job.enabled && !blocked && schedule ? nextCronRun(schedule, now) : null,
        };
      }),
    };
  });

  fastify.post("/api/domains/:id/cron", planned(fastify, "cron", async (request, reply) => {
    const domain = await owned(request, reply);
    if (!domain) return reply;
    const input = cronJobInputSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    if (cronBlocked(domain.domain_name) === "not_isolated") {
      reply.code(409);
      return { error: "Zamanlanmış görevler yalnız kendi kullanıcısıyla çalışan PHP sitelerinde açılabilir." };
    }
    const { name, schedule, command, enabled } = input.data;
    const { rows } = await fastify.pg.query<JobRow>(
      `INSERT INTO cron_jobs (domain_id, name, schedule, command, enabled)
       SELECT $1, $2, $3, $4, $5 WHERE (SELECT COUNT(*) FROM cron_jobs WHERE domain_id = $1) < ${MAX_JOBS_PER_DOMAIN}
       RETURNING ${COLUMNS}`,
      [domain.id, name, schedule, command, enabled],
    );
    if (!rows[0]) {
      reply.code(409);
      return { error: `Bir alan adında en çok ${MAX_JOBS_PER_DOMAIN} görev olabilir.` };
    }
    reply.code(201);
    return { job: rows[0] };
  }));

  fastify.put("/api/domains/:id/cron/:jobId", async (request, reply) => {
    const found = await ownedJob(request, reply);
    if (!found) return reply;
    const input = cronJobInputSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const { name, schedule, command, enabled } = input.data;
    const { rows } = await fastify.pg.query<JobRow>(
      `UPDATE cron_jobs SET name = $2, schedule = $3, command = $4, enabled = $5 WHERE id = $1 RETURNING ${COLUMNS}`,
      [found.job.id, name, schedule, command, enabled],
    );
    return { job: rows[0] };
  });

  fastify.delete("/api/domains/:id/cron/:jobId", async (request, reply) => {
    const found = await ownedJob(request, reply);
    if (!found) return reply;
    await fastify.pg.query("DELETE FROM cron_jobs WHERE id = $1", [found.job.id]);
    return { ok: true };
  });

  fastify.post("/api/domains/:id/cron/:jobId/run", async (request, reply) => {
    const found = await ownedJob(request, reply);
    if (!found) return reply;
    const { domain, job } = found;
    if (cronBlocked(domain.domain_name)) {
      reply.code(409);
      return { error: "Site durdurulmuş, yeniden yayınlanmamış veya kendi kullanıcısıyla çalışmıyor; görev başlatılmadı." };
    }
    if (!enqueueJob(fastify.pg, { id: job.id, command: job.command, domain_name: domain.domain_name }, onError)) {
      reply.code(409);
      return { error: "Bu görev zaten sürüyor veya sırada bekliyor." };
    }
    reply.code(202);
    return { ok: true };
  });

  fastify.get("/api/domains/:id/cron/:jobId/runs", async (request, reply) => {
    const found = await ownedJob(request, reply);
    if (!found) return reply;
    const { rows } = await fastify.pg.query(
      "SELECT id, started_at, finished_at, exit_code, output FROM cron_runs WHERE job_id = $1 ORDER BY id DESC LIMIT 20",
      [found.job.id],
    );
    return { runs: rows };
  });
};

export default cronRoutes;
