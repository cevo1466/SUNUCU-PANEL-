import { createHash } from "node:crypto";
import { txtKind } from "./dns-conflicts.js";
import { zoneName, type ZoneRecord } from "./localDns.js";

/** Panelde duran kayıt. */
export interface StoredRecord extends ZoneRecord {
  id: number;
  proxied: boolean;
  cloudflare_id: string | null;
}
export type NewRecord = ZoneRecord & { proxied?: boolean };
/** before yoksa ekleme, after yoksa silme, ikisi de varsa değişiklik. */
export interface DnsChange {
  before: StoredRecord | null;
  after: NewRecord | null;
}

const HOST_TYPES = new Set(["CNAME", "MX", "NS", "SRV"]);
const ADDRESS_TYPES = new Set(["A", "AAAA"]);

export function value(record: ZoneRecord): string {
  const content = HOST_TYPES.has(record.record_type) ? record.content.replace(/\.$/, "").toLowerCase() : record.content.trim();
  const numbers = record.record_type === "MX" ? [record.priority ?? 0] : record.record_type === "SRV" ? [record.priority ?? 0, record.weight ?? 0, record.port ?? 0] : [];
  return [...numbers, content].join(" ");
}

const nameIn = (record: ZoneRecord, domain: string) => zoneName(record.name.toLowerCase().replace(/\.$/, ""), domain);
const identity = (record: ZoneRecord, domain: string) => `${record.record_type} ${nameIn(record, domain)} ${value(record)}`;

/**
 * Yeni kayıt dururken eskisi kalamaz mı? Aynı adda ikinci SPF postayı geçersiz kılar,
 * CNAME yanında başka kayıt duramaz, eski MX postanın bir kısmını eski sunucuya götürür.
 */
function replaces(next: NewRecord, old: ZoneRecord, domain: string): boolean {
  if (nameIn(next, domain) !== nameIn(old, domain)) return false;
  if (next.record_type === "CNAME" || old.record_type === "CNAME") return true;
  if (ADDRESS_TYPES.has(next.record_type)) return next.record_type === old.record_type;
  if (next.record_type === "MX") return old.record_type === "MX";
  if (next.record_type !== "TXT" || old.record_type !== "TXT") return false;
  const kind = txtKind(next.name, next.content);
  return kind !== null && kind === txtKind(old.name, old.content);
}

/** İstenen kayıtları yerleştirir. `replaceAll` ise listede olmayan bütün kayıtlar kalkar. */
export function planRecords(current: StoredRecord[], wanted: NewRecord[], domain: string, replaceAll = false): DnsChange[] {
  const byIdentity = new Map(current.map((record) => [identity(record, domain), record]));
  const kept = new Set<number>();
  const added: NewRecord[] = [];
  const seen = new Set<string>();
  for (const record of wanted) {
    const key = identity(record, domain);
    if (seen.has(key)) continue;
    seen.add(key);
    const same = byIdentity.get(key);
    if (same) kept.add(same.id);
    else added.push(record);
  }
  const removed = current.filter((record) => !kept.has(record.id) && (replaceAll || wanted.some((next) => replaces(next, record, domain))));
  return [...removed.map((before) => ({ before, after: null })), ...added.map((after) => ({ before: null, after }))];
}

export type BulkEdit = { kind: "ttl"; ids: number[]; ttl: number } | { kind: "content"; ids: number[]; from: string; to: string } | { kind: "delete"; ids: number[] };

export function planBulk(current: StoredRecord[], edit: BulkEdit): DnsChange[] {
  const chosen = current.filter((record) => edit.ids.includes(record.id));
  if (edit.kind === "delete") return chosen.map((before) => ({ before, after: null }));
  if (edit.kind === "ttl") return chosen.filter((record) => record.ttl !== edit.ttl).map((before) => ({ before, after: { ...before, ttl: edit.ttl } }));
  // Yalnız değerin tamamı eşleşirse: 10.0.0.1 ararken 10.0.0.10 bozulmaz.
  return chosen.filter((record) => record.content === edit.from).map((before) => ({ before, after: { ...before, content: edit.to } }));
}

/** Geçmişteki bir değişikliği tersine çevirir; kayıt o günden beri değiştiyse null döner. */
export function planUndo(current: StoredRecord[], history: Array<{ before: StoredRecord | null; after: StoredRecord | null }>, domain: string): DnsChange[] | null {
  const same = (left: ZoneRecord, right: ZoneRecord) => identity(left, domain) === identity(right, domain) && left.ttl === right.ttl;
  const changes: DnsChange[] = [];
  const used = new Set<number>();
  for (const { before, after } of history) {
    const now = after && (current.find((record) => record.id === after.id && same(record, after)) ?? current.find((record) => !used.has(record.id) && same(record, after)));
    if (after && !now) return null;
    if (now) used.add(now.id);
    if (!after && before && current.some((record) => same(record, before))) continue;
    changes.push({ before: now ?? null, after: before });
  }
  return changes;
}

/** Uygulanan değişiklik, önizlemede görülenle aynı mı? */
export function revision(changes: DnsChange[]): string {
  const row = (record: NewRecord | null) => record && [("id" in record && record.id) || 0, record.record_type, record.name, value(record), record.ttl, record.proxied ?? false];
  return createHash("sha256").update(JSON.stringify(changes.map(({ before, after }) => [row(before), row(after)]))).digest("hex").slice(0, 24);
}
