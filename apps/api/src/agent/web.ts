import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { DockerError } from "./docker.js";
import type { Gate } from "./relay.js";
import { appName } from "./releases.js";

const execFileAsync = promisify(execFile);

const HOSTNAME = /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const siteName = z.string().regex(HOSTNAME, "Alan adı geçersiz.");
export const siteInput = z
  .object({
    app: appName,
    /** Yayını durdurulmuş alan adı 503 verir; sertifikası yenilenmeye devam eder. */
    paused: z.boolean().default(false),
    /** htpasswd satırı; verilirse site kullanıcı adı ve parola sorar. */
    basic_auth: z.string().max(300).regex(/^[A-Za-z0-9._-]+:\$6\$[^\s:]+$/).nullable().default(null),
    /** Paneldeki geçerli sertifika. DNS bu sunucuya dönünce HTTPS ilk andan çalışsın diye gelir. */
    certificate: z.object({ fullchain: z.string().max(100_000), key: z.string().max(20_000) }).strict().nullable().default(null),
  })
  .strict();
export type SiteInput = z.infer<typeof siteInput>;

interface Site {
  app: string;
  paused?: boolean;
  basic_auth: string | null;
  /** certs/<site>/ altındaki sertifika nereden geldi? */
  certificate: "panel" | "acme" | null;
  /** Sertifika alınamadıysa: neden ve bir sonraki deneme (ms). */
  error?: string | null;
  attempts?: number;
  next_try?: number;
}

export interface WebOptions {
  dir: string;
  /** Merkezi panelin karşılıklı TLS ile ulaştığı port; DNS henüz dönmemiş ziyaretçiler buradan gelir. */
  transitPort: number;
  tls: { cert: string; key: string; ca: string };
  email?: string;
  /** Boşsa Let's Encrypt. */
  acmeServer?: string;
  httpPort?: number;
  httpsPort?: number;
}

const DAY = 86_400_000;
/** Kapanan işçinin adı "... is shutting down" olur; artık yeni bağlantı almaz. */
const acceptsConnections = async (pid: number): Promise<boolean> =>
  (await fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", "").trim() === "nginx: worker process";
async function workersOf(master: number): Promise<number[]> {
  const pids = (await fs.readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(Number);
  const parents = await Promise.all(pids.map(async (pid) => Number((await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "")).split(") ")[1]?.split(" ")[1])));
  const children = pids.filter((_, index) => parents[index] === master);
  const running = await Promise.all(children.map(acceptsConnections));
  return children.filter((_, index) => running[index]);
}
/** Let's Encrypt aynı ad için saatte 5 başarısız denemeden sonra kapıyı kapatır. */
const RETRY = [2, 10, 60, 360, 1440].map((minutes) => minutes * 60_000);
export const retryDelay = (attempts: number): number => RETRY[Math.min(attempts, RETRY.length) - 1] ?? RETRY[0];
const namesOf = (site: string) => (site.startsWith("www.") ? [site] : [site, `www.${site}`]);

/**
 * Uzak sunucunun kendi web kapısı. Bu sunucudaki Nginx'in ayarını yazar ve
 * sertifikaları burada yeniler. Nginx ayrı bir servistir ve uygulamaya doğrudan
 * bağlanır: merkezi panel de bu agent de kapalıyken yayın sürer.
 */
export class NodeWeb implements Gate {
  private sites: Record<string, Site> = {};
  private readonly ports = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();
  private renewing = false;
  private readonly issuing = new Map<string, Promise<void>>();
  private lastIssue: Promise<void> = Promise.resolve();
  private version = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: WebOptions) {}

  private file(...parts: string[]) {
    return path.join(this.options.dir, ...parts);
  }

  /** Ayar dosyalarını aynı anda tek iş değiştirir. */
  private locked<T>(run: () => Promise<T>): Promise<T> {
    const done = this.chain.then(run);
    this.chain = done.catch(() => {});
    return done;
  }

  /** `live`: yayındaki uygulamaların portları. İlk yazımdan önce bilinmezse bütün siteler kısa süre 503 verirdi. */
  async start(live: Iterable<[string, number]> = []): Promise<void> {
    for (const [app, port] of live) this.ports.set(app, port);
    for (const dir of ["sites", "certs", "acme/.well-known/acme-challenge", "tmp", "logs", "certbot"]) {
      await fs.mkdir(this.file(dir), { recursive: true, mode: 0o700 });
    }
    this.sites = JSON.parse(await fs.readFile(this.file("sites.json"), "utf8").catch(() => "{}")) as Record<string, Site>;
    // "nginx version: nginx/1.24.0 (Ubuntu)" → 1024000
    const found = /nginx\/(\d+)\.(\d+)\.(\d+)/.exec(await execFileAsync("nginx", ["-v"]).then(({ stderr }) => stderr, () => ""));
    if (!found) throw new Error("Bu sunucuda Nginx kurulu değil.");
    this.version = Number(found[1]) * 1_000_000 + Number(found[2]) * 1000 + Number(found[3]);
    await this.write("nginx.conf", this.mainConfig(), 0o600);
    for (const name of Object.keys(this.sites)) await this.render(name);
    // Nginx bizden önce açıldıysa yeni dosyaları okusun; kapalıysa kendi servisi açar.
    await this.reload().catch(() => {});
    this.timer = setInterval(() => void this.renew().catch(() => {}), 60_000);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.chain;
  }

  // --- Uygulamanın kapısı (Releases) ---

  async set(app: string, port: number): Promise<void> {
    await this.locked(async () => {
      const before = this.ports.get(app);
      if (before === port) return;
      this.ports.set(app, port);
      const mine = Object.keys(this.sites).filter((name) => this.sites[name].app === app);
      if (!mine.length) return;
      try {
        for (const name of mine) await this.render(name);
        // Nginx kapalıysa (ör. sunucu yeni açılıyor) dosyayı kendi açılışında okur.
        if ((await this.pid()) !== null) await this.reload();
      } catch (err) {
        if (before === undefined) this.ports.delete(app);
        else this.ports.set(app, before);
        for (const name of mine) await this.render(name);
        throw err;
      }
    });
  }

  async remove(app: string): Promise<void> {
    await this.locked(async () => {
      this.ports.delete(app);
      const mine = Object.keys(this.sites).filter((name) => this.sites[name].app === app);
      for (const name of mine) await this.drop(name);
      if (mine.length) await this.save().then(() => this.reload());
    });
  }

  // --- Panelin çağırdıkları ---

  async status() {
    const running = await this.pid().then((pid) => pid !== null);
    return {
      running,
      transit_port: this.options.transitPort,
      sites: await Promise.all(
        Object.entries(this.sites).map(async ([name, site]) => {
          const certificate = await this.certificate(name);
          return {
            domain: name,
            app: site.app,
            published: this.ports.has(site.app),
            paused: site.paused ?? false,
            basic_auth: site.basic_auth ? createHash("sha256").update(site.basic_auth).digest("hex") : null,
            https: certificate && {
              source: site.certificate,
              names: certificate.subjectAltName?.split(", ").map((item) => item.replace(/^DNS:/, "")) ?? [],
              expires_at: new Date(certificate.validTo).toISOString(),
              fingerprint: certificate.fingerprint256,
            },
            certificate_error: site.error ?? null,
            next_try_at: site.next_try ? new Date(site.next_try).toISOString() : null,
          };
        }),
      ),
    };
  }

  /** Alan adını uygulamaya bağlar. Nginx yeni ayarı reddederse eskisi aynen kalır. */
  async publish(name: string, input: SiteInput): Promise<void> {
    await this.locked(async () => {
      const before = this.sites[name];
      const saved = await Promise.all(["fullchain.pem", "key.pem"].map((file) => fs.readFile(this.file("certs", name, file), "utf8").catch(() => null)));
      try {
        this.sites[name] = { ...before, app: input.app, paused: input.paused, basic_auth: input.basic_auth, certificate: before?.certificate ?? null };
        if (input.certificate) await this.install(name, input.certificate.fullchain, input.certificate.key, "panel");
        await this.render(name);
        await this.reload();
        await this.save();
      } catch (err) {
        if (before) this.sites[name] = before;
        else delete this.sites[name];
        if (saved[0] && saved[1]) await this.storeCertificate(name, saved[0], saved[1]);
        else await fs.rm(this.file("certs", name), { recursive: true, force: true });
        await this.render(name);
        throw err;
      }
    });
    void this.renew().catch(() => {});
  }

  async unpublish(name: string): Promise<void> {
    await this.locked(async () => {
      if (!Object.hasOwn(this.sites, name)) return;
      await this.drop(name);
      await this.save();
      await this.reload();
    });
  }

  /** Beklemeden yeniden dener; sonucu döner. */
  async issueNow(name: string): Promise<void> {
    const site = this.sites[name];
    if (!site) throw new DockerError(404, "Bu alan adı bu sunucuda yayında değil.");
    await this.issue(name);
    if (site.error) throw new DockerError(422, site.error);
  }

  // --- Sertifika ---

  private async certificate(name: string): Promise<X509Certificate | null> {
    return fs.readFile(this.file("certs", name, "fullchain.pem")).then((pem) => new X509Certificate(pem), () => null);
  }

  private async storeCertificate(name: string, fullchain: string, key: string) {
    await fs.mkdir(this.file("certs", name), { recursive: true, mode: 0o700 });
    await this.write(`certs/${name}/key.pem`, key, 0o600);
    await this.write(`certs/${name}/fullchain.pem`, fullchain, 0o600);
  }

  /** Süresi daha uzun olan sertifika kalır; panelden gelen eski kopya yenisini ezmez. */
  private async install(name: string, fullchain: string, key: string, source: "panel" | "acme") {
    const { createPrivateKey } = await import("node:crypto");
    let next: X509Certificate;
    try {
      next = new X509Certificate(fullchain);
      if (!next.checkPrivateKey(createPrivateKey(key))) throw new Error("anahtar uymuyor");
    } catch (err) {
      throw new DockerError(422, `Sertifika okunamadı: ${(err as Error).message.slice(0, 120)}`);
    }
    if (!next.checkHost(name)) throw new DockerError(422, `Sertifika ${name} adını kapsamıyor.`);
    if (Date.parse(next.validTo) <= Date.now()) return;
    const current = await this.certificate(name);
    if (current?.checkHost(name) && Date.parse(current.validTo) >= Date.parse(next.validTo)) return;
    await this.storeCertificate(name, fullchain, key);
    Object.assign(this.sites[name], { certificate: source, error: null, attempts: 0, next_try: 0 });
  }

  /** Bitimine 30 günden az kalan (ya da hiç olmayan) sertifikaları alır. */
  private async renew(): Promise<void> {
    if (this.renewing) return;
    this.renewing = true;
    try {
      for (const [name, site] of Object.entries(this.sites)) {
        if (!this.ports.has(site.app) || (site.next_try ?? 0) > Date.now()) continue;
        const current = await this.certificate(name);
        if (current && Date.parse(current.validTo) - Date.now() > 30 * DAY) continue;
        await this.issue(name);
      }
    } finally {
      this.renewing = false;
    }
  }

  /** Certbot aynı klasörde ikinci kopyasını reddeder; alımlar sıraya girer. Aynı ad için süren alım paylaşılır. */
  private issue(name: string): Promise<void> {
    const running = this.issuing.get(name);
    if (running) return running;
    const run = this.lastIssue.then(() => this.obtain(name)).finally(() => this.issuing.delete(name));
    this.issuing.set(name, run);
    this.lastIssue = run.catch(() => {});
    return run;
  }

  private async obtain(name: string): Promise<void> {
    const site = this.sites[name];
    if (!site) return; // sıra beklerken ayrıldı
    const names: string[] = [];
    for (const item of namesOf(name)) {
      // Çözümlenmeyen bir ad bütün siparişi düşürür; www olmadan da site çalışır.
      if (item === name || (await dns.lookup(item).then(() => true, () => false))) names.push(item);
    }
    const certbot = (wanted: string[]) => execFileAsync("certbot", [
      "certonly", "--non-interactive", "--agree-tos", "--webroot", "-w", this.file("acme"), "--cert-name", name, "--expand", "--force-renewal",
      "--config-dir", this.file("certbot"), "--work-dir", this.file("tmp"), "--logs-dir", this.file("logs"), "--max-log-backups", "5",
      ...(this.options.acmeServer ? ["--server", this.options.acmeServer] : []),
      ...(this.options.email ? ["-m", this.options.email, "--no-eff-email"] : ["--register-unsafely-without-email"]),
      ...wanted.flatMap((item) => ["-d", item]),
    ], { timeout: 300_000 });
    let failure: string | null = null;
    try {
      // www başka bir sunucuyu gösteriyor olabilir; ana ad onun yüzünden sertifikasız kalmaz.
      await certbot(names).catch((err: unknown) => {
        if (names.length < 2) throw err;
        return certbot([name]);
      });
      const live = this.file("certbot", "live", name);
      const [fullchain, key] = await Promise.all([fs.readFile(path.join(live, "fullchain.pem"), "utf8"), fs.readFile(path.join(live, "privkey.pem"), "utf8")]);
      await this.locked(async () => {
        // Sertifika alınırken alan adı ayrılmış olabilir.
        if (this.sites[name] !== site) return;
        await this.install(name, fullchain, key, "acme");
        await this.render(name);
        await this.reload();
      });
    } catch (err) {
      const output = `${(err as { stdout?: string }).stdout ?? ""}\n${(err as { stderr?: string }).stderr ?? ""}`;
      failure = (/^\s*Detail: (.+)$/m.exec(output)?.[1] ?? (output.trim().split("\n").filter((line) => !line.startsWith("Ask for help")).at(-1) || (err as Error).message)).slice(0, 300);
    }
    if (this.sites[name] !== site) return;
    site.error = failure;
    site.attempts = failure ? (site.attempts ?? 0) + 1 : 0;
    site.next_try = failure ? Date.now() + retryDelay(site.attempts) : 0;
    await this.locked(() => this.save());
  }

  // --- Nginx ---

  private async drop(name: string) {
    delete this.sites[name];
    await this.render(name);
    await fs.rm(this.file("certs", name), { recursive: true, force: true });
    await fs.rm(this.file("certbot", "renewal", `${name}.conf`), { force: true });
    for (const dir of ["live", "archive"]) await fs.rm(this.file("certbot", dir, name), { recursive: true, force: true });
  }

  private save() {
    return this.write("sites.json", JSON.stringify(this.sites), 0o600);
  }
  private async write(name: string, text: string, mode: number) {
    const target = this.file(name);
    await fs.writeFile(`${target}.new`, text, { mode });
    await fs.rename(`${target}.new`, target);
  }

  /** Sitenin dosyalarını kayda göre yazar; kaydı veya yayındaki sürümü yoksa kaldırır. */
  private async render(name: string) {
    const site = Object.hasOwn(this.sites, name) ? this.sites[name] : undefined;
    const port = site && this.ports.get(site.app);
    const auth = this.file("sites", `${name}.htpasswd`);
    if (site?.basic_auth) await this.write(`sites/${name}.htpasswd`, `${site.basic_auth}\n`, 0o600);
    else await fs.rm(auth, { force: true });
    if (!site) return fs.rm(this.file("sites", `${name}.conf`), { force: true });
    const https = (await this.certificate(name)) !== null;
    await this.write(`sites/${name}.conf`, siteConfig({ ...this.places(), name, port: site.paused ? null : (port ?? null), https, basicAuth: site.basic_auth !== null }), 0o600);
  }

  private places() {
    const { httpPort = 80, httpsPort = 443, dir } = this.options;
    return { dir, httpPort, httpsPort, http2Directive: this.version >= 1_025_001, ipv6: Object.values(os.networkInterfaces()).some((items) => items?.some((item) => item.family === "IPv6")) };
  }

  private mainConfig(): string {
    const { dir, httpPort, httpsPort, ipv6 } = this.places();
    const { cert, key, ca } = this.options.tls;
    const listen = (port: number, rest: string) => [`listen ${port}${rest};`, ...(ipv6 ? [`listen [::]:${port}${rest};`] : [])].join(" ");
    return `# Studio Panel agent yazar; elle yapılan değişiklik silinir.
pid ${dir}/nginx.pid;
error_log ${dir}/logs/error.log warn;
worker_processes auto;
worker_rlimit_nofile 8192;
worker_shutdown_timeout 3600s;
events { worker_connections 2048; }
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  log_format site '$remote_addr - [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"';
  access_log off;
  server_tokens off;
  sendfile on;
  keepalive_timeout 65;
  client_max_body_size 2048m;
  server_names_hash_bucket_size 128;
  client_body_temp_path ${dir}/tmp/body; proxy_temp_path ${dir}/tmp/proxy; fastcgi_temp_path ${dir}/tmp/fastcgi;
  uwsgi_temp_path ${dir}/tmp/uwsgi; scgi_temp_path ${dir}/tmp/scgi;
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_session_cache shared:web:5m;
  map $http_upgrade $connection_upgrade { default upgrade; '' ''; }

  # Bu sunucuda yayında olmayan adlar.
  server { ${listen(httpPort, " default_server")} return 404; }
  server { ${listen(httpsPort, " ssl default_server")} ${this.version >= 1_019_004 ? "ssl_reject_handshake on;" : `ssl_certificate ${cert}; ssl_certificate_key ${key}; return 444;`} }

  # Merkezi panelden gelen trafik: yalnız panelin istemci sertifikasıyla açılır.
  server {
    ${listen(this.options.transitPort, " ssl default_server")}
    ssl_certificate ${cert};
    ssl_certificate_key ${key};
    ssl_client_certificate ${ca};
    ssl_verify_client on;
    location / {
      proxy_pass http://unix:${dir}/transit.sock:;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_request_buffering off;
      proxy_buffering off;
      proxy_read_timeout 3600s;
    }
  }
  server { listen unix:${dir}/transit.sock default_server; return 404; }
  include ${dir}/sites/*.conf;
}
`;
  }

  private async pid(): Promise<number | null> {
    const pid = Number(await fs.readFile(this.file("nginx.pid"), "utf8").catch(() => ""));
    if (!Number.isInteger(pid) || pid < 2) return null;
    try {
      process.kill(pid, 0);
      return pid;
    } catch {
      return null;
    }
  }

  /** Ayarı denetler ve bağlantı koparmadan devreye alır. */
  private async reload() {
    try {
      await execFileAsync("nginx", ["-t", "-q", "-c", this.file("nginx.conf")], { timeout: 20_000 });
    } catch (err) {
      const lines = String((err as { stderr?: string }).stderr || (err as Error).message).trim().split("\n");
      const reason = lines.find((line) => line.includes("[emerg]")) ?? lines[0];
      throw new DockerError(500, `Uzak sunucunun Nginx'i ayarı kabul etmedi: ${reason.slice(0, 250)}`);
    }
    const pid = await this.pid();
    if (pid === null) throw new DockerError(503, "Uzak sunucunun Nginx servisi çalışmıyor (studio-panel-node-web).");
    const old = await workersOf(pid);
    process.kill(pid, "SIGHUP");
    // Sinyal hemen döner, eski işçiler kısa süre daha bağlantı kabul eder. Beklenmezse
    // "sertifika hazır" dendiği anda gelen ziyaretçi sertifikasız yanıt alırdı.
    for (const end = Date.now() + 15_000; Date.now() < end; await sleep(100)) {
      if (!(await Promise.all(old.map(acceptsConnections))).includes(true)) return;
    }
    console.warn("[web] Nginx 15 saniyede yeni ayara geçmedi");
  }
}

export interface SiteConfigInput {
  dir: string;
  httpPort: number;
  httpsPort: number;
  ipv6: boolean;
  /** Nginx 1.25.1'den beri HTTP/2 ayrı bir yönergedir; öncesinde yalnız listen satırında açılır. */
  http2Directive: boolean;
  name: string;
  /** null: uygulama yayında değil veya alan adının yayını durdurulmuş. */
  port: number | null;
  https: boolean;
  basicAuth: boolean;
}

/** Bir alan adının Nginx ayarı. */
export function siteConfig({ dir, httpPort, httpsPort, ipv6, http2Directive, name, port, https, basicAuth }: SiteConfigInput): string {
  if (!HOSTNAME.test(name) || (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) || net.isIP(name)) throw new Error("Site ayarı geçersiz.");
  const listen = (value: number, rest = "") => `  listen ${value}${rest};${ipv6 ? `\n  listen [::]:${value}${rest};` : ""}`;
  const names = namesOf(name).join(" ");
  const acme = `  location ^~ /.well-known/acme-challenge/ { root ${dir}/acme; default_type text/plain; auth_basic off; }`;
  const app = (scheme: string, forwarded: string) =>
    port === null
      ? "  location / { return 503; }"
      : `  location / {
${basicAuth ? `    auth_basic "Korumalı alan";\n    auth_basic_user_file ${dir}/sites/${name}.htpasswd;\n` : ""}    proxy_pass http://127.0.0.1:${port};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For ${forwarded};
    proxy_set_header X-Forwarded-Proto ${scheme};
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
  }`;
  const log = `  access_log ${dir}/logs/${name}.access.log site;`;
  const direct = "$proxy_add_x_forwarded_for";
  const blocks = [
    // Cloudflare "Flexible" kipinde ziyaretçi zaten https'tedir; yönlendirme döngü yapardı.
    `server {
${listen(httpPort)}
  server_name ${names};
${acme}
${https ? `  set $to_https 1;\n  if ($http_x_forwarded_proto = "https") { set $to_https 0; }\n  if ($request_uri ~ "^/\\.well-known/acme-challenge/") { set $to_https 0; }\n  if ($to_https) { return 301 https://${name}$request_uri; }\n` : ""}${app("$scheme", direct)}
${log}
}`,
    // Merkezi panel üzerinden gelen istek. Yönlendirmeyi orası yapar; ziyaretçinin adresi başlıktadır.
    `server {
  listen unix:${dir}/transit.sock;
  server_name ${names};
  set_real_ip_from unix:;
  real_ip_header X-Real-IP;
${acme}
${app("$http_x_forwarded_proto", "$http_x_forwarded_for")}
${log}
}`,
  ];
  if (https) {
    const secure = listen(httpsPort, http2Directive ? " ssl" : " ssl http2");
    const tls = `${http2Directive ? "  http2 on;\n" : ""}  ssl_certificate ${dir}/certs/${name}/fullchain.pem;
  ssl_certificate_key ${dir}/certs/${name}/key.pem;
  add_header Strict-Transport-Security "max-age=31536000" always;`;
    blocks.push(`server {
${secure}
  server_name ${name};
${tls}
  add_header X-Content-Type-Options "nosniff" always;
  add_header Referrer-Policy "strict-origin-when-cross-origin" always;
  add_header X-Frame-Options "SAMEORIGIN" always;
${app("https", direct)}
${log}
}`);
    if (!name.startsWith("www.")) {
      blocks.push(`server {
${secure}
  server_name www.${name};
${tls}
  return 301 https://${name}$request_uri;
}`);
    }
  }
  return `${blocks.join("\n")}\n`;
}
