import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { domainRootPath, VHOSTS_ROOT } from "../lib/domain.js";
import { withDomainLock } from "../lib/domain-lock.js";
import { assertNoSymlinkEscape, makeSafeRoot, resolveWithinRoot } from "../lib/safe-path.js";
import { remoteEnabled } from "../lib/remote-backup.js";
import { domainUsage } from "../lib/domain-usage.js";

const trashDir = (id: string) => path.join(VHOSTS_ROOT.resolved, ".studio-panel-trash", z.string().uuid().parse(id));

export async function expireTrash(pg: Pool) {
  const { rows } = await pg.query("SELECT id,domain_name FROM panel_trash WHERE state='ready' AND created_at < now()-interval '30 days' ORDER BY created_at LIMIT 100");
  for (const row of rows) {
    await withDomainLock(row.domain_name, async () => {
      await fs.rm(trashDir(row.id), { recursive: true, force: true });
      await pg.query("DELETE FROM panel_trash WHERE id=$1", [row.id]);
    });
  }
  await pg.query("DELETE FROM panel_activity WHERE created_at < now()-interval '90 days'");
  await pg.query("DELETE FROM panel_jobs WHERE finished_at < now()-interval '90 days'");
  await pg.query("DELETE FROM dns_change_history WHERE created_at < now()-interval '90 days'");
}

const operations: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", app.requireAdmin);
  app.get("/api/operations", async () => {
    const [jobs, activity, trash, remote, recoveries] = await Promise.all([
      app.pg.query("SELECT * FROM panel_jobs ORDER BY id DESC LIMIT 30"),
      app.pg.query("SELECT a.*, u.username FROM panel_activity a LEFT JOIN users u ON u.id=a.actor ORDER BY a.id DESC LIMIT 50"),
      app.pg.query("SELECT * FROM panel_trash ORDER BY created_at DESC LIMIT 200"),
      app.pg.query("SELECT r.*, d.domain_name FROM remote_backups r JOIN domains d ON d.id=r.domain_id ORDER BY verified_at DESC LIMIT 50"),
      app.pg.query("SELECT domain_name,started_at,status,manifest FROM backup_runs WHERE manifest->>'action'='restore' ORDER BY id DESC LIMIT 20"),
    ]);
    return { jobs: jobs.rows, activity: activity.rows, trash: trash.rows, remote: remote.rows,
      enabled: remoteEnabled(), recoveries: recoveries.rows };
  });

  app.get("/api/operations/usage", async () => {
    const { rows } = await app.pg.query("SELECT id, domain_name FROM domains ORDER BY domain_name");
    const ids = new Map(rows.map(row => [row.domain_name, row.id]));
    const usage = await domainUsage(rows.map(row => row.domain_name));
    return { items: usage.map(row => ({ ...row, id: ids.get(row.domain_name) })) };
  });

  app.post("/api/operations/jobs", async (req, reply) => {
    const data = z.object({ id: z.number().int().positive(), task: z.enum(["snapshot", "verify", "remote"]),
      archive: z.string().max(128).optional() }).safeParse(req.body);
    if (!data.success || (data.data.task === "remote" && !data.data.archive))
      return reply.code(400).send({ error: "Geçersiz görev." });
    const { id, task, archive } = data.data;
    const { rows } = await app.pg.query(
      "INSERT INTO panel_jobs (domain_id,domain_name,actor,task,archive) SELECT id,domain_name,$2,$3,$4 FROM domains WHERE id=$1 ON CONFLICT DO NOTHING RETURNING id",
      [id, req.currentUser!.id, task, archive]);
    if (!rows.length) return reply.code(409).send({ error: "Domain bulunamadı veya görev zaten sırada." });
    return reply.code(202).send(rows[0]);
  });

  app.get("/api/operations/trash/:id/archive", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Geçersiz kimlik." });
    const { rows: [row] } = await app.pg.query("SELECT * FROM panel_trash WHERE id=$1 AND kind='domain'", [id.data]);
    if (!row) return reply.code(404).send({ error: "Arşiv yok." });
    reply.header("content-disposition", 'attachment; filename="' + row.domain_name + '-recovery.tar.gz"');
    return reply.type("application/gzip").send(createReadStream(path.join(trashDir(id.data), "backups", path.basename(row.item))));
  });

  app.post("/api/operations/trash/:id/restore", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "Geçersiz kimlik." });
    const { rows: [row] } = await app.pg.query("SELECT t.* FROM panel_trash t JOIN domains d ON d.id=t.domain_id WHERE t.id=$1 AND t.kind='file' AND t.domain_name=d.domain_name", [id.data]);
    if (!row) return reply.code(404).send({ error: "Dosya veya bağlı domain bulunamadı." });
    return withDomainLock(row.domain_name, async () => {
      const root = makeSafeRoot(domainRootPath(row.domain_name));
      const target = resolveWithinRoot(root, row.item);
      await assertNoSymlinkEscape(root, target);
      if (await fs.lstat(target).then(() => true, err => err.code !== "ENOENT"))
        return reply.code(409).send({ error: "Hedef dolu. Önce mevcut öğeyi taşıyın." });
      if (!(await fs.stat(path.dirname(target)).catch(() => null))?.isDirectory())
        return reply.code(409).send({ error: "Önce üst klasörü geri yükleyin." });
      const folder = trashDir(row.id);
      await fs.rename(path.join(folder, "entry"), target);
      await app.pg.query("DELETE FROM panel_trash WHERE id=$1", [row.id]);
      await fs.rmdir(folder).catch(() => {});
      return { ok: true };
    });
  });
};
export default operations;
