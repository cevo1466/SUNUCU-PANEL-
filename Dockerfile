FROM docker:29.10.1-dind-alpine3.24

# Değer değişince aşağıdaki katman yeniden kurulur; böylece her sürüm Alpine'ın
# güncel güvenlik paketlerini alır.
ARG PANEL_RELEASE=dev
RUN echo "Panel sürümü: $PANEL_RELEASE" && apk add --no-cache \
    acl bash bind bind-tools certbot cronie curl dovecot dovecot-lmtpd dovecot-pop3d \
    libarchive-tools \
    mariadb mariadb-client net-tools nodejs npm opendkim openssl \
    php84 php84-bcmath php84-ctype php84-curl php84-dom php84-exif \
    php84-fileinfo php84-fpm php84-gd php84-iconv php84-intl php84-mbstring \
    php84-mysqli php84-openssl php84-pdo php84-pdo_mysql php84-pdo_pgsql \
    php84-pecl-redis php84-pgsql php84-phar php84-session php84-simplexml php84-sodium \
    php84-tokenizer php84-xml php84-xmlreader php84-xmlwriter php84-zip \
    postfix postgresql16 postgresql16-client pure-ftpd quota-tools redis rsync sudo \
    tzdata unzip util-linux
RUN if ! command -v php >/dev/null 2>&1; then ln -s /usr/bin/php84 /usr/bin/php; fi

# Ayrı katman: ilk listeye eklenen paket, servis kullanıcılarının numarasını kaydırır ve
# var olan kurulumun kalıcı dosyaları (veritabanı, posta kuyruğu) başka servise geçerdi.
# PHP 8.3 ve 8.5, 8.4 ile aynı eklentilerle gelir; siteler kendiliğinden sürüm değiştirmez.
# Resmî destek bitişi: 8.3 → 2027-12-31, 8.4 → 2028-12-31, 8.5 → 2029-12-31 (php.net/supported-versions.php).
RUN set -e; \
    ext="bcmath ctype curl dom exif fileinfo fpm gd iconv intl mbstring mysqli openssl pdo pdo_mysql pdo_pgsql pecl-redis pgsql phar session simplexml sodium tokenizer xml xmlreader xmlwriter zip"; \
    list="php84-opcache php84-ftp php84-soap php84-gettext php84-calendar php83 php83-opcache php85"; \
    for v in 83 85; do for e in $ext ftp soap gettext calendar; do list="$list php$v-$e"; done; done; \
    apk add --no-cache $list apache2 apache2-proxy dovecot-pigeonhole-plugin age cyrus-sasl-login mariadb-backup patch; \
    ln -sf php84 /usr/bin/php
# WP-CLI: resmî GitHub sürümü, özetiyle sabit.
ARG WP_CLI_VERSION=3.0.0
ARG WP_CLI_SHA256=c34f478b7094c3495aa52b03dc8a1957cd8edbfe22c619b45d0796a1f3d35f99
RUN curl -fsSL --retry 3 -o /usr/local/share/wp-cli.phar "https://github.com/wp-cli/wp-cli/releases/download/v${WP_CLI_VERSION}/wp-cli-${WP_CLI_VERSION}.phar" \
    && echo "$WP_CLI_SHA256  /usr/local/share/wp-cli.phar" | sha256sum -c - >/dev/null && chmod 0644 /usr/local/share/wp-cli.phar

# sudo yalnız panel kullanıcısına açıktır; kullanılmayan yetki yükselten dosyaların biti kaldırılır.
ARG PANEL_SHELL_USER=devuser
ENV PANEL_SHELL_USER="${PANEL_SHELL_USER}"
RUN addgroup -g 1001 "$PANEL_SHELL_USER" \
    && adduser -D -u 1001 -G "$PANEL_SHELL_USER" -h "/home/$PANEL_SHELL_USER" -s /bin/sh "$PANEL_SHELL_USER" \
    && printf '%s ALL=(root) NOPASSWD: /opt/panel-template/ops/scripts/root.sh\n' "$PANEL_SHELL_USER" > "/etc/sudoers.d/$PANEL_SHELL_USER" \
    && chmod 0440 "/etc/sudoers.d/$PANEL_SHELL_USER" \
    && chgrp "$PANEL_SHELL_USER" /usr/bin/sudo && chmod 4750 /usr/bin/sudo \
    && for file in /usr/sbin/suexec /usr/lib/mariadb/plugin/auth_pam_tool_dir/auth_pam_tool /usr/bin/crontab /usr/bin/wall /bin/mount /bin/umount; do if [ -e "$file" ]; then chmod a-s "$file"; fi; done \
    && printf '%s\n' 'if [ -r /var/www/vhosts/studio-panel/.env.loopkit ]; then set -a; . /var/www/vhosts/studio-panel/.env.loopkit; set +a; fi' >> "/home/$PANEL_SHELL_USER/.profile" \
    && mkdir -p /opt/panel-releases/image /etc/opendkim \
    && ln -s /opt/panel-releases/image /opt/panel-template

# Kod kendi sürüm klasöründedir; /opt/panel-template çalışan sürüme bağdır.
# Güncelleme yeni klasörü yanına koyup bağı değiştirir (ops/scripts/panel-switch.sh).
WORKDIR /opt/panel-releases/image
COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
COPY ops ./ops
# Uzak sunucunun kurulum betiğine eklenir (bkz. lib/servers.ts).
COPY apps-module.sh host-packages.sh ./
RUN find apps packages ops -type f \( -name '*.sh' -o -name '*.ts' -o -name '*.tsx' -o -name '*.mjs' -o -name '*.sql' -o -name '*.php' \) \
      -exec sed -i "s/devuser/${PANEL_SHELL_USER}/g" {} + \
    && chmod -R a+rX . \
    && npm ci --no-audit --no-fund \
    && npm run build --workspace=apps/api

ARG PANEL_DISPLAY_NAME="Studio Panel"
ENV PANEL_DISPLAY_NAME="${PANEL_DISPLAY_NAME}" \
    NEXT_PUBLIC_PANEL_DISPLAY_NAME="${PANEL_DISPLAY_NAME}" \
    NEXT_TELEMETRY_DISABLED=1 \
    DOCKER_TLS_CERTDIR=""
RUN npm run build --workspace=apps/web \
    && mkdir -p /opt/panel-config-defaults \
    && cp -a /etc/postfix /etc/dovecot /etc/bind /etc/opendkim /opt/panel-config-defaults/ \
    && chmod +x /opt/panel-template/ops/scripts/*.sh \
    && /opt/panel-template/ops/scripts/install-adminer.sh

COPY deploy/container-init.sh /usr/local/sbin/panel-container-init
COPY deploy/proxy/Dockerfile /usr/local/share/panel/proxy.Dockerfile
COPY deploy/infra-level /etc/panel-infra-level
RUN chmod 0755 /usr/local/sbin/panel-container-init

ENTRYPOINT ["/usr/local/sbin/panel-container-init"]
