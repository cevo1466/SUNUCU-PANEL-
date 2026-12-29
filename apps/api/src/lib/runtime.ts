import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import { promisify } from "node:util";
import type { Pool, PoolClient } from "pg";
import { secretBox } from "./secret-box.js";
import { bodyLimitMb, parseWebSettings, redirectLines, type AliasRow, type WebSettings } from "./web-settings.js";

const execFileAsync = promisify(execFile);
const appBox = secretBox("panel-secret.key");

export type RuntimeType = "static" | "php" | "proxy" | "app";

export interface DomainRuntime {
  runtime_type: RuntimeType;
  php_version: string | null;
  proxy_port: number | null;
  /** runtime_type "app": siteyi sunan uygulamanın adı. */
  app_name?: string | null;
  /** runtime_type "app": uygulama hesabın kendi ortamındaysa hesap numarası. */
  app_account?: number | null;
  /** runtime_type "app": Nginx auth_basic_user_file satırı (kullanıcı:$6$...). */
  basic_auth_line?: string | null;
  /** Uygulama uzak sunucudaysa Nginx'in karşılıklı TLS ile bağlandığı yer. */
  node?: { id: number; host: string; port: number } | null;
  /** Site başına web ayarları; yoksa varsayılan (v2) davranış. */
  web?: WebSettings;
  aliases?: AliasRow[];
}

/** Domainin kayıtlı çalışma tipi. Uygulaması silinmiş domain önceki ayarına, o da bilinmiyorsa statik siteye döner. */
export async function readRuntime(pg: Pick<Pool | PoolClient, "query">, domainId: number): Promise<DomainRuntime> {
  const { rows } = await pg.query<
    DomainRuntime & { app_env_encrypted?: string | null; previous_runtime?: DomainRuntime | null; web_settings?: unknown; aliases?: AliasRow[] }
  >(
    `SELECT d.web_settings, (SELECT COALESCE(json_agg(json_build_object('name', x.name, 'kind', x.kind) ORDER BY x.name), '[]') FROM domain_aliases x WHERE x.domain_id = d.id) AS aliases,
            d.runtime_type, d.php_version, d.proxy_port, d.previous_runtime, a.name AS app_name, a.env_encrypted AS app_env_encrypted,
            CASE WHEN a.move_pending THEN NULLIF(-a.moved_from, 0) ELSE a.runtime END AS app_account,
            CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'host', s.host, 'port', s.port) END AS node
       FROM domains d LEFT JOIN apps a ON a.domain_id = d.id LEFT JOIN managed_servers s ON s.id = a.server_id WHERE d.id = $1`,
    [domainId],
  );
  const runtime = rows[0];
  const site = { web: parseWebSettings(runtime?.web_settings), aliases: runtime?.aliases ?? [] };
  if (!runtime || (runtime.runtime_type === "app" && !runtime.app_name)) {
    const previous = runtime?.previous_runtime;
    if (previous) return { runtime_type: previous.runtime_type, php_version: previous.php_version, proxy_port: previous.proxy_port, ...site };
    return { runtime_type: "static", php_version: null, proxy_port: null, ...site };
  }
  let basicAuthLine: string | null = null;
  if (runtime.runtime_type === "app" && runtime.app_env_encrypted) {
    try {
      const env = JSON.parse(appBox.decrypt(runtime.app_env_encrypted)) as Record<string, unknown>;
      if (typeof env._SP_BASIC_AUTH === "string" && /^[a-zA-Z0-9._-]+:\$6\$[^\r\n]+$/.test(env._SP_BASIC_AUTH)) {
        basicAuthLine = env._SP_BASIC_AUTH;
      }
    } catch {
      /* şifre çözülemezse auth_basic üretilmez */
    }
  }
  return {
    runtime_type: runtime.runtime_type,
    php_version: runtime.php_version,
    proxy_port: runtime.proxy_port,
    ...(runtime.app_name !== undefined && { app_name: runtime.app_name }),
    ...(runtime.app_account && { app_account: runtime.app_account }),
    ...(basicAuthLine && { basic_auth_line: basicAuthLine }),
    ...(runtime.node && { node: runtime.node }),
    ...site,
  };
}

/**
 * Sunucuda kurulu PHP-FPM sürümlerini keşfeder. Alpine (`/etc/phpN.M` veya
 * `/etc/php/N.M`) ve Debian/Ubuntu (`/etc/php/N.M`) düzenlerinin ikisini de
 * dener. Hiçbiri yoksa BOŞ liste döner — "kurulu gibi davranmaz" (bkz.
 * databases.ts'teki dürüstlük kuralı). Kullanıcı yine de elle bir sürüm
 * numarası girip kaydedebilir; nginx config üretimi bunu doğrulamaz, PHP-FPM
 * soketi gerçekten yoksa 502 alır — bu, panelin sahte bir "kurulu" izlenimi
 * vermesinden daha dürüst bir başarısızlık modudur.
 */
export async function discoverPhpVersions(): Promise<string[]> {
  const found = new Set<string>();
  try {
    const { stdout } = await execFileAsync("sh", [
      "-c",
      "ls -d /etc/php/[0-9].[0-9] /etc/php[0-9].[0-9] /etc/php[0-9][0-9] 2>/dev/null || true",
    ]);
    for (const line of stdout.split("\n")) {
      // Alpine paketi noktasız adlandırır: /etc/php84.
      const match = line.trim().match(/(\d)\.?(\d)$/);
      if (match) found.add(`${match[1]}.${match[2]}`);
    }
  } catch {
    // execFile'ın kendisi başarısız olursa (sh yoksa) sessizce boş liste döner.
  }
  // Yöneticinin yeni seçime kapattığı sürüm listelenmez (ops/scripts/php-ctl.py).
  const off = await fs.readFile("/var/lib/panel-state/php/php.json", "utf8").then(
    (text) => (JSON.parse(text) as { off_versions?: string[] }).off_versions ?? [],
    () => [] as string[],
  );
  return Array.from(found).filter((version) => !off.includes(version.replace(".", ""))).sort();
}

const PHP_VERSION_PATTERN = /^\d\.\d$/;

export class RuntimeError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function validateRuntimeInput(input: {
  runtime_type: string;
  php_version?: string | null;
  proxy_port?: number | null;
}): DomainRuntime {
  if (input.runtime_type === "php") {
    if (!input.php_version || !PHP_VERSION_PATTERN.test(input.php_version)) {
      throw new RuntimeError('PHP seçildiğinde "8.2" biçiminde bir sürüm gerekli.', 400);
    }
    return { runtime_type: "php", php_version: input.php_version, proxy_port: null };
  }
  if (input.runtime_type === "proxy") {
    const port = input.proxy_port;
    if (!port || !Number.isInteger(port) || port <= 0 || port >= 65536) {
      throw new RuntimeError("Proxy seçildiğinde 1-65535 arası bir port gerekli.", 400);
    }
    return { runtime_type: "proxy", php_version: null, proxy_port: port };
  }
  if (input.runtime_type === "static") {
    return { runtime_type: "static", php_version: null, proxy_port: null };
  }
  throw new RuntimeError('runtime_type "static", "php" veya "proxy" olmalı.', 400);
}

/** Panelin kendi servislerinin kapıları: müşteri bunlara vekil siteler kuramaz. */
export function isReservedPort(port: number | null | undefined): boolean {
  return typeof port === "number" && (port < 1024 || [3000, 3001, 3306, 5432, 5433, 6379, 8098, 9000].includes(port));
}

/** ops/nginx/templates/vhost.conf.tmpl içindeki {{LOCATION_BLOCK}} yer
 * tutucusunu doldurur. Girinti şablonla hizalı (8 boşluk). */
/**
 * Nginx'in bu konteynere ulaştığı adres.
 *
 * GERÇEK NGINX BU KONTEYNERDE DEĞİL: ayrı bir Docker konteynerinde
 * (`proxy-server`) çalışıyor ve yalnızca /var/www/vhosts ile /etc/nginx/conf.d
 * bind-mount edilmiş. Bunun iki sonucu var ve ikisi de 2026-09-01'e kadar
 * gözden kaçmıştı:
 *
 *   1. `unix:/run/php/...` — /run PAYLAŞILMIYOR, nginx o soketi hiçbir zaman
 *      açamaz. PHP runtime'ı her istekte 502 veriyordu.
 *   2. `http://127.0.0.1:<port>` — nginx için 127.0.0.1 KENDİ konteyneri.
 *      Proxy runtime'ı da aynı şekilde 502 veriyordu.
 *
 * Doğru adres Docker köprüsünün bu taraftaki ucu. Panelin kendi vhost'u
 * (/etc/nginx/conf.d/studio-panel.conf) ve webmail bloğu zaten bunu
 * kullanıyordu; runtime bloğu geride kalmıştı.
 */
const NGINX_UPSTREAM_HOST = process.env.NGINX_UPSTREAM_HOST ?? "172.19.0.1";
/** php-fpm havuzunun dinlediği port — /etc/php84/php-fpm.d/studio-panel.conf. */
const PHP_FPM_PORT = Number(process.env.PHP_FPM_PORT ?? 9000);

/**
 * Hijyen kuralı (2026-09-27, kullanıcı onayı): yedek, geçici editör, log ve
 * kilit dosyaları web kökünde unutulsa bile asla sunulmaz. `.md` BİLEREK
 * YOK — bazı siteler Markdown dosyasını içerik olarak sunabilir. Regex
 * location'ı `location /` önekinden önce eşleşir, proxy ve PHP sitelerinde de
 * geçerlidir. Regex tırnaklı: tırnaksız `{`/`}` nginx'te blok sınırı sayılır.
 */
export const HYGIENE_DENY_BLOCK = [
  "    # Yedek, gecici, log ve kilit dosyalari asla sunulmaz (hijyen kurali).",
  '    location ~* "(\\.(bak|orig|swp|log)|-lock\\.json|\\.bak-[a-z0-9]+)$" { deny all; }',
  "",
].join("\n");

/** Kendi kullanıcısıyla çalışan site — bkz. lib/site-user.ts. */
export interface IsolatedSite {
  root: string;
  phpSocket: string;
  /** Siteye özel Apache'nin portu (web ayarı "apache" iken). */
  apachePort?: number | null;
}

export function buildLocationBlock(
  runtime: DomainRuntime,
  site: IsolatedSite | null = null,
  domainName?: string,
): string {
  // Nginx bütün siteleri okuyabilir. İzole site kendi klasörüne başka bir
  // sitenin dosyasını gösteren bir bağ koyup onu Nginx'e okutamasın. Denetim
  // domain kökünden başlar: `public` klasörünün kendisi de bağ yapılabilir.
  const links = site ? `    disable_symlinks if_not_owner from=${site.root};\n\n` : "";
  return links + siteLines(runtime) + HYGIENE_DENY_BLOCK + buildRuntimeLocationBlock(runtime, site, domainName);
}

/** Web ayarlarının server düzeyindeki satırları; varsayılan ayarda boştur. */
function siteLines(runtime: DomainRuntime): string {
  const { web } = runtime;
  if (!web) return "";
  const lines: string[] = [];
  const body = runtime.runtime_type === "php" ? bodyLimitMb(web.php) : null;
  if (body) lines.push(`    client_max_body_size ${body}m;`);
  if (web.noindex) lines.push('    add_header X-Robots-Tag "noindex, nofollow" always;');
  // Yalnız Nginx'in ürettiği hata yanıtları; uygulamanın kendi hata sayfası değişmez.
  for (const [code, page] of Object.entries(web.error_pages)) lines.push(`    error_page ${code} ${page};`);
  lines.push(...redirectLines(web.redirects));
  return lines.length ? `${lines.join("\n")}\n\n` : "";
}

/** Uzak sunucunun Nginx'ine giden bağlantı. Karşı tarafın sertifikası, o sunucuya özel CA ile doğrulanır. */
export function nodeProxy({ id, host, port }: NonNullable<DomainRuntime["node"]>): string[] {
  if (!Number.isInteger(id) || !Number.isInteger(port) || !/^[A-Za-z0-9.:-]+$/.test(host)) throw new RuntimeError("Uzak sunucu adresi geçersiz.", 500);
  const files = `/etc/nginx/conf.d/.node-${id}`;
  const isName = net.isIP(host) === 0;
  return [
    // Ad, değişkenle çözülür: sunucunun DNS'i açılışta yanıt vermezse Nginx yine de açılır.
    ...(isName ? ["resolver 127.0.0.11 valid=60s ipv6=off;", `set $sp_node ${host};`] : []),
    `proxy_pass https://${isName ? "$sp_node" : net.isIPv6(host) ? `[${host}]` : host}:${port + 1};`,
    `proxy_ssl_certificate ${files}/client.crt;`,
    `proxy_ssl_certificate_key ${files}/client.key;`,
    `proxy_ssl_trusted_certificate ${files}/ca.crt;`,
    "proxy_ssl_verify on;",
    `proxy_ssl_name ${host};`,
    "proxy_ssl_protocols TLSv1.2 TLSv1.3;",
    "proxy_set_header Host $host;",
  ];
}
/** Yayındaki dosya uygulamayı bu uzak sunucudan mı alıyor? */
export const nodeMark = ({ id, host, port }: NonNullable<DomainRuntime["node"]>): string => `# Uygulama uzak sunucuda: ${id} ${host}:${port}`;

function buildRuntimeLocationBlock(runtime: DomainRuntime, site: IsolatedSite | null, domainName?: string): string {
  if (runtime.runtime_type === "php") {
    const seconds = runtime.web?.php.max_execution_time;
    const wait = seconds && seconds + 30 > 60 ? seconds + 35 : null;
    if (site?.apachePort) {
      return [
        // Ziyaretçinin gerçek şeması: önde Cloudflare varsa onun bildirdiği.
        "    set $sp_scheme $scheme;",
        '    if ($http_x_forwarded_proto = "https") { set $sp_scheme https; }',
        "    location / {",
        `        proxy_pass http://${NGINX_UPSTREAM_HOST}:${site.apachePort};`,
        "        proxy_http_version 1.1;",
        '        proxy_set_header Connection "";',
        "        proxy_set_header Host $host;",
        "        proxy_set_header X-Real-IP $remote_addr;",
        "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
        "        proxy_set_header X-Forwarded-Proto $sp_scheme;",
        "        proxy_redirect off;",
        ...(wait ? [`        proxy_read_timeout ${wait}s;`] : []),
        "    }",
      ].join("\n");
    }
    return [
      "    location / {",
      // Bu satır olmadan yalnız index.php içeren klasör 403 verir: $uri/
      // eşleşir ve şablonun index listesinde PHP yoktur.
      "        index index.html index.htm index.php;",
      "        try_files $uri $uri/ /index.php?$query_string;",
      "    }",
      "",
      "    location ~ \\.php$ {",
      "        include fastcgi_params;",
      `        fastcgi_pass ${site ? `unix:${site.phpSocket}` : `${NGINX_UPSTREAM_HOST}:${PHP_FPM_PORT}`};`,
      "        fastcgi_index index.php;",
      "        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;",
      ...(wait ? [`        fastcgi_read_timeout ${wait}s;`] : []),
      "    }",
    ].join("\n");
  }
  if (runtime.runtime_type === "proxy" || runtime.runtime_type === "app") {
    if (runtime.runtime_type === "app" && !/^[a-z0-9][a-z0-9-]{1,30}$/.test(runtime.app_name ?? "")) {
      throw new RuntimeError("Uygulama adı geçersiz.", 500);
    }
    // Uygulamanın soketi sürüm değişince aynı kalır, Nginx ayarı yenilenmez (agent/relay.ts).
    if (runtime.runtime_type === "app" && runtime.node) {
      // Parolayı uzak sunucu sorar; burada da sorulsa iki ayrı kayıt olurdu.
      return [
        `    ${nodeMark(runtime.node)}`,
        "    location / {",
        ...nodeProxy(runtime.node).map((line) => `        ${line}`),
        "        proxy_http_version 1.1;",
        "        proxy_set_header X-Real-IP $remote_addr;",
        "        proxy_set_header X-Forwarded-Host $host;",
        "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
        "        proxy_set_header X-Forwarded-Proto $scheme;",
        "        proxy_set_header Upgrade $http_upgrade;",
        '        proxy_set_header Connection "upgrade";',
        "        proxy_read_timeout 3600s;",
        "    }",
      ].join("\n");
    }
    const target =
      runtime.runtime_type === "app"
        ? `unix:/var/www/vhosts/_apps/${runtime.app_account ? `h${runtime.app_account}/` : ""}${runtime.app_name}.sock`
        : `${NGINX_UPSTREAM_HOST}:${runtime.proxy_port}`;
    const authLines =
      runtime.runtime_type === "app" && runtime.basic_auth_line && domainName && /^[A-Za-z0-9.-]+$/.test(domainName)
        ? [
            '        auth_basic "Korumalı alan";',
            `        auth_basic_user_file /etc/nginx/conf.d/.htpasswd-${domainName};`,
          ]
        : [];
    return [
      "    location / {",
      ...authLines,
      `        proxy_pass http://${target};`,
      "        proxy_http_version 1.1;",
      "        proxy_set_header Host $host;",
      "        proxy_set_header X-Real-IP $remote_addr;",
      "        proxy_set_header X-Forwarded-Host $host;",
      "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
      "        proxy_set_header X-Forwarded-Proto $scheme;",
      "        proxy_set_header Upgrade $http_upgrade;",
      '        proxy_set_header Connection "upgrade";',
      "        proxy_read_timeout 3600s;",
      "    }",
    ].join("\n");
  }
  return ["    location / {", "        try_files $uri $uri/ =404;", "    }"].join("\n");
}
