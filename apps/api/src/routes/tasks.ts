import type { FastifyPluginAsync } from "fastify";
import type { Area } from "../lib/members.js";

/**
 * Uzun süren işlerin tek listesi: yedek, geri yükleme, WordPress, uygulama yayını ve taşıma.
 *
 * Her satır işin kendi tablosundan okunur, ayrı bir kopya tutulmaz; böylece listede duran durum gerçek durumdur.
 * Herkes yalnız kendi alan adlarının ve uygulamalarının işlerini görür.
 */
const WORDPRESS: Record<string, string> = {
  update: "WordPress güncellemesi", staging: "WordPress deneme kopyası", clone: "WordPress kopyalama", push: "WordPress canlıya aktarma", revert: "WordPress geri alma",
};
const RESTORES: Record<string, string> = { restore: "Geri yükleme", "account-backup": "Hesap yedeği", "account-restore": "Hesap geri yüklemesi" };

interface Row {
  source: "backup" | "restore" | "wordpress" | "app" | "migration" | "module";
  id: string;
  kind: string | null;
  target: string;
  domain_id: number | null;
  ref: number | null;
  status: string;
  step: string | null;
  error: string | null;
  started_at: Date;
  finished_at: Date | null;
}
const STATE: Record<string, "running" | "ok" | "partial" | "failed" | "cancelled" | "review"> = {
  running: "running", queued: "running", analyzing: "running", ok: "ok", done: "ok", live: "ok", succeeded: "ok", partial: "partial", review: "review", failed: "failed", rolled_back: "failed", cancelled: "cancelled",
  ready: "review", paused: "review", reverted: "cancelled", closed: "ok",
};
const AREA: Record<Row["source"], Area | null> = { backup: "backups", restore: "backups", wordpress: "wordpress", app: "apps", migration: null, module: null };

const TASKS = `
WITH mine AS (
  SELECT d.id, d.domain_name FROM domains d JOIN users u ON u.id = d.user_id
   WHERE ($1 = 'admin' OR d.user_id = $2 OR ($1 = 'reseller' AND u.reseller_id = $2)) AND ($3::int[] IS NULL OR d.id = ANY($3))
)
(SELECT 'backup' AS source, r.id::text, r.kind::text, r.domain_name::text AS target, m.id AS domain_id, NULL::int AS ref, r.status::text, NULL::text AS step, r.error,
        r.started_at::timestamptz AS started_at, r.finished_at::timestamptz AS finished_at
   FROM backup_runs r LEFT JOIN mine m ON m.domain_name = r.domain_name
  WHERE (r.kind = 'domain' AND m.id IS NOT NULL) OR ($1 = 'admin' AND r.kind = 'panel-state')
  ORDER BY r.id DESC LIMIT 15)
UNION ALL
(SELECT 'restore', j.id::text, j.kind, COALESCE(m.domain_name, j.scope), m.id, NULL, j.status,
        (SELECT s->>'label' FROM jsonb_array_elements(j.steps) s WHERE s->>'state' = 'running' LIMIT 1), j.error, j.created_at, j.finished_at
   FROM backup_jobs j LEFT JOIN mine m ON m.id = j.domain_id WHERE m.id IS NOT NULL OR $1 = 'admin'
  ORDER BY j.id DESC LIMIT 15)
UNION ALL
(SELECT 'wordpress', j.id, j.kind, m.domain_name, m.id, w.id, j.state,
        (SELECT s->>'name' FROM jsonb_array_elements(j.steps) s WHERE s->>'state' = 'running' LIMIT 1), j.result->>'error', j.created_at, j.finished_at
   FROM wordpress_jobs j JOIN wordpress_sites w ON w.id = j.site_id JOIN mine m ON m.id = w.domain_id
  ORDER BY j.created_at DESC LIMIT 15)
UNION ALL
(SELECT 'app', r.id::text, r.trigger, a.name, NULL, a.id, CASE WHEN r.status IN ('live', 'failed') THEN r.status ELSE 'running' END, NULL, r.error, r.created_at, r.finished_at
   FROM app_releases r JOIN apps a ON a.id = r.app_id LEFT JOIN users u ON u.id = a.user_id
  WHERE $1 = 'admin' OR a.user_id = $2 OR ($1 = 'reseller' AND u.reseller_id = $2)
  ORDER BY r.id DESC LIMIT 15)
UNION ALL
(SELECT 'migration', g.id::text, g.kind, COALESCE(g.files->0->>'name', ''), NULL, g.id::int, g.status, g.progress->>'text', g.error, g.created_at, g.finished_at
   FROM migrations_in g WHERE $1 = 'admin' ORDER BY g.id DESC LIMIT 10)
UNION ALL
(SELECT 'module', mj.id::text, mj.action, mj.module_id, NULL, NULL, mj.status, mj.stage, mj.error, mj.created_at, mj.finished_at
   FROM module_jobs mj WHERE $1 = 'admin' ORDER BY mj.created_at DESC LIMIT 15)`;

function describe(row: Row): { title: string; href: string } {
  const domain = row.domain_id === null ? null : `/domains/${row.domain_id}`;
  if (row.source === "backup") return row.kind === "panel-state" ? { title: "Panel yedeği", href: "/backups" } : { title: "Yedek", href: `${domain}?tab=backups` };
  if (row.source === "restore") return { title: RESTORES[row.kind ?? ""] ?? "Geri yükleme", href: domain ? `${domain}?tab=backups` : "/backups" };
  if (row.source === "wordpress") return { title: WORDPRESS[row.kind ?? ""] ?? "WordPress işi", href: `/wordpress/${row.ref}` };
  if (row.source === "app") return { title: row.kind === "rollback" ? "Uygulama geri dönüşü" : "Uygulama yayını", href: `/apps/${row.ref}` };
  if (row.source === "module") return { title: "Modül işlemi", href: "/tools/modules" };
  return { title: "Site taşıma", href: `/migration/${row.ref}` };
}

const tasksRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/tasks", { preHandler: fastify.requireAuth }, async (request) => {
    const user = request.currentUser!, scope = user.member;
    const { rows } = await fastify.pg.query<Row>(TASKS, [user.role, user.id, scope?.domains ?? null]);
    const visible = rows.filter((row) => {
      const area = AREA[row.source];
      return !scope || (area !== null && Boolean(scope.areas[area]));
    });
    const tasks = visible.map((row) => ({
      id: `${row.source}-${row.id}`, ...describe(row), target: row.target, state: STATE[row.status] ?? "running",
      step: row.step, error: row.error, started_at: row.started_at, finished_at: row.finished_at,
    }));
    // Sürenler ve karar bekleyenler üstte, sonra en yeni.
    const weight = (state: string) => (state === "running" ? 0 : 1);
    tasks.sort((a, b) => weight(a.state) - weight(b.state) || +new Date(b.started_at) - +new Date(a.started_at));
    return { tasks: tasks.slice(0, 40), running: tasks.filter((task) => task.state === "running").length };
  });
};

export default tasksRoutes;
