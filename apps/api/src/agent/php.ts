import { aptInstall, dataFolders, pickVersion, readInside, runner, startShell, type Plan } from "./source.js";

const VERSIONS = ["8.3", "8.4", "8.5"];
const DEFAULT_VERSION = "8.4";
const PACKAGES = ["git", "unzip", "libzip-dev", "libicu-dev", "libpq-dev", "libpng-dev", "libjpeg62-turbo-dev", "libwebp-dev", "libfreetype6-dev"];

/** PHP projesi değilse null döner. `frontend`: package.json varsa ön yüzün kurulum ve derleme komutu. */
export async function detectPhp(root: string, base: Plan, frontend: string | null): Promise<Plan | null> {
  const composer = await readInside(root, "composer.json");
  const index = await Promise.all(["public", "web", "."].map(async (dir) => ((await readInside(root, `${dir}/index.php`)) !== null ? dir : null)));
  const site = index.find((dir) => dir !== null);
  if (!site) return null;
  let manifest: { require?: Record<string, string> } = {};
  try {
    manifest = JSON.parse(composer ?? "{}") as typeof manifest;
  } catch {
    // Bozuk dosyayı composer kendi hatasıyla bildirir.
  }
  const laravel = Boolean(manifest.require?.["laravel/framework"]) && (await readInside(root, "artisan")) !== null;
  return {
    ...base,
    kind: laravel ? "laravel" : "php",
    install_command: composer === null ? null : "composer install --no-dev --no-interaction --prefer-dist --optimize-autoloader",
    build_command: frontend,
    assets: frontend !== null,
    start_command: "apache2-foreground",
    output_dir: site,
    runtime_version: pickVersion(manifest.require?.php, VERSIONS, DEFAULT_VERSION),
    system_packages: PACKAGES,
    port: 8080,
  };
}

export function phpDockerfile(plan: Plan, secrets: string[], dataPaths: string[]): string {
  const run = runner(secrets);
  const site = plan.output_dir === "." ? "/app" : `/app/${plan.output_dir}`;
  // 8.5 ile opcache PHP'nin içindedir; ayrıca kurulmaz.
  const extensions = ["bcmath", "exif", "gd", "intl", "mysqli", "pcntl", "pdo_mysql", "pdo_pgsql", "zip", ...(plan.runtime_version === "8.5" ? [] : ["opcache"])];
  return [
    `FROM php:${plan.runtime_version}-apache AS app`,
    ...aptInstall(plan.system_packages),
    `RUN docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp && docker-php-ext-install -j2 ${extensions.join(" ")} && a2enmod rewrite headers && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"`,
    "COPY <<'SP_INI' /usr/local/etc/php/conf.d/studio-panel.ini",
    "expose_php=Off",
    "upload_max_filesize=64M",
    "post_max_size=64M",
    "SP_INI",
    "COPY <<'SP_PORT' /etc/apache2/ports.conf",
    "Listen ${PORT}",
    "SP_PORT",
    "COPY <<'SP_CONF' /etc/apache2/sites-available/000-default.conf",
    "ServerName localhost",
    "ServerTokens Prod",
    "<VirtualHost *:${PORT}>",
    `  DocumentRoot ${site}`,
    '  SetEnvIf X-Forwarded-Proto "^https$" HTTPS=on',
    `  <Directory ${site}>`,
    "    AllowOverride All",
    "    Options FollowSymLinks",
    "    Require all granted",
    "  </Directory>",
    // Site kökü deponun kendisi olabilir: gizli ve kurulum dosyaları açılmaz.
    '  <LocationMatch "(/\\.(?!well-known/)|/(vendor|node_modules)/|/(composer|package)[^/]*\\.(json|lock)$)">',
    "    Require all denied",
    "  </LocationMatch>",
    "</VirtualHost>",
    "SP_CONF",
    "COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer",
    "RUN install -d -o www-data -g www-data /app",
    ...dataFolders(dataPaths, "www-data:www-data"),
    `ENV PORT=${plan.port} COMPOSER_HOME=/tmp/composer`,
    "WORKDIR /app",
    "USER www-data",
    "ARG SP_ENV_HASH",
    "COPY --chown=www-data:www-data . .",
    ...run(plan.install_command),
    ...(plan.assets
      ? [
          `FROM node:${plan.node_version}-slim AS assets`,
          "WORKDIR /app",
          "ARG SP_ENV_HASH",
          // Ön yüz, composer paketlerindeki dosyaları da kullanabilir.
          "COPY --from=app /app /app",
          ...run(plan.build_command && `export NODE_ENV=development; ${plan.build_command}`),
          "FROM app",
          `COPY --from=assets --chown=www-data:www-data ${JSON.stringify([`${site}/`, `${site}/`])}`,
        ]
      : run(plan.build_command)),
    `EXPOSE ${plan.port}`,
    `CMD ${startShell(plan.start_command ?? "apache2-foreground")}`,
    "",
  ].join("\n");
}
