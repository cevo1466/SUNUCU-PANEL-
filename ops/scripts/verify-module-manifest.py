#!/usr/bin/env python3
"""ops/scripts/verify-module-manifest.py

İmzalı modül manifestini ve indirilmiş paket bütünlüğünü doğrular.
- Ed25519 imzasını güvenilir üretim genel anahtarlarına karşı doğrular (OpenSSL CLI ile).
- Geliştirme anahtarları yalnız açıkça test modunda (STUDIO_ALLOW_DEV_MODULE_KEYS=1) kabul edilir.
- Çekirdek sürüm uyumluluğunu (min_core_version / max_core_version) denetler.
- Paket SHA-256 özetini ve bayt boyutunu doğrular.

Kullanım:
  verify-module-manifest.py verify --manifest <json> --core-version <vX.Y.Z> [--artifact-dir <dir>] [--trusted-keys <json>]
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# Üretimde güvenilen Ed25519 genel anahtarları (SPKI PEM, base64).
# İmzalama (özel) anahtarları ASLA depoya konmaz.
TRUSTED_PROD_PUBLIC_KEYS: dict[str, str] = {}

SEMVER = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_FILENAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def parse_semver(value: str) -> tuple[int, int, int]:
    match = SEMVER.match(str(value or "").strip())
    if not match:
        raise ValueError(f"Geçersiz sürüm biçimi: {value!r}")
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def canonical_payload(manifest: dict) -> bytes:
    body = {k: v for k, v in manifest.items() if k != "signature"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def verify_ed25519_openssl(public_key_pem: str, payload: bytes, signature_b64: str) -> bool:
    try:
        sig = base64.b64decode(signature_b64, validate=True)
    except Exception:
        return False
    if len(sig) != 64:
        return False
    with tempfile.TemporaryDirectory(prefix="sp-mod-sig-") as tmp:
        pub_path = Path(tmp) / "pub.pem"
        msg_path = Path(tmp) / "msg.bin"
        sig_path = Path(tmp) / "sig.bin"
        pub_path.write_text(public_key_pem, encoding="utf-8")
        msg_path.write_bytes(payload)
        sig_path.write_bytes(sig)
        done = subprocess.run(
            ["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", str(pub_path), "-rawin", "-in", str(msg_path), "-sigfile", str(sig_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=15,
            check=False,
        )
        return done.returncode == 0


def load_keys(extra_path: str | None) -> dict[str, tuple[str, bool]]:
    """key_id -> (pem, is_dev)"""
    keys: dict[str, tuple[str, bool]] = {k: (v, False) for k, v in TRUSTED_PROD_PUBLIC_KEYS.items()}
    if extra_path:
        allow_dev = os.environ.get("STUDIO_ALLOW_DEV_MODULE_KEYS") == "1"
        raw = json.loads(Path(extra_path).read_text(encoding="utf-8"))
        for key_id, entry in raw.items():
            if isinstance(entry, str):
                pem, is_dev = entry, True
            else:
                pem = str(entry.get("public_key_pem", ""))
                is_dev = bool(entry.get("dev", True))
            if is_dev and not allow_dev:
                continue
            keys[str(key_id)] = (pem, is_dev)
    return keys


def verify_manifest(manifest_path: Path, core_version: str, artifact_dir: Path | None, trusted_keys_path: str | None) -> dict:
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception as err:
        raise ValueError(f"Manifest JSON okunamadı: {err}") from err
    if not isinstance(manifest, dict):
        raise ValueError("Manifest nesne olmalı.")
    if manifest.get("schema_version") != 1:
        raise ValueError("Desteklenmeyen manifest şema sürümü.")

    module_id = str(manifest.get("module_id") or "")
    if not re.match(r"^[a-z0-9][a-z0-9-]{1,48}$", module_id):
        raise ValueError("Geçersiz modül kimliği.")

    version = parse_semver(manifest.get("version", ""))
    core = parse_semver(core_version)
    min_core = parse_semver(manifest.get("min_core_version", ""))
    if core < min_core:
        raise ValueError(f"Bu modül sürümü en az çekirdek {manifest['min_core_version']} gerektirir (mevcut: {core_version}).")
    if manifest.get("max_core_version"):
        max_core = parse_semver(manifest["max_core_version"])
        if core > max_core:
            raise ValueError(f"Bu modül sürümü en fazla çekirdek {manifest['max_core_version']} ile uyumludur (mevcut: {core_version}).")

    key_id = str(manifest.get("key_id") or "")
    signature = str(manifest.get("signature") or "")
    if not key_id or not signature:
        raise ValueError("Manifest imzası veya anahtar kimliği eksik.")

    keys = load_keys(trusted_keys_path)
    if key_id not in keys:
        raise ValueError(f"Güvenilir imzalama anahtarı bulunamadı: {key_id}")
    pem, is_dev = keys[key_id]
    if is_dev and os.environ.get("STUDIO_ALLOW_DEV_MODULE_KEYS") != "1":
        raise ValueError("Geliştirme imzalama anahtarı üretim ortamında kabul edilmez.")

    if not verify_ed25519_openssl(pem, canonical_payload(manifest), signature):
        raise ValueError("Manifest Ed25519 imzası geçersiz.")

    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, list) or len(artifacts) == 0:
        raise ValueError("Manifest içinde doğrulanacak paket bulunamadı.")

    verified_files = []
    for item in artifacts:
        if not isinstance(item, dict):
            raise ValueError("Geçersiz paket kaydı.")
        fname = str(item.get("filename") or "")
        expected_sha = str(item.get("sha256") or "").lower()
        expected_size = item.get("size_bytes")
        if not SAFE_FILENAME.match(fname):
            raise ValueError(f"Güvensiz paket dosya adı: {fname!r}")
        if not SHA256_RE.match(expected_sha):
            raise ValueError(f"Geçersiz SHA-256 özeti: {fname}")
        if not isinstance(expected_size, int) or expected_size <= 0:
            raise ValueError(f"Geçersiz paket boyutu: {fname}")
        if artifact_dir is not None:
            target = (artifact_dir / fname).resolve()
            if target.parent != artifact_dir.resolve() or not target.is_file() or target.is_symlink():
                raise ValueError(f"Doğrulanacak paket dosyası bulunamadı: {fname}")
            actual_size = target.stat().st_size
            if actual_size != expected_size:
                raise ValueError(f"Paket boyutu eşleşmiyor ({fname}): beklenen {expected_size}, gerçek {actual_size}")
            digest = hashlib.sha256()
            with target.open("rb") as fh:
                for chunk in iter(lambda: fh.read(65536), b""):
                    digest.update(chunk)
            if digest.hexdigest() != expected_sha:
                raise ValueError(f"Paket SHA-256 bütünlüğü bozuk: {fname}")
        verified_files.append({"filename": fname, "sha256": expected_sha, "size_bytes": expected_size})

    return {
        "ok": True,
        "module_id": module_id,
        "version": ".".join(map(str, version)),
        "key_id": key_id,
        "dev_key": is_dev,
        "artifacts": verified_files,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Studio Panel modül manifest doğrulayıcısı")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_ver = sub.add_parser("verify")
    p_ver.add_argument("--manifest", required=True)
    p_ver.add_argument("--core-version", required=True)
    p_ver.add_argument("--artifact-dir")
    p_ver.add_argument("--trusted-keys")
    args = parser.parse_args()

    try:
        result = verify_manifest(
            Path(args.manifest),
            args.core_version,
            Path(args.artifact_dir) if args.artifact_dir else None,
            args.trusted_keys,
        )
    except ValueError as err:
        print(json.dumps({"ok": False, "error": str(err)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
