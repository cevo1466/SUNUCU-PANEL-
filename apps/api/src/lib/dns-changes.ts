import type { FastifyBaseLogger } from "fastify";
import type { Pool, PoolClient } from "pg";
import { resolveCloudflareForDomainOwner } from "./customer-cloudflare.js";
import { planBulk, planRecords, planUndo, type BulkEdit, type DnsChange, type NewRecord, type StoredRecord } from "./dns-plan.js";
import { resolveZoneForDomain } from "./dns-sync.js";
import { BUILTIN_TEMPLATES, fillTemplate, type DnsTemplate, type TemplateRecord } from "./dns-templates.js";
import { parseZone } from "./dns-zone-import.js";
import { toCloudflarePayload } from "./dnsProvision.js";
import { env } from "../env.js";

export type ChangeRequest =
  | BulkEdit
  | { kind: "template"; template: string }
  | { kind: "import"; zone: string; replace: boolean }
  | { kind: "undo"; id: number };

/** İstek uygulanamaz; mesajı kullanıcıya gösterilir. */
export class DnsChangeError extends Error {}

const FIELDS = "id, record_type, name, content, ttl, priority, weight, port, proxied, cloudflare_id";
interface Domain {
  id: number;
  domain_name: string;
}

export async function listTemplates(pg: Pool): Promise<DnsTemplate[]> {
  const { rows } = await pg.query<{ id: number; name: string; records: TemplateRecord[] }>("SELECT id, name, records FROM dns_templates ORDER BY name");
  return [...BUILTIN_TEMPLATES, ...rows.map((row) => ({ ...row, id: String(row.id), builtin: false }))];
}

export async function dnsHistory(pg: Pool, domainId: number, before?: number) {
  const { rows } = await pg.query(
    `SELECT max(id)::int AS id, at, json_agg(json_build_object('before', before, 'after', after) ORDER BY id) AS changes
       FROM dns_record_history WHERE domain_id = $1 GROUP BY txid, at
     HAVING $2::int IS NULL OR max(id) < $2 ORDER BY max(id) DESC LIMIT 50`,
    [domainId, before ?? null],
  );
  return rows as Array<{ id: number; at: string; changes: Array<{ before: StoredRecord | null; after: StoredRecord | null }> }>;
}

export interface ChangePlan {
  changes: DnsChange[];
  warnings: string[];
}

export async function planChange(pg: Pool | PoolClient, domain: Domain, request: ChangeRequest): Promise<ChangePlan> {
  const { rows: current } = await pg.query<StoredRecord>(`SELECT ${FIELDS} FROM dns_records WHERE domain_id = $1 ORDER BY id`, [domain.id]);
  const warnings: string[] = [];
  let changes: DnsChange[];
  if (request.kind === "template") {
    const template = (await listTemplates(pg as Pool)).find((item) => item.id === request.template);
    if (!template) throw new DnsChangeError("Şablon bulunamadı.");
    let records: NewRecord[];
    try {
      records = fillTemplate(template.records, domain.domain_name, env.SERVER_PUBLIC_IP);
    } catch (err) {
      throw new DnsChangeError((err as Error).message);
    }
    changes = planRecords(current, records, domain.domain_name);
    if (template.note) warnings.push(template.note);
  } else if (request.kind === "import") {
    const { records, skipped } = await parseZone(request.zone, domain.domain_name);
    if (records.length === 0) throw new DnsChangeError("Dosyada içe aktarılabilecek bir kayıt yok.");
    if (records.length > 1_000) throw new DnsChangeError("Tek seferde en çok 1000 kayıt içe aktarılabilir.");
    changes = planRecords(current, records, domain.domain_name, request.replace);
    if (skipped.length) warnings.push(`Panelin desteklemediği ${skipped.length} kayıt atlanır: ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? "…" : "."}`);
  } else if (request.kind === "undo") {
    const { rows } = await pg.query<{ before: StoredRecord | null; after: StoredRecord | null }>(
      `SELECT h.before, h.after FROM dns_record_history h JOIN dns_record_history picked ON picked.id = $1 AND picked.domain_id = $2
        WHERE h.domain_id = $2 AND h.txid = picked.txid AND h.at = picked.at ORDER BY h.id DESC`,
      [request.id, domain.id],
    );
    if (rows.length === 0) throw new DnsChangeError("Geçmiş kaydı bulunamadı.");
    const undone = planUndo(current, rows, domain.domain_name);
    if (!undone) throw new DnsChangeError("Bu kayıtlar o günden beri yeniden değişmiş. Önce daha yeni değişiklikleri geri alın.");
    changes = undone;
  } else {
    changes = planBulk(current, request);
  }
  const kept = changes.filter((change) => !change.after && change.before?.cloudflare_id).length;
  if (kept) warnings.push(`Cloudflare'e daha önce yazılmış ${kept} kayıt yalnız panelden silinir. Cloudflare'dekini orada ayrıca silmeniz gerekir.`);
  if (request.kind !== "template" && changes.some((change) => change.before && change.before.record_type === "MX" && !change.after) && !changes.some((change) => change.after?.record_type === "MX")) {
    warnings.push("MX kaydı kalkıyor; bu alan adına gelen postalar etkilenebilir.");
  }
  return { changes, warnings };
}

/** Değişen kayıtları önce Cloudflare'e yazar; oraya yazılamayan kayıt panelde de eski halinde kalır. */
export async function applyChanges(pg: Pool, domain: Domain, changes: DnsChange[], log: FastifyBaseLogger) {
  const failed: Array<{ record: string; error: string }> = [];
  const accepted: DnsChange[] = [];
  const live = changes.filter((change) => change.before?.cloudflare_id && change.after);
  const client = (await resolveCloudflareForDomainOwner(pg, domain.id, domain.domain_name)).client;
  const zone = live.length ? (await resolveZoneForDomain(client, domain.domain_name)).zone : null;
  for (const change of changes) {
    if (zone && live.includes(change)) {
      try {
        await client.updateDnsRecord(zone.id, change.before!.cloudflare_id!, toCloudflarePayload({ ...change.after!, proxied: change.after!.proxied }));
      } catch (err) {
        log.warn({ err }, "Cloudflare kaydı güncellenemedi");
        failed.push({ record: `${change.after!.record_type} ${change.after!.name}`, error: (err as Error).message });
        continue;
      }
    }
    accepted.push(change);
  }
  const db = await pg.connect();
  try {
    await db.query("BEGIN");
    for (const { before, after } of accepted) {
      if (!after) {
        await db.query("DELETE FROM dns_records WHERE id = $1 AND domain_id = $2", [before!.id, domain.id]);
        continue;
      }
      const values = [after.record_type, after.name, after.content, after.ttl, after.priority ?? null, after.weight ?? null, after.port ?? null, after.proxied ?? false];
      if (before) {
        await db.query(
          `UPDATE dns_records SET record_type=$1, name=$2, content=$3, ttl=$4, priority=$5, weight=$6, port=$7, proxied=$8, synced_at=NOW() WHERE id=$9 AND domain_id=$10`,
          [...values, before.id, domain.id],
        );
      } else {
        // Geri alınan silmede kayıt Cloudflare'de duruyordur; bağı da geri gelir.
        await db.query(
          `INSERT INTO dns_records (record_type, name, content, ttl, priority, weight, port, proxied, domain_id, cloudflare_id, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, (SELECT $10::varchar WHERE NOT EXISTS (SELECT 1 FROM dns_records WHERE domain_id = $9 AND cloudflare_id = $10)), NOW())`,
          [...values, domain.id, (after as Partial<StoredRecord>).cloudflare_id ?? null],
        );
      }
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    db.release();
  }
  return { applied: accepted.length, failed };
}
