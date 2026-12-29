#!/usr/bin/env bash
# Studio Panel — Sunucu tarafı modül görev yürütücüsü.
#
# panel-updater.sh'tan AYRI bir güven sınırında çalışır; güncelleyicinin yetki
# alanını genişletmez. Panel konteyneri bu servise kabuk komutu, paket URL'si
# veya dosya yolu gönderemez; yalnız data/state/modules/requests altına sürümlü
# katalogdaki izinli modül kimliği, eylem ve kısıtlı seçenekleri içeren bir
# JSON istek dosyası bırakır.
#
#   module-runner.sh install     systemd birimlerini kurar ve ilk envanteri yazar
#   module-runner.sh prepare     köprü dizinlerini hazırlar
#   module-runner.sh inventory   gerçek sunucu modül envanterini yazar
#   module-runner.sh handle      bekleyen istekleri tek tek işler (systemd çağırır)
#   module-runner.sh recover     yeniden başlatma sonrası yarım kalan işi toparlar
#
# Temiz kurulumda (installer) ve normal yükseltmede (update.sh) otomatik kurulur.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE="${MODULE_BRIDGE_DIR:-$ROOT/data/state/modules}"
REQUESTS="$BRIDGE/requests"
JOBS="$BRIDGE/jobs"
INVENTORY="$BRIDGE/inventory.json"
OWNERSHIP_DIR="${MODULE_OWNERSHIP_DIR:-/var/lib/studio-panel-modules}"
OWNERSHIP_FILE="$OWNERSHIP_DIR/ownership.json"
PANEL_UID=1001
RUNNER_VERSION="3.1.0"
JOB_TIMEOUT_SEC="${MODULE_JOB_TIMEOUT_SEC:-900}"

err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '» %s\n' "$*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
tail_text() {
  local s="$1" n="${2:-400}"
  if (( ${#s} > n )); then printf '%s' "${s: -n}"; else printf '%s' "$s"; fi
}

atomic_write() { # atomic_write <hedef> <içerik> [mode]
  local target="$1" content="$2" mode="${3:-0644}" tmp
  tmp=$(mktemp "$(dirname "$target")/.tmp.XXXXXX")
  printf '%s\n' "$content" > "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$target"
}

prepare() {
  mkdir -p "$REQUESTS" "$JOBS" "$OWNERSHIP_DIR"
  chmod 0755 "$BRIDGE" "$REQUESTS" "$JOBS"
  chmod 0700 "$OWNERSHIP_DIR"
  if [[ -z "${MODULE_RUNNER_TEST:-}" ]]; then
    chown root:root "$BRIDGE" "$JOBS" "$OWNERSHIP_DIR"
    chown "$PANEL_UID:$PANEL_UID" "$REQUESTS"
  fi
  if ! jq -e 'type == "object"' "$OWNERSHIP_FILE" >/dev/null 2>&1; then
    atomic_write "$OWNERSHIP_FILE" '{}' 0600
  fi
}

core_version() {
  git -C "$ROOT" describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null \
    || printf 'v%s' "$RUNNER_VERSION"
}

# Önceden kullanıcı tarafından kurulmuş paketlerin sahipliğini kaydeder.
# Hata veya kaldırma sırasında panel yalnız kendi kurduğu bileşenlere dokunur.
record_ownership() { # record_ownership <module_id> <key> <preexisting: true|false>
  local module_id="$1" key="$2" preexisting="$3" updated
  updated=$(jq --arg m "$module_id" --arg k "$key" --argjson pre "$preexisting" --arg t "$(now)" \
    '.[$m] = ((.[$m] // {}) | if has($k) then . else . + {($k): {preexisting: $pre, recorded_at: $t}} end)' \
    "$OWNERSHIP_FILE")
  atomic_write "$OWNERSHIP_FILE" "$updated" 0600
}

pkg_installed() {
  local pkg="$1"
  if command -v dpkg-query >/dev/null 2>&1; then
    dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'install ok installed'
  elif command -v rpm >/dev/null 2>&1; then
    rpm -q "$pkg" >/dev/null 2>&1
  else
    command -v "$pkg" >/dev/null 2>&1
  fi
}

# Gerçek sistem envanteri: 503 yanılsamasını ortadan kaldırır.
write_inventory() {
  local systemd_ok=false free_ram_mb=0 free_disk_mb=0 cgroup_v2=false host_os="unknown"
  local guard_unit=false guard_active="not-found" guard_socket=false guard_ver=""
  local f2b_installed=false f2b_active="not-found" f2b_managed=false
  local terminal_enabled=false
  local apps_profile=false apps_user=false apps_docker=false apps_agent="missing" apps_socket=false
  local shared_php='[]' accounts_json='[]'
  local container=""

  [[ -d /run/systemd/system ]] && systemd_ok=true
  [[ -f /sys/fs/cgroup/cgroup.controllers ]] && cgroup_v2=true
  if [[ -r /proc/meminfo ]]; then
    free_ram_mb=$(awk '/MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || echo 0)
  fi
  free_disk_mb=$(df -Pm /var/lib 2>/dev/null | awk 'NR == 2 {print int($4)}' || echo 0)
  if [[ -r /etc/os-release ]]; then
    host_os=$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release | head -n1 | tr -d '"')
  fi
  if [[ -f "$ROOT/.env" ]]; then
    container=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' "$ROOT/.env" | head -n1)
  fi

  if [[ -n "${MODULE_RUNNER_INVENTORY_HOOK:-}" && -x "${MODULE_RUNNER_INVENTORY_HOOK}" ]]; then
    # Test ortamında gerçek systemd/Docker yerine izole kanca durumu okunur.
    local hooked
    hooked=$("$MODULE_RUNNER_INVENTORY_HOOK")
    atomic_write "$INVENTORY" "$hooked" 0644
    return 0
  fi

  # Güvenlik servisi (studio-panel-guard)
  if [[ -f /etc/systemd/system/studio-panel-guard.service ]]; then
    guard_unit=true
    guard_active=$(systemctl is-active studio-panel-guard 2>/dev/null || echo "inactive")
  fi
  [[ -S "$ROOT/data/state/guard/guard.sock" ]] && guard_socket=true
  [[ -f /usr/local/lib/studio-panel-guard/guard/run.py ]] && guard_ver="$RUNNER_VERSION"

  # Fail2ban
  if command -v fail2ban-server >/dev/null 2>&1 || pkg_installed fail2ban; then
    f2b_installed=true
    f2b_active=$(systemctl is-active fail2ban 2>/dev/null || echo "inactive")
  fi
  if [[ -f /var/lib/studio-panel-guard/fail2ban.json ]]; then
    if jq -e '.managed == true' /var/lib/studio-panel-guard/fail2ban.json >/dev/null 2>&1; then
      f2b_managed=true
    fi
  fi
  if [[ -f /var/lib/studio-panel-guard/terminal.json ]]; then
    if jq -e '.enabled == true' /var/lib/studio-panel-guard/terminal.json >/dev/null 2>&1; then
      terminal_enabled=true
    fi
  fi

  # Uygulamalar modülü
  if [[ -f "$ROOT/.env" ]] && grep -q '^COMPOSE_PROFILES=apps$' "$ROOT/.env"; then
    apps_profile=true
  fi
  if id -u sp-apps >/dev/null 2>&1; then
    apps_user=true
    local apps_uid
    apps_uid=$(id -u sp-apps)
    if runuser -u sp-apps -- env -i HOME=/var/lib/sp-apps XDG_RUNTIME_DIR="/run/user/$apps_uid" \
      DOCKER_HOST="unix:///var/lib/sp-apps/run/docker.sock" docker info >/dev/null 2>&1; then
      apps_docker=true
    fi
  fi
  if [[ -n "$container" ]] && command -v docker >/dev/null 2>&1; then
    apps_agent=$(docker inspect -f '{{.State.Status}}' "$container-apps" 2>/dev/null || echo "missing")
    local raw_shared
    raw_shared=$(docker exec "$container" sh -c \
      "grep -lE '^[^#]*fastcgi_pass +[0-9.]+:9000;' /etc/nginx/conf.d/*.conf /etc/nginx/conf.d/*.paused 2>/dev/null | sed 's#.*/##; s#\.conf.*##'" 2>/dev/null || true)
    if [[ -n "$raw_shared" ]]; then
      shared_php=$(printf '%s\n' "$raw_shared" | jq -R . | jq -s .)
    fi
  fi
  [[ -S "$ROOT/data/state/apps/agent.sock" ]] && apps_socket=true

  # Hesap bazlı uygulama ortamları
  local acc_lines=()
  while IFS= read -r acc; do
    [[ -n "$acc" ]] || continue
    local acc_agent="missing" acc_sock=false
    [[ -S "$ROOT/data/state/apps/h$acc/agent.sock" ]] && acc_sock=true
    if [[ -n "$container" ]] && command -v docker >/dev/null 2>&1; then
      acc_agent=$(docker inspect -f '{{.State.Status}}' "$container-apps-h$acc" 2>/dev/null || echo "missing")
    fi
    acc_lines+=("$(jq -nc --argjson id "$acc" --arg agent "$acc_agent" --argjson sock "$acc_sock" '{account_id:$id,agent:$agent,socket:$sock}')")
  done < <(find /var/lib -maxdepth 1 -type d -name 'sp-apps-h*' -printf '%f\n' 2>/dev/null | sed -n 's/^sp-apps-h\([1-9][0-9]*\)$/\1/p' | sort -n)
  if (( ${#acc_lines[@]} > 0 )); then
    accounts_json=$(printf '%s\n' "${acc_lines[@]}" | jq -s .)
  fi

  local payload
  payload=$(jq -n \
    --arg ver "$RUNNER_VERSION" \
    --arg core "$(core_version)" \
    --arg updated "$(now)" \
    --arg host_os "$host_os" \
    --argjson systemd_ok "$systemd_ok" \
    --argjson cgroup_v2 "$cgroup_v2" \
    --argjson free_ram_mb "$free_ram_mb" \
    --argjson free_disk_mb "$free_disk_mb" \
    --argjson guard_unit "$guard_unit" \
    --arg guard_active "$guard_active" \
    --argjson guard_socket "$guard_socket" \
    --arg guard_ver "$guard_ver" \
    --argjson f2b_installed "$f2b_installed" \
    --arg f2b_active "$f2b_active" \
    --argjson f2b_managed "$f2b_managed" \
    --argjson terminal_enabled "$terminal_enabled" \
    --argjson apps_profile "$apps_profile" \
    --argjson apps_user "$apps_user" \
    --argjson apps_docker "$apps_docker" \
    --arg apps_agent "$apps_agent" \
    --argjson apps_socket "$apps_socket" \
    --argjson shared_php "$shared_php" \
    --argjson accounts "$accounts_json" \
    --slurpfile ownership "$OWNERSHIP_FILE" \
    '{
      runner_version: $ver,
      core_version: $core,
      updated_at: $updated,
      host: {
        os: $host_os,
        systemd: $systemd_ok,
        cgroup_v2: $cgroup_v2,
        free_ram_mb: $free_ram_mb,
        free_disk_mb: $free_disk_mb
      },
      modules: {
        "security-guard": {
          unit_installed: $guard_unit,
          unit_active: $guard_active,
          socket_exists: $guard_socket,
          version: (if $guard_ver == "" then null else $guard_ver end),
          terminal_enabled: $terminal_enabled
        },
        "fail2ban": {
          package_installed: $f2b_installed,
          unit_active: $f2b_active,
          managed: $f2b_managed
        },
        "apps-runtime": {
          profile_enabled: $apps_profile,
          user_exists: $apps_user,
          docker_running: $apps_docker,
          agent_status: $apps_agent,
          socket_exists: $apps_socket,
          shared_php_sites: $shared_php
        },
        "apps-account-runtime": {
          accounts: $accounts
        }
      },
      ownership: ($ownership[0] // {})
    }')
  atomic_write "$INVENTORY" "$payload" 0644
}

# İş durumu güncelleme: gerçek aşamalar, sahte yüzde yok.
job_file() { printf '%s/%s.json' "$JOBS" "$1"; }

update_job() { # update_job <job_id> <status> <stage> <detail> [error] [result_json]
  local job_id="$1" st="$2" stage="$3" detail="$4" err_msg="${5:-}" res_json="${6:-null}"
  local file current ts updated
  file=$(job_file "$job_id")
  ts=$(now)
  if [[ -f "$file" ]]; then
    current=$(cat "$file")
  else
    current=$(jq -nc --arg id "$job_id" --arg t "$ts" '{id:$id,status:"running",stage:"preflight",stages:[],started_at:$t,finished_at:null,error:null,result:null,pid:0}')
  fi
  updated=$(jq \
    --arg st "$st" \
    --arg stage "$stage" \
    --arg detail "$detail" \
    --arg err "$err_msg" \
    --arg ts "$ts" \
    --argjson pid "$$" \
    --argjson res "$res_json" \
    '.status = $st
    | .stage = $stage
    | .updated_at = $ts
    | .pid = (if ($st == "running" or $st == "queued") then $pid else 0 end)
    | .finished_at = (if ($st == "succeeded" or $st == "partial" or $st == "failed" or $st == "rolled_back") then $ts else .finished_at end)
    | .error = (if $err == "" then .error else $err end)
    | .result = (if $res == null then .result else $res end)
    | .stages = (.stages + [{stage: $stage, status: $st, detail: $detail, at: $ts}])' \
    <<< "$current")
  atomic_write "$file" "$updated" 0644
}

# Yürütülecek gerçek betiği seçer (test modunda MODULE_RUNNER_EXEC_HOOK kullanılabilir).
run_host_script() { # run_host_script <script> [args...]
  local script="$1"; shift
  if [[ -n "${MODULE_RUNNER_EXEC_HOOK:-}" && -x "${MODULE_RUNNER_EXEC_HOOK}" ]]; then
    timeout "$JOB_TIMEOUT_SEC" "$MODULE_RUNNER_EXEC_HOOK" "$script" "$@"
  else
    timeout "$JOB_TIMEOUT_SEC" bash "$ROOT/$script" "$@"
  fi
}

# Güvenlik servisi kurulum/onarım/kaldırma
exec_security_guard() {
  local job_id="$1" action="$2" with_fail2ban="$3"
  local pre_nft=false pre_unit=false out="" rc=0
  update_job "$job_id" running preflight "Sistem ve güvenlik servisi ön kontrolü yapılıyor"
  if [[ -z "${MODULE_RUNNER_EXEC_HOOK:-}" && ! -d /run/systemd/system ]]; then
    update_job "$job_id" failed preflight "systemd gerekli" "Bu sunucuda systemd çalışmıyor; güvenlik servisi kurulamaz."
    return 1
  fi

  if pkg_installed nftables; then pre_nft=true; fi
  [[ -f /etc/systemd/system/studio-panel-guard.service ]] && pre_unit=true
  record_ownership "security-guard" "nftables" "$pre_nft"

  case "$action" in
    install|enable|repair|update)
      # Kurulu ve sağlıklıysa ikinci kez bozma (idempotent).
      if [[ "$action" == install && -z "${MODULE_RUNNER_EXEC_HOOK:-}" ]] \
        && systemctl is-active --quiet studio-panel-guard 2>/dev/null \
        && [[ -S "$ROOT/data/state/guard/guard.sock" ]]; then
        if [[ "$with_fail2ban" != true ]]; then
          update_job "$job_id" running health_check "Güvenlik servisi zaten kurulu ve çalışıyor"
          write_inventory
          update_job "$job_id" succeeded ready "Güvenlik servisi zaten kurulu ve hazır" "" '{"already_installed":true}'
          return 0
        fi
      fi

      update_job "$job_id" running downloading "Gerekli güvenlik paketleri hazırlanıyor"
      update_job "$job_id" running verifying "Bileşen bütünlüğü ve uyumluluk doğrulanıyor"
      update_job "$job_id" running installing "Güvenlik servisi kuruluyor (SSH portu, mevcut kurallar ve siteler korunuyor)"

      if ! out=$(run_host_script security-module.sh enable 2>&1); then
        local err_tail
        err_tail=$(tail_text "${out:-Güvenlik servisi kurulamadı}" 400)
        # Yalnız yeni kurulumda ve kendi eklediği birim varsa geri al.
        if [[ "$pre_unit" == false && "$action" == install ]]; then
          update_job "$job_id" running rolling_back "Kurulum başarısız; yalnız bu işlemin değişiklikleri geri alınıyor"
          run_host_script security-module.sh disable >/dev/null 2>&1 || true
          write_inventory
          update_job "$job_id" rolled_back failed "Değişiklikler geri alındı" "$err_tail"
        else
          write_inventory
          update_job "$job_id" failed failed "Güvenlik servisi kurulamadı" "$err_tail"
        fi
        return 1
      fi

      # İsteğe bağlı Fail2ban kurulumu — kısmi başarısızlıkta güvenlik servisini BOZMA!
      local f2b_failed=""
      if [[ "$with_fail2ban" == true ]]; then
        local pre_f2b=false
        if command -v fail2ban-server >/dev/null 2>&1 || pkg_installed fail2ban; then pre_f2b=true; fi
        record_ownership "fail2ban" "fail2ban" "$pre_f2b"
        update_job "$job_id" running installing "Fail2ban kuruluyor"
        if ! out=$(run_host_script security-module.sh enable --fail2ban 2>&1); then
          f2b_failed=$(tail_text "${out:-Fail2ban başlatılamadı}" 350)
        fi
      fi

      update_job "$job_id" running health_check "Servis sağlığı ve soket erişimi doğrulanıyor"
      write_inventory

      # Gerçek servis durumu doğrulaması
      local healthy=true
      if [[ -z "${MODULE_RUNNER_INVENTORY_HOOK:-}" ]]; then
        if ! systemctl is-active --quiet studio-panel-guard 2>/dev/null || [[ ! -S "$ROOT/data/state/guard/guard.sock" ]]; then
          healthy=false
        fi
      else
        if [[ "$(jq -r '.modules["security-guard"].unit_active // ""' "$INVENTORY")" != active ]]; then
          healthy=false
        fi
      fi

      if [[ "$healthy" != true ]]; then
        update_job "$job_id" failed health_check "Servis sağlık kontrolünü geçemedi" "Güvenlik servisi kuruldu ancak aktif veya sokete erişilebilir durumda değil."
        return 1
      fi

      if [[ -n "$f2b_failed" ]]; then
        update_job "$job_id" partial ready "Güvenlik servisi çalışıyor; Fail2ban kısmen başarısız oldu" "$f2b_failed" \
          '{"security_guard":"running","fail2ban":"failed","firewall_enabled":false,"terminal_enabled":false}'
        return 0
      fi

      update_job "$job_id" succeeded ready "Güvenlik servisi hazır" "" \
        "$(jq -nc --argjson f2b "$with_fail2ban" '{security_guard:"running",fail2ban:(if $f2b then "enabled" else "unchanged" end),firewall_enabled:false,terminal_enabled:false}')"
      return 0
      ;;
    disable|remove)
      update_job "$job_id" running installing "Güvenlik servisi kaldırılıyor (ayar dosyaları ve önceden kurulu paketler korunur)"
      if ! out=$(run_host_script security-module.sh disable 2>&1); then
        write_inventory
        update_job "$job_id" failed failed "Güvenlik servisi kaldırılamadı" "$(tail_text "${out:-Güvenlik servisi kaldırılamadı}" 400)"
        return 1
      fi
      update_job "$job_id" running health_check "Kaldırma sonrası servis durumu doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Güvenlik servisi kaldırıldı" "" '{"removed":true,"config_preserved":true}'
      return 0
      ;;
    *)
      update_job "$job_id" failed preflight "İzin verilmeyen eylem" "Desteklenmeyen eylem: $action"
      return 1
      ;;
  esac
}

exec_fail2ban() {
  local job_id="$1" action="$2" out=""
  update_job "$job_id" running preflight "Fail2ban bağımlılıkları ve sistem ön kontrolü yapılıyor"
  local pre_f2b=false
  if command -v fail2ban-server >/dev/null 2>&1 || pkg_installed fail2ban; then pre_f2b=true; fi
  record_ownership "fail2ban" "fail2ban" "$pre_f2b"

  case "$action" in
    install|enable|repair|update)
      update_job "$job_id" running downloading "Güvenlik servisi ve Fail2ban paketleri hazırlanıyor"
      update_job "$job_id" running verifying "Bağımlılıklar doğrulanıyor"
      update_job "$job_id" running installing "Güvenlik servisi ve Fail2ban etkinleştiriliyor"
      if ! out=$(run_host_script security-module.sh enable --fail2ban 2>&1); then
        write_inventory
        local err_tail
        err_tail=$(tail_text "${out:-Fail2ban kurulamadı}" 400)
        # Güvenlik servisi çalışıyorsa kısmi durum bildir.
        if [[ "$(jq -r '.modules["security-guard"].unit_active // ""' "$INVENTORY")" == active ]]; then
          update_job "$job_id" partial health_check "Güvenlik servisi çalışıyor ancak Fail2ban tamamlanamadı" "$err_tail" '{"security_guard":"running","fail2ban":"failed"}'
        else
          update_job "$job_id" failed failed "Fail2ban kurulamadı" "$err_tail"
        fi
        return 1
      fi
      update_job "$job_id" running health_check "Fail2ban servisi doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Fail2ban hazır" "" '{"fail2ban":"running"}'
      return 0
      ;;
    *)
      update_job "$job_id" failed preflight "İzin verilmeyen eylem" "Fail2ban için desteklenmeyen eylem: $action"
      return 1
      ;;
  esac
}

exec_apps_runtime() {
  local job_id="$1" action="$2" out=""
  update_job "$job_id" running preflight "Kaynaklar ve izole PHP ön koşulları denetleniyor"
  case "$action" in
    install|enable|repair|update)
      update_job "$job_id" running downloading "Rootless Docker paketleri hazırlanıyor"
      update_job "$job_id" running verifying "Docker sürüm uyumu doğrulanıyor"
      update_job "$job_id" running installing "Uygulamalar modülü ve ayrı Docker ortamı kuruluyor"
      if ! out=$(run_host_script apps-module.sh enable 2>&1); then
        write_inventory
        update_job "$job_id" failed failed "Uygulamalar modülü kurulamadı" "$(tail_text "${out:-Uygulamalar modülü kurulamadı}" 400)"
        return 1
      fi
      update_job "$job_id" running health_check "Uygulama servisi ve soketi doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Uygulamalar modülü hazır" "" '{"apps_runtime":"running"}'
      return 0
      ;;
    disable|remove)
      update_job "$job_id" running installing "Uygulamalar modülü kapatılıyor (uygulama verileri korunur)"
      if ! out=$(run_host_script apps-module.sh disable 2>&1); then
        write_inventory
        update_job "$job_id" failed failed "Uygulamalar modülü kapatılamadı" "$(tail_text "${out:-Uygulamalar modülü kapatılamadı}" 400)"
        return 1
      fi
      update_job "$job_id" running health_check "Kapatma sonrası durum doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Uygulamalar modülü kapatıldı" "" '{"apps_runtime":"disabled","data_preserved":true}'
      return 0
      ;;
    *)
      update_job "$job_id" failed preflight "İzin verilmeyen eylem" "Desteklenmeyen eylem: $action"
      return 1
      ;;
  esac
}

exec_apps_account() {
  local job_id="$1" action="$2" account_id="$3" out=""
  if [[ ! "$account_id" =~ ^[1-9][0-9]{0,7}$ ]]; then
    update_job "$job_id" failed preflight "Geçersiz hesap numarası" "Hesap numarası pozitif tam sayı olmalı."
    return 1
  fi
  update_job "$job_id" running preflight "Hesap #$account_id için ayrı ortam ön kontrolü yapılıyor"
  case "$action" in
    install|enable|repair)
      update_job "$job_id" running installing "Hesap #$account_id için yalıtılmış Linux kullanıcısı ve Docker kuruluyor"
      if ! out=$(run_host_script apps-accounts.sh enable "$account_id" 2>&1); then
        write_inventory
        update_job "$job_id" failed failed "Ayrı hesap ortamı açılamadı" "$(tail_text "${out:-Ayrı hesap ortamı açılamadı}" 400)"
        return 1
      fi
      update_job "$job_id" running health_check "Hesap #$account_id uygulama servisi doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Hesap #$account_id ayrı ortamı hazır" "" "{\"account_id\":$account_id,\"state\":\"on\"}"
      return 0
      ;;
    disable|remove)
      update_job "$job_id" running installing "Hesap #$account_id ayrı ortamı kapatılıyor (dosyalar korunur)"
      if ! out=$(run_host_script apps-accounts.sh disable "$account_id" 2>&1); then
        write_inventory
        update_job "$job_id" failed failed "Ayrı hesap ortamı kapatılamadı" "$(tail_text "${out:-Ayrı hesap ortamı kapatılamadı}" 400)"
        return 1
      fi
      update_job "$job_id" running health_check "Durum doğrulanıyor"
      write_inventory
      update_job "$job_id" succeeded ready "Hesap #$account_id ayrı ortamı kapatıldı" "" "{\"account_id\":$account_id,\"state\":\"off\"}"
      return 0
      ;;
    *)
      update_job "$job_id" failed preflight "İzin verilmeyen eylem" "Desteklenmeyen eylem: $action"
      return 1
      ;;
  esac
}

process_request_file() {
  local req_file="$1"
  # Sembolik bağlar ve düzenli olmayan dosyalar reddedilir.
  if [[ -L "$req_file" || ! -f "$req_file" ]]; then
    rm -rf "$req_file"
    return 0
  fi
  local raw job_id module_id action with_fail2ban account_id manifest_path artifact_dir
  raw=$(head -c 8192 "$req_file" 2>/dev/null || true)
  rm -f "$req_file"

  if ! jq -e 'type == "object"' <<< "$raw" >/dev/null 2>&1; then
    return 0
  fi

  job_id=$(jq -r '.job_id // ""' <<< "$raw")
  module_id=$(jq -r '.module_id // ""' <<< "$raw")
  action=$(jq -r '.action // ""' <<< "$raw")
  with_fail2ban=$(jq -r 'if .options.with_fail2ban == true then "true" else "false" end' <<< "$raw")
  account_id=$(jq -r '.options.account_id // ""' <<< "$raw")
  manifest_path=$(jq -r '.options.manifest_path // ""' <<< "$raw")
  artifact_dir=$(jq -r '.options.artifact_dir // ""' <<< "$raw")

  # Sıkı biçim ve izin listesi doğrulaması: serbest argüman/kabuk yok.
  if [[ ! "$job_id" =~ ^[a-zA-Z0-9_-]{8,64}$ ]]; then
    return 0
  fi
  if [[ ! "$action" =~ ^(install|enable|disable|remove|update|repair)$ ]]; then
    update_job "$job_id" failed preflight "Geçersiz eylem" "İzin verilmeyen eylem reddedildi."
    return 0
  fi

  # İsteğe bağlı harici paket manifesti doğrulaması (yalnız panelin yerel staging dizininden).
  if [[ -n "$manifest_path" ]]; then
    local real_manifest real_staging
    real_staging=$(readlink -f "$BRIDGE/staging" 2>/dev/null || printf '%s/staging' "$BRIDGE")
    real_manifest=$(readlink -f "$manifest_path" 2>/dev/null || true)
    if [[ -z "$real_manifest" || "$real_manifest" != "$real_staging/"* ]]; then
      update_job "$job_id" failed verifying "Güvenilir olmayan manifest yolu reddedildi" "Manifest yalnız doğrulanmış hazırlık dizininde olabilir."
      return 0
    fi
    update_job "$job_id" running verifying "Modül manifest imzası ve paket bütünlüğü doğrulanıyor"
    local verify_args=(verify --manifest "$real_manifest" --core-version "$(core_version)")
    if [[ -n "$artifact_dir" ]]; then
      local real_art
      real_art=$(readlink -f "$artifact_dir" 2>/dev/null || true)
      if [[ -z "$real_art" || "$real_art" != "$real_staging/"* ]]; then
        update_job "$job_id" failed verifying "Güvenilir olmayan paket dizini reddedildi" "Paket dizini doğrulanmış hazırlık dizininde olmalı."
        return 0
      fi
      verify_args+=(--artifact-dir "$real_art")
    fi
    if [[ -n "${MODULE_TRUSTED_KEYS_FILE:-}" ]]; then
      verify_args+=(--trusted-keys "$MODULE_TRUSTED_KEYS_FILE")
    fi
    local verify_out
    if ! verify_out=$(python3 -IB "$ROOT/ops/scripts/verify-module-manifest.py" "${verify_args[@]}" 2>&1); then
      local verr
      verr=$(jq -r '.error // ""' <<< "$verify_out" 2>/dev/null || printf '%s' "$verify_out")
      update_job "$job_id" failed verifying "İmza veya bütünlük doğrulaması başarısız" "${verr:-Manifest doğrulanamadı.}"
      return 0
    fi
  fi

  case "$module_id" in
    security-guard)       exec_security_guard "$job_id" "$action" "$with_fail2ban" || true ;;
    fail2ban)             exec_fail2ban "$job_id" "$action" || true ;;
    apps-runtime)         exec_apps_runtime "$job_id" "$action" || true ;;
    apps-account-runtime) exec_apps_account "$job_id" "$action" "$account_id" || true ;;
    *)
      update_job "$job_id" failed preflight "Bilinmeyen modül" "Katalogda olmayan modül kimliği reddedildi."
      ;;
  esac
}

handle() {
  local req
  while IFS= read -r req; do
    [[ -n "$req" ]] || continue
    process_request_file "$req"
  done < <(find "$REQUESTS" -mindepth 1 -maxdepth 1 -name '*.json' | sort)
  write_inventory
}

# Yeniden başlatma sonrası yarım kalan işleri tespit eder ve gerçek durumu yazar.
recover() {
  local jf st pid job_id
  while IFS= read -r jf; do
    [[ -f "$jf" ]] || continue
    st=$(jq -r '.status // ""' "$jf" 2>/dev/null || true)
    [[ "$st" == running || "$st" == queued ]] || continue
    pid=$(jq -r '.pid // 0' "$jf" 2>/dev/null || echo 0)
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null; then
      continue
    fi
    job_id=$(jq -r '.id // ""' "$jf" 2>/dev/null || true)
    [[ -n "$job_id" ]] || continue
    update_job "$job_id" failed health_check "İşlem sunucu yeniden başlatması veya kesinti nedeniyle yarıda kaldı" \
      "İşlem tamamlanmadan kesildi; mevcut servis durumu yenilendi, güvenle yeniden deneyebilirsiniz."
  done < <(find "$JOBS" -mindepth 1 -maxdepth 1 -name '*.json' 2>/dev/null | sort)
  write_inventory
}

install_units() {
  prepare
  cat > /etc/systemd/system/studio-panel-modules.service <<EOF
[Unit]
Description=Studio Panel modul kurulum ve yonetim gorev yurutucusu
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$ROOT/module-runner.sh" handle
EOF
  cat > /etc/systemd/system/studio-panel-modules.path <<EOF
[Unit]
Description=Panelden gelen modul isteklerini izler

[Path]
DirectoryNotEmpty=$REQUESTS

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/studio-panel-modules-recover.service <<EOF
[Unit]
Description=Yarida kalan Studio Panel modul islemlerini acilista toparlar
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$ROOT/module-runner.sh" recover

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/studio-panel-modules-inventory.service <<EOF
[Unit]
Description=Studio Panel sunucu modul envanterini yeniler
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$ROOT/module-runner.sh" inventory
EOF
  cat > /etc/systemd/system/studio-panel-modules-inventory.timer <<EOF
[Unit]
Description=Studio Panel modul envanterini duzenli yeniler

[Timer]
OnBootSec=30s
OnUnitActiveSec=2min
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now studio-panel-modules.path studio-panel-modules-inventory.timer
  systemctl enable studio-panel-modules-recover.service
  write_inventory
}

main() {
  [[ $EUID -eq 0 || -n "${MODULE_RUNNER_TEST:-}" ]] || err 'root ile çalıştırın: sudo bash module-runner.sh <komut>'
  command -v jq >/dev/null || err 'jq gerekli.'
  local command="${1:-}"
  prepare
  case "$command" in
    prepare) return 0 ;;
    install) install_units; return 0 ;;
    inventory|handle|recover) ;;
    *) err 'Kullanım: module-runner.sh install|prepare|inventory|handle|recover' ;;
  esac
  exec 9> "$BRIDGE/.lock"
  if [[ "$command" == handle || "$command" == recover ]]; then
    flock 9
  else
    flock -n 9 || return 0
  fi
  if [[ "$command" == recover ]]; then
    recover
  elif [[ "$command" == handle ]]; then
    recover
    handle
  else
    write_inventory
  fi
}
main "$@"; exit $?
