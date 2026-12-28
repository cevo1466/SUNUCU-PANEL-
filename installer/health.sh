# Panel konteynerinin içinde çalışır: servis başına "ad<TAB>ok|fail" yazar.
row() { name="$1"; shift; if "$@" >/dev/null 2>&1; then printf '%s\tok\n' "$name"; else printf '%s\tfail\n' "$name"; fi; }
listens() { for port in "$@"; do netstat -ltn | grep -Eq ":$port[[:space:]]" || return 1; done; }
nginx_ok() { docker exec proxy-server nginx -t && curl -fsS -o /dev/null -m 10 http://127.0.0.1/login -L -k; }
panel_ok() { curl -fsS -m 10 http://127.0.0.1:3001/api/health && curl -fsS -m 10 -o /dev/null http://127.0.0.1:3000/login; }
bind_ok() { named-checkconf && listens 53; }

row panel panel_ok
row nginx nginx_ok
row php listens 9000
row postgresql pg_isready -h 127.0.0.1 -p 5433
row mariadb mysqladmin ping
row bind bind_ok
row postfix listens 25 465 587
row dovecot listens 993 995
row opendkim listens 8891
row ftp listens 21
row adminer listens 8098
row cron pidof crond
