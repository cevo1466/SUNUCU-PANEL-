import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../env.js";
import { assertValidDomainName, domainConfPath, domainRootPath, GENERATED_DIR } from "./domain.js";
import { buildLocationBlock, nodeProxy, type DomainRuntime } from "./runtime.js";
import { coveredNames } from "./served-cert.js";
import { apachePort, phpSocket, siteUid } from "./site-user.js";
import { DEFAULT_WEB } from "./web-settings.js";

const TEMPLATE_PATH = path.join(
  PROJECT_ROOT,
  "ops",
  "nginx",
  "templates",
  "vhost.conf.tmpl",
);

/** Canli nginx yapilandirmasi — proxy-server ile paylasilan bind mount. */
const LIVE_CONF_DIR = "/etc/nginx/conf.d";

const STATIC_RUNTIME: DomainRuntime = { runtime_type: "static", php_version: null, proxy_port: null };

/**
 * HTTPS bloğu, sertifika alınana kadar tamamen "# " ile yorumlu tutulur
 * (bkz. vhost.conf.tmpl üstündeki not) — bu yüzden içine gömülecek
 * location bloğunun HER SATIRI da "# " ile başlamalı. ssl-issue.sh
 * sertifika alındıktan sonra tüm bloktan "# "leri tek seferde kaldırıp
 * aktive eder (bkz. ops/scripts/ssl-issue.sh). Önceden bu placeholder
 * yerine sabit bir örnek + "elle kopyalayın" talimatı vardı; talimat
 * cümlesi de "# " ile başladığından ssl-issue.sh onu da yorumdan çıkarıp
 * geçersiz bir nginx direktifine çeviriyordu (bkz. MEMORY.md 2026-08-28,
 * test.diger.test PHP/proxy vhost'unda `nginx -t` "(PHP/proxy" hatası).
 */
function commentEachLine(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `# ${line}` : "#"))
    .join("\n");
}

/**
 * vhost'un `server_name` listesi: alan adının kendisi + `www.` alternatifi.
 *
 * NEDEN: kullanıcı `www.alanadi.com` yazdığında site açılmıyordu. DNS'te www
 * kaydı panelin kendisi tarafından zaten oluşturuluyor (bkz. dnsProvision.ts
 * buildDefaultDnsRecords), ama nginx o adı tanımadığı için istek catch-all'a
 * düşüyordu — 443'te catch-all `ssl_reject_handshake on` olduğu için tarayıcı
 * doğrudan bağlantı hatası görüyordu.
 *
 * Zaten `www.` ile başlayan bir alan adına ikinci bir `www.` eklenmez.
 */
export function serverNamesFor(domainName: string): string {
  return domainName.startsWith("www.") ? domainName : `${domainName} www.${domainName}`;
}

/**
 * `https://www.<domain>` → `https://<domain>` yönlendiren 443 bloğu.
 *
 * Ayrı bir server bloğu OLMAK ZORUNDA: www'yi içerik bloğunun ikinci adı
 * yapmak daha kısa olurdu ama o zaman www 200 dönerdi, 301 değil. Aynı içerik
 * iki adreste yayınlanır ve kanonik adres diye bir şey kalmazdı.
 *
 * Sertifika apex ile AYNI dosyadır — ssl-issue.sh www'yi SAN'a ekliyor
 * (çözümleniyorsa). Eklenmemişse tarayıcı bu bloğa geldiğinde ad uyuşmazlığı
 * uyarısı verir; bu, yönlendirmenin değil sertifikanın eksiği ve panelde
 * "Sertifikayı yenile" ile kapanır.
 *
 * Alan adı zaten `www.` ile başlıyorsa blok üretilmez.
 */
function buildWwwRedirectBlock(domainName: string): string {
  if (domainName.startsWith("www.")) return "";
  return `server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name www.${domainName};

    ssl_certificate     /etc/letsencrypt/live/${domainName}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${domainName}/privkey.pem;

    # HSTS YONLENDIRMEDE DE GEREKLI. Ziyaretci once www adresine gelirse
    # politikayi burada ogrenmeli; yalnizca apex'e koymak, www uzerinden
    # gelen ilk istegi korumasiz birakirdi. "always" olmadan nginx basligi
    # 3xx yanitlara EKLEMEZ ve bu blok tamamen 301 donduruyor — yani basligi
    # hic gondermezdi.
    add_header Strict-Transport-Security "${HSTS_VALUE}" always;

    return 301 https://${domainName}$request_uri;
}`;
}

/**
 * HSTS (Strict-Transport-Security) değeri.
 *
 * Varsayılan bir yıl. Tarayıcı bu süre boyunca alan adına YALNIZCA HTTPS ile
 * bağlanır; araya girip düz HTTP'ye düşürme saldırısı (SSL stripping) bu
 * pencerede işlemez. Tarama araçları "HSTS yok" derken tam olarak bunun
 * eksikliğini işaret ediyor.
 *
 * `includeSubDomains` ve `preload` varsayılanda YOK — ikisi de geri dönüşü
 * çok pahalı kararlar. Ölçülmüş somut örnek: `webmail.testsite.ornek.test`
 * origin'de geçerli sertifikaya sahip ama Cloudflare'in ücretsiz Universal
 * SSL'i iki seviyeli alt alan adını kapsamadığı için kenar TLS'i düşüyor;
 * includeSubDomains açık olsaydı o adres tarayıcıda bir yıl boyunca tamamen
 * erişilemez hale gelirdi. Aynı şekilde `mail.<domain>` yalnızca SMTP için
 * var, HTTPS vhost'u yok.
 *
 * Bütün alt alan adlarının sertifikası olduğundan eminseniz
 * `STUDIO_PANEL_HSTS` ile güçlendirebilirsiniz, örneğin:
 *   STUDIO_PANEL_HSTS="max-age=31536000; includeSubDomains"
 */
const HSTS_VALUE = process.env.STUDIO_PANEL_HSTS ?? "max-age=31536000";

/** Şablondaki HTTPS bölümünün başladığı işaret satırı. */
const HTTPS_MARKER = "--- HTTPS (443, HTTP/2)";

/**
 * Render edilmiş vhost'un yorumlu HTTPS bölümünü aktif hâle getirir: işaret
 * satırından SONRASINI alır ve her satırın başındaki "# " işaretini kaldırır.
 * Geriye kalan metin HTTPS server bloğu + HTTP→HTTPS yönlendirme bloğudur;
 * yani çıktı, dosyanın TAMAMININ yerini alır (şablonun ilk düz HTTP bloğu
 * yönlendirme bloğuyla değişir).
 *
 * AYNI KURAL ops/scripts/ssl-issue.sh içinde de var (sed ile). İkisi birlikte
 * değişmeli; self-test ikisinin aynı sonucu ürettiğini doğrular.
 */
export function activateHttps(content: string): string | null {
  const index = content.indexOf(HTTPS_MARKER);
  if (index < 0) return null;
  const afterMarkerLine = content.indexOf("\n", index);
  if (afterMarkerLine < 0) return null;
  let alias = false; // ek ad blokları ("# sp-alias:") zaten etkindir, yorumları yorum kalır
  const activated = content
    .slice(afterMarkerLine + 1)
    .split("\n")
    .map((line) => ((alias ||= line.startsWith("# sp-alias:")) ? line : line.replace(/^# ?/, "")))
    .join("\n")
    .replace(/\n+$/, "");
  return activated.length > 0 ? activated + "\n" : null;
}

/**
 * Bu domain ŞU AN gerçekten HTTPS yayınında mı?
 *
 * Panelin `domains.ssl_status` kaydına DEĞİL, nginx'in okuduğu dosyaya bakar —
 * bu projede tekrar eden hata sınıfı tam olarak "kayıt X diyor, gerçek Y"
 * (bkz. port_healthy, ftp-ctl, webmailHasHttps). /etc/nginx/conf.d dünyaya
 * okunabilir, /etc/letsencrypt/live ise 0700 root: ikincisine bakmak izin
 * hatasını "sertifika yok" diye okurdu.
 */
export function httpsIsLive(domainName: string): boolean {
  try {
    const conf = fsSync.readFileSync(path.join(LIVE_CONF_DIR, `${domainName}.conf`), "utf8");
    // YORUMSUZ bir direktif aranir. Şablonun kendi HTTPS bloğu dosyada
    // "#     listen 443 ssl;" olarak duruyor ve üstteki açıklama metninde de
    // aynı ifade geçiyor; düz `includes` sertifikasız her vhost'u "HTTPS"
    // sayardı (aynı hata 2026-09-01'de ssl-issue.sh'ın grep'inde yaşandı ve
    // testsite.ornek.test'da HTTPS'in hiç açılmamasına yol açtı).
    return /^[ \t]*listen[ \t]+443[ \t]+ssl/m.test(conf);
  } catch {
    return false;
  }
}

/** Panelden yüklenen (ücretli CA) sertifikaların dizini — bkz. ops/scripts/ssl-custom.sh. */
export function customCertDir(domainName: string): string {
  return `/etc/letsencrypt/custom/${domainName}`;
}

/**
 * Canlı vhost ŞU AN özel (ücretli CA) sertifikayı mı gösteriyor?
 *
 * Şablon sertifika yolunu her zaman `live/<domain>/` (Let's Encrypt) olarak
 * üretir. Özel sertifikalı bir domainde "Nginx config üret" bunu körlemesine
 * yazsaydı, satın alınmış sertifika sessizce Let's Encrypt yoluna düşerdi —
 * httpsIsLive() ile aynı tuzak sınıfı. Canlı dosyaya bakılır, DB'ye değil.
 */
export function customCertIsLive(domainName: string): boolean {
  try {
    const conf = fsSync.readFileSync(path.join(LIVE_CONF_DIR, `${domainName}.conf`), "utf8");
    return conf.includes(`${customCertDir(domainName)}/`);
  } catch {
    return false;
  }
}

interface RenderOptions {
  forceHttp?: boolean;
  certificate?: "live" | "custom";
}

/** Vhost metnini üretir, hiçbir yere yazmaz. */
export async function buildVhostConfig(
  domainName: string,
  documentRoot: string,
  runtime: DomainRuntime = STATIC_RUNTIME,
  options: RenderOptions = {},
): Promise<{ content: string; https: boolean }> {
  assertValidDomainName(domainName);

  const template = await fs.readFile(TEMPLATE_PATH, "utf8");
  const socket = phpSocket(domainName);
  const web = runtime.web ?? DEFAULT_WEB;
  const aliases = runtime.aliases ?? [];
  const uid = siteUid(domainName);
  const locationBlock = buildLocationBlock(
    runtime,
    socket
      ? { root: domainRootPath(domainName), phpSocket: socket, ...(web.engine === "apache" && uid ? { apachePort: apachePort(uid) } : {}) }
      : null,
    domainName,
  );
  // Uzak sunucu kendi sertifikasını yeniler; DNS buraya bakıyorsa doğrulama isteği de buraya gelir.
  const acmeFallback = runtime.runtime_type === "app" && runtime.node ? nodeProxy(runtime.node).join(" ") : `root ${documentRoot};`;
  const rendered = template
    .replaceAll("{{HSTS_VALUE}}", HSTS_VALUE)
    .replaceAll("{{SERVER_NAMES}}", serverNamesFor(domainName))
    .replaceAll("{{DOMAIN}}", domainName)
    .replaceAll("{{DOCUMENT_ROOT}}", documentRoot)
    .replaceAll("{{ACME_FALLBACK}}", () => acmeFallback)
    .replaceAll("{{LOCATION_BLOCK}}", () => locationBlock)
    .replaceAll("{{LOCATION_BLOCK_HTTPS}}", () => commentEachLine(locationBlock))
    // HTTPS bolumunun tamami yorumlu duruyor; bu blok da oyle uretilmeli,
    // yoksa sertifika alinmadan once `listen 443 ssl` gecerli bir sertifika
    // olmadan devreye girer ve `nginx -t` duser.
    .replaceAll("{{WWW_REDIRECT_HTTPS}}", commentEachLine(buildWwwRedirectBlock(domainName)));

  // SERTİFİKA VARSA HTTPS'İ KORU.
  //
  // Şablon HTTPS bloğunu her zaman yorumlu üretir. Bu, sertifikası olan bir
  // domainde runtime değiştirmenin (ya da "Nginx config üret" demenin) siteyi
  // sessizce düz HTTP'ye düşürmesi demekti: config yeniden üretiliyor,
  // deploy-vhost.sh onu canlıya kopyalıyor ve 443 bloğu kayboluyordu.
  // Sertifika alma tek tıka indiği için bu tuzağa düşmek de kolaylaştı.
  // forceHttp: özel sertifika kaldırılırken geri dönülecek Let's Encrypt
  // sertifikası yoksa vhost bilinçli olarak düz HTTP'ye çevrilir.
  // certificate: yedekten dönen sitede canlı vhost henüz yok, sertifika hazır.
  const https = !options.forceHttp && (options.certificate !== undefined || httpsIsLive(domainName));
  let content = https ? (activateHttps(rendered) ?? rendered) : rendered;
  if (https && (options.certificate ? options.certificate === "custom" : customCertIsLive(domainName))) {
    content = content.replaceAll(
      `/etc/letsencrypt/live/${domainName}/`,
      `${customCertDir(domainName)}/`,
    );
  }
  // Varsayılan ayarda çıktı v2.x ile bayt bayt aynıdır; ekler yalnız istenince girer.
  const covered = https && (aliases.length || web.canonical === "www") ? await coveredNames(domainName) : new Set<string>();
  const names = canonicalNames(domainName, web.canonical, https, covered);
  if (names.changed) content = applyCanonical(content, domainName, names.main, web.canonical, https);
  if (https && !web.https_redirect) content = content.replace(/^( *)if \(\$sp_https_redirect\) \{ return 301 .*$/m, "$1# HTTPS yönlendirmesi kapalı (site ayarı).");
  for (const alias of aliases) {
    content += aliasBlocks({
      domainName,
      alias,
      main: names.main,
      documentRoot,
      locationBlock,
      acmeFallback,
      certificate: https ? /^\s*ssl_certificate\s+(\S+);/m.exec(content)?.[1] : undefined,
      covered,
      httpsRedirect: web.https_redirect,
    });
  }
  return { content, https };
}

/** Sitenin asıl adresi. www, sertifika onu kapsamıyorsa seçilmez: tarayıcı uyarı verirdi. */
function canonicalNames(domainName: string, choice: string, https: boolean, covered: Set<string>): { main: string; changed: boolean } {
  if (domainName.startsWith("www.") || choice === "auto") return { main: domainName, changed: false };
  if (choice === "www" && (!https || covered.has(`www.${domainName}`))) return { main: `www.${domainName}`, changed: true };
  return { main: domainName, changed: choice === "both" || (choice === "apex" && !https) };
}

function applyCanonical(content: string, domain: string, main: string, choice: string, https: boolean): string {
  const www = `www.${domain}`;
  if (!https) {
    if (choice === "both") return content;
    const other = main === www ? domain : www;
    // Sertifika doğrulaması yönlendirilmez; şema vekilin bildirdiğidir.
    const lines = [
      `    set $sp_main "";`,
      `    if ($host = "${other}") { set $sp_main "\${sp_proto}://${main}"; }`,
      `    if ($request_uri ~ "^/\\.well-known/acme-challenge/") { set $sp_main ""; }`,
      `    if ($sp_main) { return 301 $sp_main$request_uri; }`,
    ];
    return content.replace(/^( *)server_name [^\n]*\n/m, (line) => `${line}\n    set $sp_proto $scheme;\n    if ($http_x_forwarded_proto = "https") { set $sp_proto https; }\n${lines.join("\n")}\n`);
  }
  if (choice === "both") {
    // İçerik bloğu iki adı da açar; www yönlendirme bloğu kalkar, düz HTTP geldiği ada yönlenir.
    return content
      .replace(`    server_name ${domain};\n`, `    server_name ${domain} ${www};\n`)
      .replace(new RegExp(`\\nserver \\{\\n    listen 443 ssl;\\n    listen \\[::\\]:443 ssl;\\n    http2 on;\\n    server_name ${www.replaceAll(".", "\\.")};[\\s\\S]*?\\n\\}\\n`), "\n")
      .replace(`return 301 https://${domain}$request_uri; }`, "return 301 https://$host$request_uri; }");
  }
  return content
    .replace(`    server_name ${domain};\n`, `    server_name ${www};\n`)
    .replace(`    server_name ${www};\n\n    ssl_certificate `, `    server_name ${domain};\n\n    ssl_certificate `)
    .replaceAll(`return 301 https://${domain}$request_uri;`, `return 301 https://${www}$request_uri;`);
}

interface AliasBlock {
  domainName: string;
  alias: { name: string; kind: "alias" | "redirect" };
  main: string;
  documentRoot: string;
  locationBlock: string;
  acmeFallback: string;
  certificate?: string;
  covered: Set<string>;
  httpsRedirect: boolean;
}
/** Ek adın kendi server blokları. HTTPS yalnız yayındaki sertifika bu adı kapsıyorsa açılır. */
function aliasBlocks({ domainName, alias, main, documentRoot, locationBlock, acmeFallback, certificate, covered, httpsRedirect }: AliasBlock): string {
  const names = serverNamesFor(alias.name).split(" ");
  const secure = certificate ? names.filter((name) => covered.has(name)) : [];
  const plain = names.filter((name) => !secure.includes(name));
  const acme = `    location ^~ /.well-known/acme-challenge/ {
        root /var/www/vhosts/_acme;
        try_files $uri @acme-eski-konum;
    }
    location @acme-eski-konum {
        ${acmeFallback}
    }`;
  const tail = `    include /etc/nginx/waf/sites/${domainName}.conf*;
    include /etc/nginx/conf.d/access/${domainName}.conf*;
    access_log /var/log/nginx/${domainName}.access.log;
    error_log  /var/log/nginx/${domainName}.error.log;`;
  const content = `    root ${documentRoot};
    index index.html index.htm;

${acme}

${locationBlock}

${tail}`;
  const target = `${certificate ? "https" : "$scheme"}://${main}$request_uri`;
  const redirect = `${acme}
    location / { return 301 ${target}; }

${tail}`;
  const listen = "    listen 80;\n    listen [::]:80;\n    http2 on;";
  const listenTls = `    listen 443 ssl;\n    listen [::]:443 ssl;\n    http2 on;`;
  const tls = `    ssl_certificate     ${certificate};
    ssl_certificate_key ${certificate?.replace(/fullchain\.pem$/, "privkey.pem")};

    add_header Strict-Transport-Security "${HSTS_VALUE}" always;
    add_header X-Content-Type-Options    "nosniff" always;`;
  const block = (listenOn: string, serverNames: string[], body: string) => `
# sp-alias: ${names.join(" ")}
server {
${listenOn}
    server_name ${serverNames.join(" ")};

${body}
}
`;
  let out = "";
  if (plain.length) out += block(listen, plain, alias.kind === "redirect" ? redirect : content);
  if (secure.length) {
    const upgrade = `    set $sp_https_redirect ${httpsRedirect ? 1 : 0};
    if ($http_x_forwarded_proto = "https") { set $sp_https_redirect 0; }
    if ($request_uri ~ "^/\\.well-known/acme-challenge/") { set $sp_https_redirect 0; }
    if ($sp_https_redirect) { return 301 https://$host$request_uri; }

${content}`;
    out += block(listen, secure, alias.kind === "redirect" ? redirect : upgrade);
    out += block(listenTls, secure, `${tls}\n\n${alias.kind === "redirect" ? redirect : content}`);
  }
  return out;
}

export async function renderVhostConfig(
  domainName: string,
  documentRoot: string,
  runtime: DomainRuntime = STATIC_RUNTIME,
  options: RenderOptions = {},
): Promise<{ path: string; content: string; https: boolean }> {
  const { content, https } = await buildVhostConfig(domainName, documentRoot, runtime, options);
  const outPath = domainConfPath(domainName);
  await fs.mkdir(GENERATED_DIR, { recursive: true });
  await fs.writeFile(outPath, content, "utf8");

  const htpasswdPath = path.join(GENERATED_DIR, `${domainName}.htpasswd`);
  if (runtime.runtime_type === "app" && runtime.basic_auth_line && !runtime.node) {
    await fs.writeFile(htpasswdPath, `${runtime.basic_auth_line}\n`, { mode: 0o600 });
    await fs.chmod(htpasswdPath, 0o600);
  } else {
    await fs.rm(htpasswdPath, { force: true });
  }

  return { path: outPath, content, https };
}
