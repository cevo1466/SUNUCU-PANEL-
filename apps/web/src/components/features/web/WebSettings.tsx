"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowUturnRightIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { useAction, useResource } from "@/lib/useResource";
import { addAlias, changeText, readWeb, removeAlias, saveWeb, type Redirect, type SiteAlias, type WebChange, type WebConfig, type WebState } from "@/lib/web";
import { AddSubdomainDialog } from "@/components/domain/DomainDialogs";
import { useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { useToast } from "@/components/ui/Toast";

/** Adres, yönlendirme, ek ad ve hata sayfaları. Kayıt hemen yayına alınır; site bozulursa eski ayara dönülür. */
export function WebSettings({ domain }: { domain: Domain }) {
  const data = useResource(useCallback(() => readWeb(domain.id), [domain.id]));
  const toast = useToast();
  const saved = (result: Awaited<ReturnType<typeof saveWeb>>) => {
    toast.ok("Barındırma ayarları kaydedildi", changeText(result));
    return data.reload();
  };
  return (
    <Loaded resource={data} rows={8}>
      {(web) => (
        <div className="sp-stack">
          <GeneralForm key={JSON.stringify([web.settings.engine, web.settings.canonical, web.settings.https_redirect, web.settings.noindex, web.document_root])} domain={domain} web={web} onSaved={saved} />
          <Aliases domain={domain} web={web} onChange={data.reload} />
          <Redirects domain={domain} web={web} onSaved={saved} />
          <ErrorPages key={JSON.stringify(web.settings.error_pages)} domain={domain} web={web} onSaved={saved} />
        </div>
      )}
    </Loaded>
  );
}
type Saved = (result: Awaited<ReturnType<typeof saveWeb>>) => Promise<void>;

function GeneralForm({ domain, web, onSaved }: { domain: Domain; web: WebState; onSaved: Saved }) {
  const { busy, error, run } = useAction();
  const { settings } = web;
  const [form, setForm] = useState({ engine: settings.engine, canonical: settings.canonical, https_redirect: settings.https_redirect, noindex: settings.noindex, document_root: web.document_root });
  const change = Object.fromEntries(Object.entries(form).filter(([key, value]) => value !== (key === "document_root" ? web.document_root : settings[key as "engine"]))) as WebChange;
  const php = web.runtime_type === "php";
  return (
    <Panel>
      <PanelHead title="Genel" />
      <PanelBody>
        <div className="sp-stack">
          <div className="sp-form-grid">
            {web.runtime_type !== "app" && web.runtime_type !== "proxy" && (
              <Field label="Site klasörü" hint="Alan adının klasörüne göre yol. Laravel için public_html/public gibi.">
                <input className="sp-input sp-mono" value={form.document_root} onChange={(event) => setForm({ ...form, document_root: event.target.value })} autoComplete="off" spellCheck={false} />
              </Field>
            )}
            <Field label="Tercih edilen adres" hint={!web.www_covered && web.https ? `Sertifika www.${domain.domain_name} adını kapsamıyor; www seçmek için önce sertifikayı yenileyin.` : "Ziyaretçi öteki adresten bu adrese yönlenir."}>
              <select className="sp-select" value={form.canonical} onChange={(event) => setForm({ ...form, canonical: event.target.value as WebConfig["canonical"] })}>
                <option value="auto">Otomatik (HTTPS&apos;te www&apos;siz)</option>
                <option value="apex">Hep www&apos;siz</option>
                <option value="www" disabled={web.https && !web.www_covered}>Hep www ile</option>
                <option value="both">İkisi de açık kalsın</option>
              </select>
            </Field>
            {php && (
              <Field label="Web sunucusu" hint={form.engine === "apache" ? ".htaccess kuralları çalışır; biraz daha fazla bellek kullanır." : ".htaccess dosyaları okunmaz. WordPress kalıcı bağlantıları için ek ayar gerekmez."}>
                <select className="sp-select" value={form.engine} onChange={(event) => setForm({ ...form, engine: event.target.value as WebConfig["engine"] })}>
                  <option value="nginx">Nginx (önerilen)</option>
                  <option value="apache">Nginx arkasında Apache (.htaccess)</option>
                </select>
              </Field>
            )}
          </div>
          <label className="sp-check">
            <input type="checkbox" checked={form.https_redirect} onChange={(event) => setForm({ ...form, https_redirect: event.target.checked })} />
            <span>HTTP adresini HTTPS&apos;e yönlendir{!web.https && " (sertifika alınınca devreye girer)"}</span>
          </label>
          <label className="sp-check">
            <input type="checkbox" checked={form.noindex} onChange={(event) => setForm({ ...form, noindex: event.target.checked })} />
            <span>Arama motorlarına kapat. Yayına hazır olmayan siteler için.</span>
          </label>
          <SaveBar dirty={Object.keys(change).length > 0} busy={busy !== null} error={error} onSave={async () => { const result = await run(() => saveWeb(domain.id, change)); if (result) await onSaved(result); }} onReset={() => setForm({ engine: settings.engine, canonical: settings.canonical, https_redirect: settings.https_redirect, noindex: settings.noindex, document_root: web.document_root })} />
        </div>
      </PanelBody>
    </Panel>
  );
}

function Aliases({ domain, web, onChange }: { domain: Domain; web: WebState; onChange: () => Promise<void> }) {
  const { reloadDomains, serverIp, user } = useShell();
  const isAdmin = user?.role === "admin";
  const canSubdomains = isAdmin || (!user?.member && user?.rights?.subdomains !== false);
  const canAliases = isAdmin || user?.rights?.aliases !== false;
  const { busy, error, run } = useAction();
  const toast = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<SiteAlias["kind"]>("alias");
  const [removing, setRemoving] = useState<SiteAlias | null>(null);
  const [subdomain, setSubdomain] = useState(false);
  async function add() {
    const result = await run(() => addAlias(domain.id, name.trim().toLowerCase(), kind), undefined, "add");
    if (!result) return;
    toast.ok(`${result.alias.name} eklendi`, result.dns_hint);
    setName("");
    await onChange();
  }
  if (!canSubdomains && !canAliases && web.aliases.length === 0 && web.subdomains.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="Ek adlar ve alt alan adları" actions={canSubdomains && !domain.parent_id && <Button size="sm" onClick={() => setSubdomain(true)}><PlusIcon aria-hidden="true" />Alt alan adı ekle</Button>} />
      <PanelBody>
        <div className="sp-stack">
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          {canAliases && (
            <form className="sp-form-grid" style={{ alignItems: "end" }} onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <Field label="Ek alan adı" hint={serverIp ? `A kaydını ${serverIp} adresine yönlendirin.` : undefined}>
              <input className="sp-input" placeholder="ornek.net" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} />
            </Field>
            <Field label="Davranış" hint={kind === "alias" ? "Aynı siteyi bu adla da açar." : `Ziyaretçiyi ${domain.domain_name} adresine gönderir.`}>
              <select className="sp-select" value={kind} onChange={(event) => setKind(event.target.value as SiteAlias["kind"])}>
                <option value="alias">Aynı siteyi göster</option>
                <option value="redirect">Bu siteye yönlendir</option>
              </select>
            </Field>
            <div style={{ alignSelf: "start", paddingTop: 22 }}><Button type="submit" loading={busy === "add"} disabled={!name.trim()}>Ek adı kaydet</Button></div>
            </form>
          )}
        </div>
      </PanelBody>
      {(web.aliases.length > 0 || web.subdomains.length > 0) && (
        <PanelBody flush>
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Ad</th><th>Tür</th><th>HTTPS</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {web.aliases.map((alias) => (
                  <tr key={`a${alias.id}`}>
                    <td data-label="Ad" translate="no">{alias.name}</td>
                    <td data-label="Tür">{alias.kind === "alias" ? "Aynı site" : "Yönlendirme"}</td>
                    <td data-label="HTTPS">{alias.https ? <Badge tone="ok">Sertifikada</Badge> : <Badge tone="warn">Sertifikada yok</Badge>}</td>
                    <td className="sp-cell-actions">{canAliases && <Button size="sm" variant="ghost" aria-label={`${alias.name} ek adını kaldır`} onClick={() => setRemoving(alias)}><TrashIcon aria-hidden="true" />Kaldır</Button>}</td>
                  </tr>
                ))}
                {web.subdomains.map((item) => (
                  <tr key={`s${item.id}`}>
                    <td data-label="Ad"><Link className="sp-link" href={`/domains/${item.id}`} translate="no">{item.domain_name}</Link></td>
                    <td data-label="Tür">Alt alan adı</td>
                    <td data-label="HTTPS"><Badge>Kendi sertifikası</Badge></td>
                    <td className="sp-cell-actions"><Link className="sp-btn sp-btn--ghost sp-btn--sm" href={`/domains/${item.id}`}>Yönet</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {web.https && web.aliases.some((alias) => !alias.https) && (
            <div style={{ padding: 16 }}>
              <Note>DNS kaydı yönlendikten sonra <Link className="sp-link" href={`/domains/${domain.id}?tab=ssl`}>sertifikayı yenileyin</Link>; ek adlar sertifikaya eklenir.</Note>
            </div>
          )}
        </PanelBody>
      )}
      <AddSubdomainDialog parent={subdomain ? domain : null} onClose={() => setSubdomain(false)} onAdded={() => void onChange()} />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`${removing?.name} kaldırılsın mı?`}
        confirmLabel="Ek adı kaldır"
        description="Bu adla gelen ziyaretçiler siteyi artık göremez. Site dosyaları ve DNS kaydı değişmez."
        onConfirm={async () => {
          await run(() => removeAlias(domain.id, removing!.id), `${removing!.name} kaldırıldı`, "remove");
          await Promise.all([onChange(), reloadDomains()]);
        }}
      />
    </Panel>
  );
}

const EMPTY: Redirect = { from: "", to: "", code: 301, match: "exact", keep_query: true };
/** Toplu yapıştırma: her satırda "eski yeni" veya "eski,yeni", isteğe bağlı 302. */
export function parseRedirects(text: string): { rows: Redirect[]; bad: number[] } {
  const rows: Redirect[] = [], bad: number[] = [];
  text.split("\n").forEach((line, index) => {
    const parts = line.trim().split(/[\s,;]+/).filter(Boolean);
    if (!parts.length) return;
    const [from, to, code] = parts;
    if (!from.startsWith("/") || !to || !/^(\/|https?:\/\/)/.test(to)) bad.push(index + 1);
    else rows.push({ ...EMPTY, from, to, code: code === "302" ? 302 : 301 });
  });
  return { rows, bad };
}

function Redirects({ domain, web, onSaved }: { domain: Domain; web: WebState; onSaved: Saved }) {
  const { busy, error, run, clear } = useAction();
  const list = web.settings.redirects;
  const [edit, setEdit] = useState<{ index: number | null; rule: Redirect } | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const save = async (redirects: Redirect[]) => {
    const result = await run(() => saveWeb(domain.id, { redirects }));
    if (!result) return false;
    await onSaved(result);
    return true;
  };
  const parsed = bulk === null ? null : parseRedirects(bulk);
  return (
    <Panel>
      <PanelHead
        title="Yönlendirmeler"
        note={list.length ? `${list.length} kural, yukarıdan aşağıya uygulanır` : undefined}
        actions={
          <>
            <Button size="sm" onClick={() => { clear(); setBulk(""); }}>Toplu ekle</Button>
            <Button size="sm" onClick={() => { clear(); setEdit({ index: null, rule: EMPTY }); }}><PlusIcon aria-hidden="true" />Yönlendirme ekle</Button>
          </>
        }
      />
      <PanelBody flush>
        {list.length === 0 ? (
          <EmptyState icon={ArrowUturnRightIcon} title="Yönlendirme yok" text="Taşınan veya adı değişen sayfaları yeni adresine gönderin." />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Eski adres</th><th>Yeni adres</th><th>Tür</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {list.map((rule, index) => (
                  <tr key={`${rule.from}-${index}`}>
                    <td data-label="Eski adres" className="sp-mono" translate="no">{rule.from}{rule.match === "prefix" && "…"}</td>
                    <td data-label="Yeni adres" className="sp-mono" translate="no">{rule.to}</td>
                    <td data-label="Tür">{rule.code === 301 ? "Kalıcı (301)" : "Geçici (302)"}</td>
                    <td className="sp-cell-actions">
                      <div className="sp-row-actions">
                        <Button size="sm" variant="ghost" onClick={() => { clear(); setEdit({ index, rule }); }}>Düzenle</Button>
                        <Button size="icon" variant="ghost" aria-label={`${rule.from} yönlendirmesini sil`} title="Sil" onClick={() => setRemoving(index)}><TrashIcon aria-hidden="true" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      <Modal
        open={edit !== null}
        onClose={() => setEdit(null)}
        locked={busy !== null}
        title={edit?.index === null ? "Yönlendirme ekle" : "Yönlendirmeyi düzenle"}
        footer={
          <>
            <Button disabled={busy !== null} onClick={() => setEdit(null)}>Vazgeç</Button>
            <Button variant="primary" loading={busy !== null} disabled={!edit?.rule.from.trim() || !edit.rule.to.trim()} onClick={async () => { const rule = { ...edit!.rule, from: edit!.rule.from.trim(), to: edit!.rule.to.trim() }; if (await save(edit!.index === null ? [...list, rule] : list.map((item, index) => (index === edit!.index ? rule : item)))) setEdit(null); }}>Kaydet</Button>
          </>
        }
      >
        {edit && (
          <div className="sp-stack">
            {error && <div role="alert"><Note tone="err">{error}</Note></div>}
            <Field label="Eski adres" hint="/ ile başlayan yol"><input className="sp-input sp-mono" placeholder="/eski-sayfa" value={edit.rule.from} onChange={(event) => setEdit({ ...edit, rule: { ...edit.rule, from: event.target.value } })} spellCheck={false} /></Field>
            <Field label="Yeni adres" hint="Bu sitede bir yol ya da başka bir sitenin tam adresi"><input className="sp-input sp-mono" placeholder="/yeni-sayfa" value={edit.rule.to} onChange={(event) => setEdit({ ...edit, rule: { ...edit.rule, to: event.target.value } })} spellCheck={false} /></Field>
            <Field label="Tür" hint={edit.rule.code === 301 ? "Tarayıcılar ve arama motorları yeni adresi hatırlar." : "Eski adres ileride yeniden kullanılacaksa seçin."}>
              <select className="sp-select" value={edit.rule.code} onChange={(event) => setEdit({ ...edit, rule: { ...edit.rule, code: Number(event.target.value) as 301 | 302 } })}><option value={301}>Kalıcı (301)</option><option value={302}>Geçici (302)</option></select>
            </Field>
            <label className="sp-check"><input type="checkbox" checked={edit.rule.match === "prefix"} onChange={(event) => setEdit({ ...edit, rule: { ...edit.rule, match: event.target.checked ? "prefix" : "exact" } })} /><span>Altındaki bütün adresleri de yönlendir. Kalan yol yeni adrese eklenir.</span></label>
            <label className="sp-check"><input type="checkbox" checked={edit.rule.keep_query} onChange={(event) => setEdit({ ...edit, rule: { ...edit.rule, keep_query: event.target.checked } })} /><span>Adresteki ? sonrası bilgileri koru</span></label>
          </div>
        )}
      </Modal>
      <Modal
        open={bulk !== null}
        onClose={() => setBulk(null)}
        locked={busy !== null}
        wide
        title="Toplu yönlendirme ekle"
        footer={
          <>
            <Button disabled={busy !== null} onClick={() => setBulk(null)}>Vazgeç</Button>
            <Button variant="primary" loading={busy !== null} disabled={!parsed?.rows.length || parsed.bad.length > 0} onClick={async () => { if (await save([...list, ...parsed!.rows])) setBulk(null); }}>{parsed?.rows.length ? `${parsed.rows.length} kuralı ekle` : "Ekle"}</Button>
          </>
        }
      >
        <div className="sp-stack">
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          <Field label="Her satıra bir kural" hint="Eski adres, boşluk veya virgül, yeni adres. Geçici olması için sonuna 302 yazın." error={parsed?.bad.length ? `Okunamayan satırlar: ${parsed.bad.slice(0, 10).join(", ")}` : undefined}>
            <textarea className="sp-textarea sp-mono" rows={10} placeholder={"/eski /yeni\n/kampanya https://ornek.com/ 302"} value={bulk ?? ""} onChange={(event) => setBulk(event.target.value)} spellCheck={false} />
          </Field>
        </div>
      </Modal>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Yönlendirme silinsin mi?"
        confirmLabel="Yönlendirmeyi sil"
        description={<><span className="sp-mono">{removing === null ? "" : list[removing]?.from}</span> adresi artık yönlenmez; sayfa yoksa ziyaretçi 404 görür.</>}
        onConfirm={async () => { await save(list.filter((_, index) => index !== removing)); }}
      />
    </Panel>
  );
}

const ERROR_LABEL: Record<string, string> = { 403: "Erişim engellendi", 404: "Sayfa bulunamadı", 500: "Sunucu hatası", 502: "Uygulama yanıt vermedi", 503: "Hizmet geçici olarak kapalı", 504: "Yanıt süresi doldu" };
function ErrorPages({ domain, web, onSaved }: { domain: Domain; web: WebState; onSaved: Saved }) {
  const { busy, error, run } = useAction();
  const [pages, setPages] = useState<Record<string, string>>(web.settings.error_pages as Record<string, string>);
  const wanted = Object.fromEntries(Object.entries(pages).filter(([, value]) => value?.trim()).map(([code, value]) => [code, value.trim()]));
  return (
    <Panel>
      <PanelHead title="Hata sayfaları" note="Boş alanda sunucunun sayfası görünür" />
      <PanelBody>
        <div className="sp-stack">
          <div className="sp-form-grid">
            {Object.entries(ERROR_LABEL).map(([code, label]) => (
              <Field key={code} label={`${code}: ${label}`}>
                <input className="sp-input sp-mono" placeholder={`/${code}.html`} value={pages[code] ?? ""} onChange={(event) => setPages({ ...pages, [code]: event.target.value })} spellCheck={false} autoComplete="off" />
              </Field>
            ))}
          </div>
          <SaveBar dirty={JSON.stringify(wanted) !== JSON.stringify(web.settings.error_pages)} busy={busy !== null} error={error} onReset={() => setPages(web.settings.error_pages as Record<string, string>)} onSave={async () => { const result = await run(() => saveWeb(domain.id, { error_pages: wanted })); if (result) await onSaved(result); }} />
        </div>
      </PanelBody>
    </Panel>
  );
}
