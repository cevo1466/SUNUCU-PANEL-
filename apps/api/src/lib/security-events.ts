import type { Pool } from "pg";
import { clip, formatAlertCard, isTelegramConfigured, sendTelegramMessage } from "./telegram.js";
import { KINDS, SOURCES, type EventKind, type Level, type Signal, type Source } from "./security-signals.js";

/**
 * Merkezi güvenlik olayları. Beş dakikada bir kaynaklar okunur; aynı şeyin
 * yinelenmesi yeni satır açmaz, sayıyı artırır. Bildirim yalnız olay açılınca
 * veya seviyesi yükselince gider.
 */
export const LEVELS = ["Bilgilendirme", "Düşük", "Orta", "Yüksek", "Kritik"] as const;
const TICK_MS = 5 * 60_000;
/** Bu kadar süre yinelenmeyen olay kapanır. */
const QUIET_DAYS = 7;
const KEEP_DAYS = 90;
const MAX_MESSAGES = 5;
const SYSTEM = "Panel";

export interface SecurityEvent {
  id: number;
  kind: EventKind;
  level: Level;
  ongoing: boolean;
  domain: string | null;
  subject: string | null;
  detail: string;
  count: number;
  first_at: Date;
  last_at: Date;
  seen_at: Date | null;
  closed_at: Date | null;
  history: Array<{ at: string; actor: string; text: string }>;
}

const entry = (actor: string, text: string) => JSON.stringify([{ at: new Date().toISOString(), actor, text }]);

export async function storeSignal(pg: Pool, signal: Signal, ongoing: boolean): Promise<void> {
  await pg.query(
    `INSERT INTO security_events AS e (key, kind, level, ongoing, domain, subject, detail, count, first_at, last_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
     ON CONFLICT (key) WHERE closed_at IS NULL DO UPDATE SET
       kind = EXCLUDED.kind, detail = EXCLUDED.detail, subject = EXCLUDED.subject,
       level = CASE WHEN e.ongoing THEN EXCLUDED.level ELSE GREATEST(e.level, EXCLUDED.level) END,
       count = CASE WHEN $10 THEN EXCLUDED.count ELSE e.count + EXCLUDED.count END,
       last_at = GREATEST(e.last_at, EXCLUDED.last_at),
       -- "Görüldü" denmiş olay ağırlaşırsa yeniden dikkat ister.
       seen_at = CASE WHEN EXCLUDED.level > e.level THEN NULL ELSE e.seen_at END`,
    [signal.key, signal.kind, signal.level, ongoing, signal.domain ?? null, signal.subject ?? null, signal.detail, signal.count ?? 1, signal.at, ongoing || signal.total === true],
  );
}

async function readSource(pg: Pool, source: Source): Promise<void> {
  const { rows } = await pg.query<{ cursor: Date }>(
    `INSERT INTO security_sources (source, cursor) VALUES ($1, now() - interval '1 day')
     ON CONFLICT (source) DO UPDATE SET source = EXCLUDED.source RETURNING cursor`,
    [source.name],
  );
  const { cursor } = rows[0];
  const signals = (await source.read(pg, cursor)) ?? [];
  for (const signal of signals) await storeSignal(pg, signal, source.ongoing !== undefined);
  if (source.ongoing) {
    await pg.query(
      `UPDATE security_events SET closed_at = now(), history = history || $3::jsonb
        WHERE closed_at IS NULL AND kind = ANY($1) AND NOT (key = ANY($2))`,
      [source.ongoing, signals.map((signal) => signal.key), entry(SYSTEM, "Sorun ortadan kalktı")],
    );
  }
  // İmleç okunan son olaya taşınır; okuma sırasında gelen olay sonraki turda görülür.
  const last = signals.reduce((latest, signal) => (signal.at > latest ? signal.at : latest), cursor);
  await pg.query("UPDATE security_sources SET cursor = $2, checked_at = now(), error = NULL WHERE source = $1", [source.name, last]);
}

async function notify(pg: Pool): Promise<void> {
  const silent = Object.entries(KINDS).filter(([, info]) => "announced" in info).map(([kind]) => kind);
  const { rows } = await pg.query<SecurityEvent>(
    `UPDATE security_events e SET notified_level = e.level
       FROM security_settings s
      WHERE e.closed_at IS NULL AND e.seen_at IS NULL AND e.level >= s.notify_level AND e.level > COALESCE(e.notified_level, -1) AND NOT (e.kind = ANY($1))
      RETURNING e.*`,
    [silent],
  );
  if (rows.length === 0 || !isTelegramConfigured()) return;
  rows.sort((a, b) => b.level - a.level);
  for (const [index, event] of rows.slice(0, MAX_MESSAGES).entries()) {
    const more = index === MAX_MESSAGES - 1 && rows.length > MAX_MESSAGES ? [["Diğer", `${rows.length - MAX_MESSAGES} olay daha panelde`] as [string, string]] : [];
    await sendTelegramMessage(formatAlertCard("critical", KINDS[event.kind].label, [["Seviye", LEVELS[event.level]], ["Olay", clip(event.detail, 300)], ["Öneri", KINDS[event.kind].advice], ...more]));
  }
}

let running: Promise<void> | null = null;
let turn = 0;

/** `everything`: seyrek okunan kaynaklar da sırasını beklemez. */
export function collectSecurityEvents(pg: Pool, onError: (err: unknown) => void, everything = false): Promise<void> {
  running ??= (async () => {
    const due = SOURCES.filter((source) => everything || turn % source.every === 0);
    turn += 1;
    for (const source of due) {
      try {
        await readSource(pg, source);
      } catch (err) {
        // Güvenlik servisinin kurulu olmaması arıza değildir.
        const absent = (err as { status?: number }).status === 503;
        if (!absent) onError(err);
        await pg.query("UPDATE security_sources SET checked_at = now(), error = $2 WHERE source = $1", [source.name, absent ? null : String((err as Error).message).slice(0, 300)]);
      }
    }
    await pg.query(
      `UPDATE security_events SET closed_at = now(), history = history || $1::jsonb
        WHERE closed_at IS NULL AND NOT ongoing AND last_at < now() - make_interval(days => ${QUIET_DAYS})`,
      [entry(SYSTEM, `${QUIET_DAYS} gündür yinelenmedi`)],
    );
    await pg.query(`DELETE FROM security_events WHERE closed_at < now() - make_interval(days => ${KEEP_DAYS})`);
    await notify(pg);
  })().finally(() => {
    running = null;
  });
  return running;
}

export function startSecurityEvents(pg: Pool, onError: (err: unknown) => void): void {
  const tick = () => void collectSecurityEvents(pg, onError).catch(onError);
  setInterval(tick, TICK_MS).unref();
  // Açılışta servisler otursun.
  setTimeout(tick, 60_000).unref();
}

export async function listSecurityEvents(pg: Pool) {
  const [{ rows: events }, { rows: sources }, { rows: settings }] = await Promise.all([
    pg.query<SecurityEvent>(
      `SELECT id::int, kind, level, ongoing, domain, subject, detail, count, first_at, last_at, seen_at, closed_at, history
         FROM security_events ORDER BY closed_at IS NOT NULL, seen_at IS NOT NULL, level DESC, last_at DESC LIMIT 500`,
    ),
    pg.query<{ source: string; checked_at: Date | null; error: string | null }>("SELECT source, checked_at, error FROM security_sources"),
    pg.query<{ notify_level: number | null }>("SELECT notify_level FROM security_settings"),
  ]);
  return {
    events: events.map((event) => ({ ...event, ...KINDS[event.kind], announced: undefined })),
    failed: sources.filter((row) => row.error).map((row) => ({ label: SOURCES.find((source) => source.name === row.source)?.label ?? row.source, error: row.error })),
    checked_at: sources.reduce<Date | null>((latest, row) => (row.checked_at && (!latest || row.checked_at > latest) ? row.checked_at : latest), null),
    notify_level: settings[0]?.notify_level ?? null,
    telegram: isTelegramConfigured(),
  };
}

/** Süren sorun elle kapatılamaz; nedeni giderilince kendisi kapanır. */
export async function changeSecurityEvent(pg: Pool, id: number, action: "seen" | "close", actor: string): Promise<string | null> {
  const { rows } = await pg.query<{ detail: string }>(
    action === "seen"
      ? "UPDATE security_events SET seen_at = now(), history = history || $2::jsonb WHERE id = $1 AND closed_at IS NULL AND seen_at IS NULL RETURNING detail"
      : "UPDATE security_events SET closed_at = now(), history = history || $2::jsonb WHERE id = $1 AND closed_at IS NULL AND NOT ongoing RETURNING detail",
    [id, entry(actor, action === "seen" ? "Görüldü olarak işaretledi" : "Kapattı")],
  );
  return rows[0]?.detail ?? null;
}

export const saveNotifyLevel = (pg: Pool, level: number | null) => pg.query("UPDATE security_settings SET notify_level = $1", [level]);
