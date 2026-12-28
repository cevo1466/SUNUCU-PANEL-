# WAF modülü: sitelerin önündeki Nginx'e eklenen ModSecurity ve OWASP CRS.
# waf-ctl.sh derler, dosyaları çalışan proxy-server'a kopyalar; imaj servis olarak çalışmaz.
#
# libmodsecurity ve kurallar OWASP'ın resmî imajından gelir. Nginx bir modülü yalnız
# kendi sürümüyle derlendiyse açtığından bağlantı modülü burada derlenir.
ARG NGINX_IMAGE
FROM owasp/modsecurity-crs:nginx-alpine@sha256:1975f5078f8758c757e9bd5ec246a53f1583eb6199bc9f8da4003a354239abdc AS crs

FROM ${NGINX_IMAGE} AS build
RUN ls /lib /usr/lib > /nginx-libs
RUN apk add --no-cache gcc make musl-dev linux-headers pcre2-dev zlib-dev openssl-dev git patchelf
COPY --from=crs /usr/local/modsecurity /usr/local/modsecurity
COPY --from=crs /usr/lib /crs/lib
RUN set -eu; cd /tmp; \
    fetch() { git clone -q --depth 1 -c advice.detachedHead=false -b "$2" "https://github.com/$1" "$3"; }; \
    fetch owasp-modsecurity/ModSecurity v3.0.19 modsecurity; \
    fetch owasp-modsecurity/ModSecurity-nginx v1.0.6 connector; \
    [ "$(git -C connector rev-parse HEAD)" = a09a58221eff802d6afd61665fa248cc20a74152 ]; \
    fetch coreruleset/wordpress-rule-exclusions-plugin v1.2.0 wordpress; \
    [ "$(git -C wordpress rev-parse HEAD)" = 161bb90bb0d543f805fc6cd966a7c53a2e5b08de ]; \
    fetch nginx/nginx "release-$NGINX_VERSION" nginx; \
    cd nginx; \
    MODSECURITY_INC=/tmp/modsecurity/headers MODSECURITY_LIB=/usr/local/modsecurity/lib \
      ./auto/configure --with-compat --with-ld-opt=-Wl,--allow-shlib-undefined --with-http_v2_module --with-http_ssl_module --add-dynamic-module=../connector >/dev/null; \
    make -j"$(nproc)" modules >/dev/null; \
    mkdir -p /waf/lib /waf/crs; cp ../wordpress/plugins/wordpress-rule-exclusions-before.conf /waf/crs/; cp objs/ngx_http_modsecurity_module.so /waf/; cp /usr/local/modsecurity/lib/libmodsecurity.so.3 /waf/lib/; \
    add_missing() { \
      for name in $(patchelf --print-needed "$1"); do \
        grep -qxF "$name" /nginx-libs || [ -e "/waf/lib/$name" ] || { cp -L "/crs/lib/$name" /waf/lib/; add_missing "/waf/lib/$name"; }; \
      done; \
    }; \
    add_missing /waf/lib/libmodsecurity.so.3; \
    for file in /waf/*.so /waf/lib/*; do patchelf --set-rpath /etc/nginx/waf/lib "$file"; done
COPY --from=crs /opt/owasp-crs/rules /waf/crs/rules
COPY --from=crs /opt/owasp-crs/crs-setup.conf /opt/owasp-crs/LICENSE /waf/crs/
COPY --from=crs /etc/modsecurity.d/unicode.mapping /waf/
COPY main.conf http.conf /waf/

FROM scratch
COPY --from=build /waf /waf
