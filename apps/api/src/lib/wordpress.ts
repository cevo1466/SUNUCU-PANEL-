import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { Pool } from "pg";
import { AppError } from "./apps.js";
import { republish } from "./publishing.js";
import { createDatabase, dropDatabase, suggestDbName, type CreatedDatabase } from "./databases.js";
import { isPublishPaused } from "./domain.js";
import { ensureIsolatedForPhp } from "./isolation.js";
import { discoverPhpVersions, readRuntime } from "./runtime.js";
import { createEntry, deleteEntries, extractArchive, listDirectory, renameEntry, saveUploadedStream } from "./site-files.js";

/**
 * WordPress klasik PHP sitesi olarak kurulur: konteyner istemez, Uygulamalar
 * modülü kapalıyken de çalışır, dosyaları ve veritabanı domain yedeğine girer.
 * Kurulduktan sonra güncellemelerini kendi yönetim sayfasından yapar.
 */
export const WORDPRESS = {
  version: "7.2",
  url: "https://downloads.wordpress.org/release/tr_TR/wordpress-7.2.tar.gz",
  sha256: "d01ddd6611df5a3744b004a97b1d733ff31d5267584044bff99eb03ea4d5c531",
};
const NGINX_ADDRESS = "172.19.0.2";
const ARCHIVE = "wordpress-kurulum.tar.gz";

export interface WordPressInput {
  title: string;
  admin_user: string;
  admin_email: string;
}

const phpString = (value: string) => `'${value.replace(/[\\']/g, "\\$&")}'`;

export function wordpressConfig(host: string, db: { name: string; user: string; password: string }): string {
  const salts = ["AUTH_KEY", "SECURE_AUTH_KEY", "LOGGED_IN_KEY", "NONCE_KEY", "AUTH_SALT", "SECURE_AUTH_SALT", "LOGGED_IN_SALT", "NONCE_SALT"];
  const define = (name: string, value: string) => `define('${name}', ${phpString(value)});`;
  return [
    "<?php",
    define("DB_NAME", db.name),
    define("DB_USER", db.user),
    define("DB_PASSWORD", db.password),
    define("DB_HOST", "127.0.0.1"),
    define("DB_CHARSET", "utf8mb4"),
    define("DB_COLLATE", ""),
    ...salts.map((name) => define(name, crypto.randomBytes(48).toString("base64"))),
    "// Sertifika sonradan alınırsa adres kendiliğinden https olur.",
    "$sp_scheme = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off' ? 'https://' : 'http://';",
    `define('WP_HOME', $sp_scheme . ${phpString(host)});`,
    `define('WP_SITEURL', $sp_scheme . ${phpString(host)});`,
    "$table_prefix = 'wp_';",
    "if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');",
    "require_once ABSPATH . 'wp-settings.php';",
    "",
  ].join("\n");
}

/** Siteye ziyaretçi gibi, sunucunun içinden bağlanır; DNS'in yönlenmiş olması gerekmez. */
function visit(host: string, secure: boolean, path: string, form?: Record<string, string>): Promise<{ status: number; body: string }> {
  const payload = form && new URLSearchParams(form).toString();
  const options = {
    host: NGINX_ADDRESS, path, method: payload ? "POST" : "GET", timeout: 120_000,
    headers: { host, ...(payload && { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(payload) }) },
  };
  return new Promise((resolve, reject) => {
    const done = (response: http.IncomingMessage) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (part: string) => (body = (body + part).slice(0, 200_000)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    };
    // Bağlantı sunucunun kendi içindedir; sertifikanın geçerliliği burada aranmaz.
    const request = secure ? https.request({ ...options, servername: host, rejectUnauthorized: false }, done) : http.request(options, done);
    request.on("timeout", () => request.destroy(new Error("site zamanında yanıt vermedi")));
    request.on("error", reject);
    request.end(payload);
  });
}

async function download(): Promise<Buffer> {
  const response = await fetch(WORDPRESS.url, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
  if (!response?.ok) throw new AppError(502, "WordPress indirilemedi. Sunucunun internet erişimini kontrol edip yeniden deneyin.");
  const data = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash("sha256").update(data).digest("hex") !== WORDPRESS.sha256) {
    throw new AppError(502, "İndirilen WordPress paketi beklenenle aynı değil; kurulmadı.");
  }
  return data;
}

const installing = new Set<number>();

export async function installWordPress(
  pg: Pool,
  domain: { id: number; domain_name: string; ssl_status: boolean },
  input: WordPressInput,
): Promise<{ url: string; admin_user: string; admin_password: string }> {
  const host = domain.domain_name;
  if (installing.has(domain.id)) throw new AppError(409, "Bu alan adına WordPress zaten kuruluyor.");
  installing.add(domain.id);
  try {
    if (isPublishPaused(host)) throw new AppError(409, "Alan adının yayını durdurulmuş. Önce yayını devam ettirin.");
    const before = await readRuntime(pg, domain.id);
    if (before.runtime_type === "app" || before.runtime_type === "proxy") {
      throw new AppError(409, "Bu alan adı bir uygulamayı gösteriyor. WordPress için başka bir alan adı seçin.");
    }
    // Yalnız boş siteye kurulur: hata olursa silinecek dosyalar kesinlikle bizimdir.
    const root = (await listDirectory(host, "")).map((entry) => entry.name);
    if (root.includes("wordpress") || root.includes(ARCHIVE)) {
      throw new AppError(409, `Alan adının klasöründe "wordpress" veya "${ARCHIVE}" var. Taşıyıp yeniden deneyin.`);
    }
    if (root.includes("public") && (await listDirectory(host, "public")).length) throw new AppError(409, "Site klasörü (public) boş değil. Var olan dosyaların üzerine kurulum yapılmaz.");
    const php = before.php_version ?? (await discoverPhpVersions()).at(-1);
    if (!php) throw new AppError(409, "Sunucuda PHP bulunamadı.");
    const archive = await download();

    let database: CreatedDatabase | null = null;
    try {
      await ensureIsolatedForPhp(pg, domain.id, host);
      const name = `${suggestDbName(host).slice(0, 20)}_wp${crypto.randomBytes(3).toString("hex")}`;
      database = await createDatabase(pg, { domainId: domain.id, engine: "mysql", dbName: name, dbUser: name });
      await saveUploadedStream(host, "", ARCHIVE, Readable.from([archive]));
      await extractArchive(host, ARCHIVE);
      await deleteEntries(host, [ARCHIVE, "public"]);
      await renameEntry(host, "wordpress", "public");
      await createEntry(host, "public/wp-config.php", false, wordpressConfig(host, { name, user: name, password: database.password }));
      await pg.query("UPDATE domains SET runtime_type = 'php', php_version = $2, proxy_port = NULL WHERE id = $1", [domain.id, php]);
      await republish(pg, domain.id);

      const password = crypto.randomBytes(18).toString("base64url");
      const result = await visit(host, domain.ssl_status, "/wp-admin/install.php?step=2", {
        weblog_title: input.title, user_name: input.admin_user, admin_password: password, admin_password2: password,
        admin_email: input.admin_email, blog_public: "1",
      });
      if (result.status !== 200 || !result.body.includes("wp-login.php")) {
        throw new AppError(502, `WordPress kurulumu tamamlanmadı (${result.status}). Yapılanlar geri alındı.`);
      }
      return { url: `${domain.ssl_status ? "https" : "http"}://${host}`, admin_user: input.admin_user, admin_password: password };
    } catch (err) {
      await undo(pg, domain.id, host, before, database);
      throw err;
    }
  } finally {
    installing.delete(domain.id);
  }
}

async function undo(
  pg: Pool,
  id: number,
  host: string,
  before: Awaited<ReturnType<typeof readRuntime>>,
  database: CreatedDatabase | null,
): Promise<void> {
  // Her adım ayrı denenir: biri olmazsa diğerleri yine geri alınsın.
  for (const name of [ARCHIVE, "wordpress", "public"]) await deleteEntries(host, [name]).catch(() => undefined);
  await createEntry(host, "public", true, "").catch(() => undefined);
  if (database) await dropDatabase(pg, database.row).catch(() => undefined);
  await pg.query("UPDATE domains SET runtime_type = $2, php_version = $3 WHERE id = $1", [id, before.runtime_type, before.php_version]);
  await republish(pg, id).catch(() => undefined);
}
