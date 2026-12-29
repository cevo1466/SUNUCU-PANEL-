import type { Pool } from "pg";
import { AppError } from "../apps.js";
import { isPublishPaused } from "../domain.js";
import { repairPermissions } from "../isolation.js";
import { detectMx, setMailRouting } from "../mail-routing.js";
import { liveConf, publishPreview, republish, restoreConf } from "../publishing.js";
import { siteUserCtl } from "../site-user.js";
import { setMaintenance, togglePlugin, wordpressSites } from "../wp-center.js";
import type { DiagnosedDomain } from "./collect.js";
import { note, runDiagnosis, type Incident, type Run } from "./incidents.js";
import type { RepairKind, Symptom } from "./rules.js";

/**
 * Teşhisin önerdiği dar kapsamlı onarımlar. Her biri tek siteye dokunur; önce ne yapacağını
 * söyler, eski durumu saklar, bitince aynı ölçümü yineler ve sorun sürüyorsa geri döner.
 */
export interface RepairPreview {
  kind: RepairKind;
  label: string;
  /** Değişecek olanlar. */
  changes: string[];
  /** Dokunulmayanlar. */
  keeps: string[];
  interruption: string;
  rollback: string;
}
interface Plan extends RepairPreview {
  apply: () => Promise<void>;
  undo: (() => Promise<void>) | null;
}

async function plan(pg: Pool, domain: DiagnosedDomain, incident: Incident): Promise<Plan> {
  const repair = incident.finding.repair;
  if (!repair) throw new AppError(409, "Bu olay için otomatik onarım yok. Önerilen işlemi elle yapın.");
  if (incident.closed_at) throw new AppError(409, "Bu olay kapanmış; onarım gerekmiyor.");
  const name = domain.domain_name, base = { kind: repair.kind, label: repair.label };
  if (["restart_pool", "republish", "permissions"].includes(repair.kind) && isPublishPaused(name)) throw new AppError(409, "Sitenin yayını durdurulmuş. Önce yayını sürdürün.");
  const wordpress = async () => {
    const [site] = await wordpressSites(pg, "w.domain_id = $1 AND w.unsupported IS NULL", [domain.id]);
    if (!site) throw new AppError(409, "WordPress kurulumu bulunamadı. WordPress sayfasından yeniden tarayın.");
    return site;
  };
  switch (repair.kind) {
    case "restart_pool":
      return { ...base, changes: ["Sitenin PHP havuzu kayıtlı ayarlarıyla yeniden kurulur."], keeps: ["Site dosyaları, veritabanı ve PHP ayarları"], interruption: "Havuz zaten yanıt vermediği için bu sitede ek kesinti olmaz. Aynı PHP sürümünü kullanan diğer sitelerin istekleri birkaç saniye bekleyebilir.", rollback: "Ayar değişmediği için geri alınacak bir şey yok.",
        apply: async () => { await siteUserCtl("pool", name); }, undo: null };
    case "republish": {
      const [preview, live] = [await publishPreview(pg, domain.id), liveConf(name)];
      return { ...base, changes: [live === null ? "Alan adının Nginx ayarı panel kaydından üretilir ve yayınlanır." : "Alan adının Nginx ayarı panel kaydından yeniden üretilir.", ...(preview?.custom_vhost ? ["Dosyada elle yapılmış değişiklik var; yayından kalkar."] : [])], keeps: ["SSL sertifikası, site dosyaları, yönlendirmeler ve ek adlar"], interruption: "Kesinti beklenmez; Nginx ayarı denenir, geçerse yüklenir.", rollback: live === null ? "Sorun sürerse yeni ayar yerinde kalır; önceki bir ayar yoktu." : "Sorun sürerse önceki Nginx ayarı aynen geri konur.",
        apply: () => republish(pg, domain.id), undo: live === null ? null : () => restoreConf(pg, domain.id, live) };
    }
    case "permissions":
      return { ...base, changes: ["Yalnız web sunucusunun okuyamadığı dosya ve klasörlere okuma izni eklenir."], keeps: ["Dosyaların sahibi, içeriği ve yazma izinleri", "Diğer sitelere kapalı olan klasör sınırı"], interruption: "Kesinti olmaz.", rollback: "Yalnız okuma izni eklendiği için geri alınmaz.",
        apply: async () => {
          const { rows } = await pg.query<{ id: number; domain_name: string; directory_path: string }>("SELECT id, domain_name, directory_path FROM domains WHERE id = $1", [domain.id]);
          await repairPermissions(pg, rows[0]);
        }, undo: null };
    case "mail_external": {
      // Aradan geçen sürede MX değişmiş olabilir; eski bulguya göre posta yönü çevrilmez.
      const mx = await detectMx(name);
      if (["here", "none", "unknown"].includes(mx.provider)) throw new AppError(409, "MX kaydı artık harici bir sağlayıcıyı göstermiyor. Teşhisi yeniden çalıştırın.");
      return { ...base, changes: ["Bu sunucu, alan adına gelen postayı artık kendisi teslim almaz.", "Sitelerden bu alan adına giden iletiler MX kaydındaki sağlayıcıya iletilir."], keeps: ["Yerel kutular ve içlerindeki iletiler", "DNS kayıtları"], interruption: "Kesinti olmaz.", rollback: "Sorun sürerse posta yönü yeniden bu sunucu yapılır.",
        apply: async () => { await setMailRouting(pg, domain.id, "external"); }, undo: async () => { await setMailRouting(pg, domain.id, "local"); } };
    }
    case "disable_plugin": {
      const site = await wordpress(), slug = repair.params?.slug ?? "";
      if (!/^[\w.-]{1,200}$/.test(slug)) throw new AppError(409, "Eklenti belirlenemedi.");
      return { ...base, changes: [`${slug} eklentisi kapatılır.`], keeps: ["Eklentinin dosyaları, ayarları ve verisi", "Diğer eklentiler"], interruption: "Eklentinin sunduğu özellik (ör. form, ödeme) kapalı kalır.", rollback: "Site düzelmezse eklenti yeniden açılır.",
        apply: () => togglePlugin(site, slug, false), undo: () => togglePlugin(site, slug, true) };
    }
    case "resume_maintenance": {
      const site = await wordpress();
      return { ...base, changes: ["WordPress bakım dosyası kaldırılır; site ziyaretçiye açılır."], keeps: ["Site dosyaları ve veritabanı"], interruption: "Kesinti olmaz.", rollback: "Site hata verirse bakım kipi yeniden açılır.", apply: () => setMaintenance(site, false), undo: () => setMaintenance(site, true) };
    }
  }
}

export async function repairPreview(pg: Pool, domain: DiagnosedDomain, incident: Incident): Promise<RepairPreview> {
  const { apply: _apply, undo: _undo, ...preview } = await plan(pg, domain, incident);
  return preview;
}

const busy = new Set<number>();
export interface RepairResult {
  outcome: "fixed" | "reverted" | "unchanged" | "unverified";
  message: string;
  run: Run;
}
export async function repairIncident(pg: Pool, domain: DiagnosedDomain, incident: Incident, actor: string): Promise<RepairResult> {
  if (busy.has(domain.id)) throw new AppError(409, "Bu sitede başka bir onarım sürüyor.");
  busy.add(domain.id);
  try {
    const step = await plan(pg, domain, incident);
    const symptom: Symptom = ({ web: "site_down", ssl: "ssl", dns: "site_down", mail: "mail_in", wordpress: "site_down", resource: "full" } as const)[incident.finding.service];
    await note(pg, incident.id, `${actor} onarımı başlattı: ${step.label}`);
    const undo = async (why: string) => {
      if (!step.undo) return false;
      await step.undo();
      await note(pg, incident.id, `${why} Önceki duruma dönüldü.`);
      return true;
    };
    try {
      await step.apply();
    } catch (err) {
      const reverted = await undo("Onarım uygulanamadı.").catch(() => false);
      await note(pg, incident.id, `Onarım uygulanamadı: ${(err as Error).message}`);
      throw new AppError(409, `Onarım uygulanamadı: ${(err as Error).message}${reverted ? " Önceki duruma dönüldü." : ""}`);
    }
    const { run } = await runDiagnosis(pg, domain, symptom, "repair");
    const { rows } = await pg.query<{ closed_at: Date | null }>("SELECT closed_at FROM diagnosis_incidents WHERE id = $1", [incident.id]);
    if (rows[0]?.closed_at) return { outcome: "fixed", message: "Sorun giderildi; yeni ölçüm sağlıklı.", run };
    const remains = run.findings.some((finding) => finding.cause === incident.cause);
    const other = run.findings.find((finding) => finding.severity === "critical" && ["web", "wordpress"].includes(finding.service));
    if (!remains && !other) {
      await note(pg, incident.id, "Onarım uygulandı; ölçüm tamamlanamadığı için sonuç doğrulanamadı.");
      return { outcome: "unverified", message: "Onarım uygulandı ama sonucu ölçülemedi. Teşhisi birkaç dakika sonra yineleyin.", run };
    }
    // Belirtilen neden kalkmış ama site başka nedenle bozuksa onarım yine de yerinde kalır.
    if (!remains) return { outcome: "unchanged", message: `Bu neden giderildi ama site hâlâ açılmıyor: ${other!.title}`, run };
    if (await undo("Onarım sorunu gidermedi.")) return { outcome: "reverted", message: "Onarım sorunu gidermedi; önceki duruma dönüldü.", run: (await runDiagnosis(pg, domain, symptom, "repair")).run };
    await note(pg, incident.id, "Onarım sorunu gidermedi.");
    return { outcome: "unchanged", message: "Onarım sorunu gidermedi.", run };
  } finally {
    busy.delete(domain.id);
  }
}
