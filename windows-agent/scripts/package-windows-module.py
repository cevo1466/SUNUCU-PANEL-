#!/usr/bin/env python3
"""
Studio Panel Windows Hosting isteğe bağlı dağıtım paketi ve imzalı manifest üreticisi.

Kurallar:
- Çekirdek Linux imajına gizlice taşınmaz; ayrı, sürümlü dağıtım paketi üretir.
- Gerçek üretim Ed25519 imzalama anahtarı (MODULE_SIGNING_PRIVATE_KEY) yoksa
  üretim imzalı manifest üretmeyi reddeder (--unsigned-preview yalnızca CI test doğrulaması içindir).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import pathlib
import sys
import zipfile


def sha256_file(path: pathlib.Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


def build_zip(source_dir: pathlib.Path, out_zip: pathlib.Path) -> None:
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for file in sorted(source_dir.rglob("*")):
            if file.is_file():
                zf.write(file, file.relative_to(source_dir).as_posix())


def sign_manifest(canonical_bytes: bytes, key_pem: str) -> str:
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import load_pem_private_key
    except ImportError as exc:
        raise RuntimeError("Ed25519 imzalama için python3-cryptography gereklidir.") from exc
    key = load_pem_private_key(key_pem.encode("utf-8"), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise RuntimeError("MODULE_SIGNING_PRIVATE_KEY geçerli bir Ed25519 özel anahtarı olmalıdır.")
    return base64.b64encode(key.sign(canonical_bytes)).decode("ascii")


def main() -> int:
    parser = argparse.ArgumentParser(description="Package Studio Panel Windows Hosting optional module")
    parser.add_argument("--version", required=True, help="Release version (e.g. 3.3.0)")
    parser.add_argument("--agent-dir", required=True, help="Published Windows agent directory")
    parser.add_argument("--installer-dir", required=True, help="Windows installer scripts directory")
    parser.add_argument("--out-dir", required=True, help="Output directory for zip + manifest")
    parser.add_argument("--base-url", required=True, help="Release download base URL")
    parser.add_argument("--key-id", default="prod-2026", help="Signing key ID")
    parser.add_argument("--unsigned-preview", action="store_true", help="Allow unsigned CI verification bundle (NEVER for production release)")
    args = parser.parse_args()

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ver = args.version.lstrip("v")

    agent_zip = out_dir / f"studio-panel-windows-agent-{ver}-win-x64.zip"
    installer_zip = out_dir / f"studio-panel-windows-installer-{ver}-win-x64.zip"
    build_zip(pathlib.Path(args.agent_dir), agent_zip)
    build_zip(pathlib.Path(args.installer_dir), installer_zip)

    agent_sha, agent_size = sha256_file(agent_zip)
    inst_sha, inst_size = sha256_file(installer_zip)

    base = args.base_url.rstrip("/")
    manifest = {
        "schema_version": 1,
        "module_id": "windows-hosting",
        "version": ver,
        "min_core_version": "3.3.0",
        "max_core_version": None,
        "packages": [
            {
                "filename": agent_zip.name,
                "url": f"{base}/{agent_zip.name}",
                "sha256": agent_sha,
                "size_bytes": agent_size,
            },
            {
                "filename": installer_zip.name,
                "url": f"{base}/{installer_zip.name}",
                "sha256": inst_sha,
                "size_bytes": inst_size,
            },
        ],
    }

    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    priv_key = os.environ.get("MODULE_SIGNING_PRIVATE_KEY", "").strip()
    if not priv_key:
        if not args.unsigned_preview:
            print("HATA: MODULE_SIGNING_PRIVATE_KEY tanımlı değil. Geliştirici/imzasız paket üretim sürümü olarak dağıtılamaz.", file=sys.stderr)
            return 2
        signed_doc = {**manifest, "key_id": "unsigned-ci-preview", "signature": None}
    else:
        sig = sign_manifest(canonical, priv_key)
        signed_doc = {**manifest, "key_id": args.key_id, "signature": sig}

    manifest_path = out_dir / "windows-hosting-manifest.json"
    manifest_path.write_text(json.dumps(signed_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Paketler hazırlandı: {agent_zip.name} ({agent_size} B), {installer_zip.name} ({inst_size} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
