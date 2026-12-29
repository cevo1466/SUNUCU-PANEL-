#!/usr/bin/env bash
# module-runner.sh ve verify-module-manifest.py davranış testi.
# Docker veya systemd gerektirmez; izole geçici dizinde çalışır, makineye dokunmaz.
set -Eeuo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { printf '✗ %s\n' "$*" >&2; exit 1; }
pass() { printf '✓ %s\n' "$*"; }

export MODULE_RUNNER_TEST=1
export MODULE_BRIDGE_DIR="$WORK/bridge"
export MODULE_OWNERSHIP_DIR="$WORK/ownership"
export MODULE_RUNNER_EXEC_HOOK="$WORK/exec-hook.sh"
export MODULE_RUNNER_INVENTORY_HOOK="$WORK/inv-hook.sh"

mkdir -p "$WORK/state"
printf 'inactive\n' > "$WORK/state/guard"
printf 'none\n' > "$WORK/state/f2b"
: > "$WORK/state/calls"

cat > "$MODULE_RUNNER_INVENTORY_HOOK" <<EOF
#!/usr/bin/env bash
g=\$(cat "$WORK/state/guard")
f=\$(cat "$WORK/state/f2b")
jq -n --arg g "\$g" --arg f "\$f" '{
  runner_version: "3.1.0",
  core_version: "v3.1.0",
  updated_at: "2026-12-29T00:00:00Z",
  host: { os: "Ubuntu 24.04", systemd: true, cgroup_v2: true, free_ram_mb: 2048, free_disk_mb: 20480 },
  modules: {
    "security-guard": { unit_installed: (\$g != "not-found"), unit_active: \$g, socket_exists: (\$g == "active"), version: "3.1.0", terminal_enabled: false },
    "fail2ban": { package_installed: (\$f != "none"), unit_active: \$f, managed: (\$f == "active") },
    "apps-runtime": { profile_enabled: false, user_exists: false, docker_running: false, agent_status: "missing", socket_exists: false, shared_php_sites: [] },
    "apps-account-runtime": { accounts: [] }
  }
}'
EOF
chmod +x "$MODULE_RUNNER_INVENTORY_HOOK"

cat > "$MODULE_RUNNER_EXEC_HOOK" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "$WORK/state/calls"
if [[ "\$1" == "security-module.sh" && "\$2" == "enable" && "\${3:-}" == "" ]]; then
  if [[ -f "$WORK/state/fail-guard" ]]; then echo "HATA: paket indirilemedi" >&2; exit 1; fi
  echo "active" > "$WORK/state/guard"
  exit 0
fi
if [[ "\$1" == "security-module.sh" && "\$2" == "enable" && "\${3:-}" == "--fail2ban" ]]; then
  if [[ -f "$WORK/state/fail-f2b" ]]; then echo "HATA: fail2ban baslatilamadi" >&2; exit 1; fi
  echo "active" > "$WORK/state/guard"
  echo "active" > "$WORK/state/f2b"
  exit 0
fi
if [[ "\$1" == "security-module.sh" && "\$2" == "disable" ]]; then
  echo "not-found" > "$WORK/state/guard"
  exit 0
fi
exit 0
EOF
chmod +x "$MODULE_RUNNER_EXEC_HOOK"

runner() { bash "$SOURCE/module-runner.sh" "$@"; }
enqueue() { printf '%s\n' "$2" > "$MODULE_BRIDGE_DIR/requests/$1.json"; }
job_field() { jq -r "$2" "$MODULE_BRIDGE_DIR/jobs/$1.json"; }

runner prepare
runner inventory
[[ "$(jq -r '.runner_version' "$MODULE_BRIDGE_DIR/inventory.json")" == "3.1.0" ]] || fail 'envanter yazılmadı'
pass 'envanter atomik olarak yazılıyor'

# 1) Temiz güvenlik servisi kurulumu (duvar ve terminal kapalı kalır)
enqueue job_guard_01 '{"job_id":"job_guard_01","module_id":"security-guard","action":"install","options":{}}'
runner handle
[[ "$(job_field job_guard_01 .status)" == "succeeded" ]] || fail "kurulum başarısız: $(cat "$MODULE_BRIDGE_DIR/jobs/job_guard_01.json")"
[[ "$(job_field job_guard_01 .result.firewall_enabled)" == "false" ]] || fail 'güvenlik duvarı otomatik açılmamalı'
[[ "$(job_field job_guard_01 .result.terminal_enabled)" == "false" ]] || fail 'web terminali otomatik açılmamalı'
[[ -f "$MODULE_OWNERSHIP_DIR/ownership.json" ]] || fail 'sahiplik kaydı yazılmadı'
pass 'güvenlik servisi kurulumu, gerçek sağlık doğrulaması ve sahiplik kaydı'

# 2) Kısmi Fail2ban başarısızlığı: güvenlik servisi çalışır durumda kalır, iş "partial" olur
touch "$WORK/state/fail-f2b"
enqueue job_partial_01 '{"job_id":"job_partial_01","module_id":"security-guard","action":"install","options":{"with_fail2ban":true}}'
runner handle
rm -f "$WORK/state/fail-f2b"
[[ "$(job_field job_partial_01 .status)" == "partial" ]] || fail "kısmi durum bekleniyordu: $(job_field job_partial_01 .status)"
[[ "$(job_field job_partial_01 .result.security_guard)" == "running" ]] || fail 'kısmi hatada güvenlik servisi çalışıyor görünmeli'
pass 'kısmi Fail2ban hatasında çalışan servisler doğru bildiriliyor'

# 3) Başarısız ilk kurulumda geri dönüş
echo "not-found" > "$WORK/state/guard"
touch "$WORK/state/fail-guard"
enqueue job_fail_01 '{"job_id":"job_fail_01","module_id":"security-guard","action":"install","options":{}}'
runner handle
rm -f "$WORK/state/fail-guard"
[[ "$(job_field job_fail_01 .status)" == "rolled_back" ]] || fail "geri dönüş bekleniyordu: $(job_field job_fail_01 .status)"
grep -q 'security-module.sh disable' "$WORK/state/calls" || fail 'geri dönüş betiği çağrılmadı'
pass 'kurulum hatasında yalnız işlemin kendi değişiklikleri geri alınıyor'

# 4) Bilinmeyen modül ve sembolik bağ isteği reddi
enqueue job_bad_01 '{"job_id":"job_bad_01","module_id":"../../bin/sh","action":"install","options":{}}'
secret="$WORK/secret"; echo "gizli" > "$secret"
ln -s "$secret" "$MODULE_BRIDGE_DIR/requests/symlink_req.json"
runner handle
[[ "$(job_field job_bad_01 .status)" == "failed" ]] || fail 'bilinmeyen modül reddedilmeli'
[[ -f "$secret" ]] || fail 'sembolik bağın hedefi silinmemeli'
[[ ! -L "$MODULE_BRIDGE_DIR/requests/symlink_req.json" ]] || fail 'sembolik bağ temizlenmedi'
pass 'bilinmeyen modül ve sembolik bağ istekleri reddediliyor'

# 5) Yeniden başlatma sonrası yarım kalan iş toparlama
cat > "$MODULE_BRIDGE_DIR/jobs/job_interrupted_01.json" <<'EOF'
{"id":"job_interrupted_01","status":"running","stage":"installing","stages":[],"pid":999999,"started_at":"2026-12-29T00:00:00Z","finished_at":null,"error":null,"result":null}
EOF
runner recover
[[ "$(job_field job_interrupted_01 .status)" == "failed" ]] || fail 'yarım kalan iş toparlanmadı'
pass 'yeniden başlatma sonrası yarım kalan iş güvenli biçimde toparlanıyor'

# 6) Ed25519 imzalı manifest doğrulaması (Python doğrulayıcısı)
mkdir -p "$WORK/sig" "$MODULE_BRIDGE_DIR/staging/pkg"
openssl genpkey -algorithm ed25519 -out "$WORK/sig/priv.pem" 2>/dev/null
openssl pkey -in "$WORK/sig/priv.pem" -pubout -out "$WORK/sig/pub.pem" 2>/dev/null
printf 'signed-bundle-content' > "$MODULE_BRIDGE_DIR/staging/pkg/bundle.tar.gz"
python3 - "$WORK/sig" "$MODULE_BRIDGE_DIR/staging/pkg" <<'PY'
import base64, hashlib, json, subprocess, sys
from pathlib import Path
sig_dir, pkg_dir = Path(sys.argv[1]), Path(sys.argv[2])
data = (pkg_dir / "bundle.tar.gz").read_bytes()
manifest = {
    "schema_version": 1,
    "module_id": "security-guard",
    "version": "3.1.0",
    "min_core_version": "3.1.0",
    "target_platform": "linux-host",
    "published_at": "2026-12-29T00:00:00Z",
    "key_id": "dev-ci-key",
    "artifacts": [{"filename": "bundle.tar.gz", "sha256": hashlib.sha256(data).hexdigest(), "size_bytes": len(data)}],
}
payload = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
(sig_dir / "payload.bin").write_bytes(payload)
subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", str(sig_dir / "priv.pem"), "-rawin", "-in", str(sig_dir / "payload.bin"), "-out", str(sig_dir / "payload.sig")], check=True)
manifest["signature"] = base64.b64encode((sig_dir / "payload.sig").read_bytes()).decode()
(pkg_dir / "manifest.json").write_text(json.dumps(manifest))
(sig_dir / "keys.json").write_text(json.dumps({"dev-ci-key": {"public_key_pem": (sig_dir / "pub.pem").read_text(), "dev": True}}))
PY

# Geliştirme anahtarı üretim modunda reddedilmeli
if python3 -IB "$SOURCE/ops/scripts/verify-module-manifest.py" verify --manifest "$MODULE_BRIDGE_DIR/staging/pkg/manifest.json" --core-version v3.1.0 --artifact-dir "$MODULE_BRIDGE_DIR/staging/pkg" --trusted-keys "$WORK/sig/keys.json" >/dev/null 2>&1; then
  fail 'geliştirme anahtarı üretim modunda kabul edildi'
fi
pass 'geliştirme imzalama anahtarı üretim modunda reddediliyor'

# Eski çekirdek sürümü reddedilmeli
if STUDIO_ALLOW_DEV_MODULE_KEYS=1 python3 -IB "$SOURCE/ops/scripts/verify-module-manifest.py" verify --manifest "$MODULE_BRIDGE_DIR/staging/pkg/manifest.json" --core-version v3.0.0 --artifact-dir "$MODULE_BRIDGE_DIR/staging/pkg" --trusted-keys "$WORK/sig/keys.json" >/dev/null 2>&1; then
  fail 'uyumsuz çekirdek sürümü kabul edildi'
fi
pass 'eski çekirdekle uyumsuz modül engelleniyor'

# Doğru çekirdek + test modunda geçmeli
STUDIO_ALLOW_DEV_MODULE_KEYS=1 python3 -IB "$SOURCE/ops/scripts/verify-module-manifest.py" verify --manifest "$MODULE_BRIDGE_DIR/staging/pkg/manifest.json" --core-version v3.1.0 --artifact-dir "$MODULE_BRIDGE_DIR/staging/pkg" --trusted-keys "$WORK/sig/keys.json" >/dev/null \
  || fail 'geçerli Ed25519 manifest doğrulanamadı'
pass 'geçerli Ed25519 imza ve SHA-256 bütünlüğü doğrulandı'

# Bozuk paket reddedilmeli
printf 'tampered-bundle-data!' > "$MODULE_BRIDGE_DIR/staging/pkg/bundle.tar.gz"
if STUDIO_ALLOW_DEV_MODULE_KEYS=1 python3 -IB "$SOURCE/ops/scripts/verify-module-manifest.py" verify --manifest "$MODULE_BRIDGE_DIR/staging/pkg/manifest.json" --core-version v3.1.0 --artifact-dir "$MODULE_BRIDGE_DIR/staging/pkg" --trusted-keys "$WORK/sig/keys.json" >/dev/null 2>&1; then
  fail 'bozuk paket kabul edildi'
fi
pass 'bozuk paket bütünlüğü reddediliyor'

echo 'module-runner testleri geçti'
