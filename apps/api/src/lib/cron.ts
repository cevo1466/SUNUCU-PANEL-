import { spawn } from "node:child_process";
import type { Pool } from "pg";
import { cronMatches, parseCron } from "@studio-panel/shared";
import { isPublishPaused, isSymlinkGuardMissing } from "./domain.js";
import { rootArgs } from "./root.js";
import { isIsolated } from "./site-user.js";

/**
 * Sitelerin zamanlanmış görevleri. Komut, sitenin kendi yetkisiz kullanıcısıyla
 * çalışır (ops/scripts/site-user.sh cron); süre, bellek ve süreç sınırını o
 * betik koyar. Kaçırılan dakikalar sonradan çalıştırılmaz.
 */
export const MAX_JOBS_PER_DOMAIN = 20;
const MAX_PARALLEL = 4;
const MAX_WAITING = 200;
const KEPT_RUNS = 20;
const MAX_OUTPUT = 32 * 1024;

export interface DueJob {
  id: number;
  domain_name: string;
  command: string;
}

/** Görev şu an neden çalıştırılamaz; çalışabiliyorsa null. */
export function cronBlocked(domainName: string): "not_isolated" | "paused" | "unpublished" | null {
  if (!isIsolated(domainName)) return "not_isolated";
  if (isPublishPaused(domainName)) return "paused";
  return isSymlinkGuardMissing(domainName) ? "unpublished" : null;
}

const active = new Set<number>();
const waiting: DueJob[] = [];
let running = 0;

/** Görev sürüyor veya sırasını bekliyor; bekleyen görevin geçmişte henüz satırı yoktur. */
export const isJobActive = (id: number): boolean => active.has(id);

function execute(job: DueJob): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("sudo", rootArgs("site-user.sh", "cron", job.domain_name, String(job.id)), {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = Buffer.alloc(0);
    const collect = (chunk: Buffer) => {
      output = Buffer.concat([output, chunk]);
      // Hata çoğunlukla sondadır; taşan çıktının başı atılır.
      if (output.length > MAX_OUTPUT * 2) output = output.subarray(-MAX_OUTPUT);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (err) => resolve({ code: 127, output: err.message }));
    // Komut kendini gruptan ayıran bir süreç bıraktıysa o, çıktıyı açık tutar.
    child.on("exit", () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000).unref();
    });
    child.on("close", (code) =>
      // PostgreSQL metinde NUL kabul etmez.
      resolve({ code, output: output.subarray(-MAX_OUTPUT).toString("utf8").replaceAll("\u0000", "") }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(job.command);
  });
}

async function runJob(pg: Pool, job: DueJob): Promise<void> {
  // Sırada beklerken site durdurulmuş veya görev silinmiş olabilir.
  if (cronBlocked(job.domain_name)) return;
  const { rows } = await pg.query<{ id: string }>(
    "INSERT INTO cron_runs (job_id) SELECT id FROM cron_jobs WHERE id = $1 RETURNING id",
    [job.id],
  );
  if (!rows[0]) return;
  const { code, output } = await execute(job);
  await pg.query("UPDATE cron_runs SET finished_at = NOW(), exit_code = $2, output = $3 WHERE id = $1", [
    rows[0].id,
    code,
    output,
  ]);
  await pg.query(
    `DELETE FROM cron_runs WHERE job_id = $1 AND id NOT IN
       (SELECT id FROM cron_runs WHERE job_id = $1 ORDER BY id DESC LIMIT ${KEPT_RUNS})`,
    [job.id],
  );
}

function pump(pg: Pool, onError: (err: unknown) => void): void {
  while (running < MAX_PARALLEL && waiting.length) {
    const job = waiting.shift()!;
    running += 1;
    void runJob(pg, job)
      .catch(onError)
      .finally(() => {
        running -= 1;
        active.delete(job.id);
        pump(pg, onError);
      });
  }
}

/** @returns Görev zaten sürüyor veya sırada bekliyorsa false; aynı görev üst üste binmez. */
export function enqueueJob(pg: Pool, job: DueJob, onError: (err: unknown) => void): boolean {
  if (active.has(job.id) || waiting.length >= MAX_WAITING) return false;
  active.add(job.id);
  waiting.push(job);
  pump(pg, onError);
  return true;
}

async function runDue(pg: Pool, minute: Date, onError: (err: unknown) => void): Promise<void> {
  const { rows } = await pg.query<DueJob & { schedule: string }>(
    `SELECT j.id, j.schedule, j.command, d.domain_name
       FROM cron_jobs j JOIN domains d ON d.id = j.domain_id WHERE j.enabled AND account_suspended(d.user_id, 'cron') IS DISTINCT FROM 'closed' ORDER BY j.id`,
  );
  for (const job of rows) {
    const schedule = parseCron(job.schedule);
    if (schedule && cronMatches(schedule, minute) && !cronBlocked(job.domain_name)) enqueueJob(pg, job, onError);
  }
}

export function startCronScheduler(pg: Pool, onError: (err: unknown) => void): void {
  // Panel yeniden başlarken süren görevlerin sonucu artık bilinemez.
  void pg.query("UPDATE cron_runs SET finished_at = NOW() WHERE finished_at IS NULL").catch(onError);
  const arm = () => {
    const next = Math.floor(Date.now() / 60_000) * 60_000 + 60_000;
    setTimeout(() => {
      arm();
      void runDue(pg, new Date(next), onError).catch(onError);
      // Zamanlayıcı erken ateşlerse aynı dakika ikinci kez kurulmasın.
    }, next - Date.now() + 50).unref();
  };
  arm();
}
