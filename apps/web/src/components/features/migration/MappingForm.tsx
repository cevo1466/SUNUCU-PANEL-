"use client";

import { useState } from "react";
import type { Customer } from "@/lib/api";
import { formatBytes, formatCount, formatDate } from "@/lib/format";
import { DOMAIN_KIND, migrations, PART_TEXT, type Choices, type Migration, type MigrationPart, type Review, type SourceDomain } from "@/lib/migrations";
import { useAction } from "@/lib/useResource";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const PARTS = Object.keys(PART_TEXT) as MigrationPart[];
/** Yedekte karşılığı olmayan parça sorulmaz. */
const has = (domain: SourceDomain, part: MigrationPart, databases: number): boolean =>
  part === "files" ? domain.files.files > 0 : part === "databases" ? databases > 0 : part === "mail" ? domain.mailboxes.length + domain.mail_aliases.length > 0 : part === "dns" ? domain.has_dns : part === "ssl" ? domain.certificate !== null : part === "ftp" ? domain.ftp.length > 0 : domain.cron.length > 0;
const describe = (domain: SourceDomain): string =>
  [
    DOMAIN_KIND[domain.kind], domain.wordpress ? "WordPress" : domain.runtime === "php" ? `PHP ${domain.php ?? ""}`.trim() : domain.runtime === "static" ? "Statik site" : domain.runtime,
    `${formatCount(domain.files.files)} dosya, ${formatBytes(domain.files.bytes)}`,
    domain.mailboxes.length ? `${domain.mailboxes.length} posta kutusu, ${formatBytes(domain.mailboxes.reduce((sum, box) => sum + box.bytes, 0))}` : null,
    domain.ftp.length ? `${domain.ftp.length} FTP hesabı` : null, domain.cron.length ? `${domain.cron.length} zamanlanmış görev` : null,
    domain.aliases.length ? `${domain.aliases.length} ek ad` : null, domain.certificate?.ends ? `SSL ${formatDate(domain.certificate.ends)} gününe kadar` : null,
  ].filter(Boolean).join(" · ");

/** Kaynaktaki her sitenin burada nereye, hangi hesapla ve hangi parçalarla açılacağı. */
export function MappingForm({ migration, review: first, customers, admin, php, onStarted }: { migration: Migration; review: Review | null; customers: Customer[]; admin: { id: number; username: string }; php: string[]; onStarted: () => Promise<void> }) {
  const plan = migration.plan!;
  const [choices, setChoices] = useState<Choices>(migration.choices!);
  /** Denetlenmiş hâl; formdaki değişiklik denetlenmeden taşıma başlamaz. */
  const [checked, setChecked] = useState(JSON.stringify(migration.choices));
  const [review, setReview] = useState(first);
  const { busy, error, run } = useAction();
  const dirty = JSON.stringify(choices) !== checked, blocks = review?.conflicts.filter((item) => item.level === "block") ?? [];
  const setDomain = (name: string, part: Partial<Choices["domains"][number]>) => setChoices({ ...choices, domains: choices.domains.map((item) => (item.name === name ? { ...item, ...part } : item)) });
  const setDatabase = (key: string, part: Partial<Choices["databases"][number]>) => setChoices({ ...choices, databases: choices.databases.map((item) => (`${item.engine}:${item.name}` === key ? { ...item, ...part } : item)) });
  const owners = [{ id: admin.id, label: `${admin.username} (yönetici)` }, ...customers.map((item) => ({ id: item.id, label: `${item.username} (${item.email})` }))];
  const count = choices.domains.filter((item) => item.take).length;
  const conflictsOf = (name: string) => review?.conflicts.filter((item) => item.domain === name) ?? [];

  async function check() {
    const result = await run(() => migrations.save(migration.id, choices), undefined, "check");
    if (result) { setReview(result); setChecked(JSON.stringify(choices)); }
    return result;
  }
  return (
    <div className="sp-stack">
      <dl className="sp-figures">
            {[["Kaynak", `${plan.kind_label}${plan.version ? ` ${plan.version}` : ""}`], ["Hesap", plan.account || "Belirsiz"], ["Site", formatCount(plan.domains.length)], ["Veritabanı", formatCount(plan.databases.length)], ["Dosya", formatCount(plan.totals.files)], ["Boyut", formatBytes(plan.totals.bytes)]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd translate="no">{value}</dd></div>)}
          </dl>
      {plan.issues.length > 0 && <Issues plan={plan} />}
      <Panel>
        <PanelHead title="Nereye açılacak" note={`${count} / ${choices.domains.length} site seçili`} />
        <PanelBody flush>
          <div style={{ padding: 16 }}>
            <Field label="Sitelerin sahibi" hint="Her site için aşağıda ayrıca değiştirebilirsiniz."><select className="sp-input" value={choices.owner_id} onChange={(event) => setChoices({ ...choices, owner_id: Number(event.target.value) })}>{owners.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
          </div>
          <ul className="sp-rule-list">
            {choices.domains.map((choice) => {
              const source = plan.domains.find((item) => item.name === choice.name);
              if (!source) return null;
              const databases = choices.databases.filter((item) => item.domain === choice.name);
              return (
                <li className="sp-rule" key={choice.name} style={{ alignItems: "stretch" }}>
                  <div className="sp-stack" style={{ flex: 1, minWidth: 0 }}>
                    <label className="sp-check"><input type="checkbox" checked={choice.take} onChange={(event) => setDomain(choice.name, { take: event.target.checked })} /><span style={{ overflowWrap: "anywhere" }}><strong translate="no">{choice.name}</strong><span className="sp-hint" style={{ display: "block" }}>{describe(source)}</span></span></label>
                    {choice.take && (
                      <>
                        <div className="sp-form-grid">
                          <Field label="Burada açılacağı ad"><input className="sp-input" autoCapitalize="none" value={choice.target} onChange={(event) => setDomain(choice.name, { target: event.target.value })} /></Field>
                          <Field label="Hesap"><select className="sp-input" value={choice.owner_id ?? ""} onChange={(event) => setDomain(choice.name, { owner_id: event.target.value ? Number(event.target.value) : null })}><option value="">Yukarıdaki hesap</option>{owners.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
                          {choice.php !== null && <Field label="PHP sürümü" hint={source.php ? `Kaynakta ${source.php}` : undefined}><select className="sp-input" value={choice.php} onChange={(event) => setDomain(choice.name, { php: event.target.value })}>{[...new Set([...php, choice.php])].map((version) => <option key={version} value={version}>{version}</option>)}</select></Field>}
                        </div>
                        <fieldset className="sp-row"><legend className="sp-visually-hidden">{choice.name} için taşınacak parçalar</legend>
                          {PARTS.filter((part) => has(source, part, databases.length)).map((part) => <label className="sp-check" key={part}><input type="checkbox" checked={choice.parts.includes(part)} onChange={() => setDomain(choice.name, { parts: choice.parts.includes(part) ? choice.parts.filter((item) => item !== part) : [...choice.parts, part] })} /><span>{PART_TEXT[part]}</span></label>)}
                        </fieldset>
                        {choice.parts.includes("databases") && databases.map((item) => {
                          const key = `${item.engine}:${item.name}`, dump = plan.databases.find((db) => db.engine === item.engine && db.name === item.name);
                          return (
                            <div className="sp-form-grid" key={key}>
                              <label className="sp-check" style={{ alignSelf: "center" }}><input type="checkbox" checked={item.take} disabled={!dump?.dump} onChange={(event) => setDatabase(key, { take: event.target.checked })} /><span style={{ overflowWrap: "anywhere" }}><span translate="no">{item.name}</span> <span className="sp-hint">{dump?.dump ? formatBytes(dump.bytes) : "Dökümü yedekte yok"}</span></span></label>
                              {item.take && <><Field label="Yeni veritabanı adı"><input className="sp-input sp-mono" value={item.as} onChange={(event) => setDatabase(key, { as: event.target.value })} /></Field><Field label="Yeni kullanıcı adı"><input className="sp-input sp-mono" value={item.user} onChange={(event) => setDatabase(key, { user: event.target.value })} /></Field></>}
                            </div>
                          );
                        })}
                        {!dirty && conflictsOf(choice.name).map((item) => <Note key={item.text} tone={item.level === "block" ? "err" : "warn"}>{item.text}</Note>)}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </PanelBody>
      </Panel>
      {!dirty && conflictsOf("").map((item) => <Note key={item.text} tone={item.level === "block" ? "err" : "warn"}>{item.text}</Note>)}
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      <label className="sp-check"><input type="checkbox" checked={choices.revert_on_error} onChange={(event) => setChoices({ ...choices, revert_on_error: event.target.checked })} /><span>Bir site yarım kalırsa o siteyi kendiliğinden geri al</span></label>
      <div className="sp-row">
        {dirty || !review ? <Button variant="primary" loading={busy === "check"} onClick={() => void check()}>Seçimi denetle</Button> : <Button variant="primary" loading={busy === "start"} disabled={blocks.length > 0 || count === 0 || busy !== null} onClick={() => void run(() => migrations.start(migration.id), "Taşıma başladı", "start").then((done) => done && onStarted())}>{count} siteyi taşı</Button>}
        <span className="sp-hint" role="status">
          {dirty ? "Değişiklik yaptınız; başlamadan önce denetlenir." : blocks.length ? `${blocks.length} engel giderilmeden taşıma başlamaz.` : review ? `Yaklaşık ${formatBytes(review.needed_bytes)} yer gerekiyor. DNS değişmez, eski sunucu yayında kalır.` : ""}
        </span>
      </div>
    </div>
  );
}

const LEVEL = { manual: { label: "Elle yapılacak", tone: "warn" }, changed: { label: "Farklı taşınacak", tone: "info" }, info: { label: "Bilgi", tone: "neutral" } } as const;
export function Issues({ plan }: { plan: NonNullable<Migration["plan"]> }) {
  const manual = plan.issues.filter((item) => item.level === "manual").length;
  return (
    <Panel>
      <PanelHead title="Bilmeniz gerekenler" note={manual ? `${manual} konu elle tamamlanacak` : undefined} />
      <PanelBody flush>
        <ul className="sp-rule-list">
          {[...plan.issues].sort((a, b) => Object.keys(LEVEL).indexOf(a.level) - Object.keys(LEVEL).indexOf(b.level)).map((item, index) => <li className="sp-rule" key={index}><div className="sp-rule-text"><Badge tone={LEVEL[item.level].tone}>{LEVEL[item.level].label}</Badge> {item.domain && <strong translate="no">{item.domain}: </strong>}{item.text}</div></li>)}
        </ul>
      </PanelBody>
    </Panel>
  );
}
