import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ManifestVerificationError,
  signManifestForTest,
  verifyModuleManifest,
} from "./module-manifest.js";
import { deriveActions, MODULE_BY_ID, MODULE_CATALOG } from "./modules.js";

/**
 * Modül Merkezi birim doğrulamaları:
 * - Ed25519 imzalı manifest ve SHA-256 paket bütünlüğü
 * - Geliştirme anahtarının üretimde reddi ve çekirdek sürüm uyumluluğu
 * - 9 modül durumu için izinli eylem kuralları
 * - Windows Hosting sıfır ayak izi katalog denetimi
 */
export async function runModulesSelfTest(): Promise<void> {
  // 1) Katalog bütünlüğü ve isteğe bağlı Windows Hosting kuralı (Linux ayak izi yok)
  assert.ok(MODULE_CATALOG.length >= 10, "Katalogda temel modüller bulunmalı");
  const win = MODULE_BY_ID.get("windows-hosting");
  assert.ok(win, "Windows Hosting katalogda olmalı");
  assert.equal(win.availability, "available", "v3.3.0'da Windows Hosting isteğe bağlı modül olarak kurulabilir olmalı");
  assert.equal(win.target, "remote-windows", "Windows Hosting Linux ana makinesine kurulmaz, yalnız uzak Windows Server hedefler");
  assert.equal(win.required_ram_mb, null, "Windows Hosting Linux ana makinesinde ek RAM tüketmemeli");
  assert.deepEqual(win.supported_actions, ["install", "remove"], "Windows Hosting isteğe bağlı kur/kaldır akışı sunmalı");

  const guard = MODULE_BY_ID.get("security-guard")!;
  assert.equal(deriveActions(guard, "not_installed", false).primary, "install");
  assert.equal(deriveActions(guard, "installed_stopped", false).primary, "enable");
  assert.equal(deriveActions(guard, "disconnected", false).primary, "repair");
  assert.ok(!deriveActions(guard, "disconnected", false).allowed.includes("install"), "Bağlantı hatasında otomatik yeniden kurulum olmamalı");
  assert.equal(deriveActions(guard, "insufficient_resources", false).primary, null);
  assert.equal(deriveActions(guard, "unauthorized", false).primary, null);
  assert.equal(deriveActions(guard, "version_incompatible", false).primary, null);

  // 2) Ed25519 manifest imzalama ve doğrulama
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sp-mod-test-"));
  try {
    const pkgBytes = Buffer.from("studio-panel-signed-module-bundle-v1", "utf8");
    const pkgName = "sample-module-1.0.0.tar.gz";
    await fs.writeFile(path.join(tmp, pkgName), pkgBytes);
    const sha = crypto.createHash("sha256").update(pkgBytes).digest("hex");

    const signed = signManifestForTest(
      {
        schema_version: 1,
        module_id: "sample-module",
        version: "1.0.0",
        min_core_version: "3.1.0",
        max_core_version: "3.9.9",
        target_platform: "linux-host",
        published_at: "2026-12-29T00:00:00Z",
        key_id: "test-key-1",
        artifacts: [{ filename: pkgName, sha256: sha, size_bytes: pkgBytes.length }],
      },
      privPem,
    );

    // Geçerli imza + bütünlük (test anahtarı açıkça izinliyken)
    const ok = await verifyModuleManifest(signed, {
      coreVersion: "v3.1.0",
      artifactDir: tmp,
      extraKeys: { "test-key-1": { publicKeyPem: pubPem, dev: true } },
      allowDevKeys: true,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.manifest.module_id, "sample-module");

    // Geliştirme anahtarı üretimde (allowDevKeys=false) reddedilmeli
    await assert.rejects(
      () =>
        verifyModuleManifest(signed, {
          coreVersion: "v3.1.0",
          artifactDir: tmp,
          extraKeys: { "test-key-1": { publicKeyPem: pubPem, dev: true } },
          allowDevKeys: false,
        }),
      (err: unknown) => err instanceof ManifestVerificationError && err.code === "dev_key_rejected",
    );

    // Eski çekirdekle uyumsuz modül engellenmeli
    await assert.rejects(
      () =>
        verifyModuleManifest(signed, {
          coreVersion: "v3.0.0",
          artifactDir: tmp,
          extraKeys: { "test-key-1": { publicKeyPem: pubPem, dev: false } },
        }),
      (err: unknown) => err instanceof ManifestVerificationError && err.code === "incompatible_core",
    );

    // İmzası bozulmuş manifest reddedilmeli
    const badSig = { ...signed, version: "1.0.1" };
    await assert.rejects(
      () =>
        verifyModuleManifest(badSig, {
          coreVersion: "v3.1.0",
          artifactDir: tmp,
          extraKeys: { "test-key-1": { publicKeyPem: pubPem, dev: false } },
        }),
      (err: unknown) => err instanceof ManifestVerificationError && err.code === "invalid_signature",
    );

    // Paket dosyası değiştirildiyse SHA-256 hatası vermeli
    await fs.writeFile(path.join(tmp, pkgName), Buffer.from("studio-panel-TAMPERED-module-bundle!", "utf8"));
    await assert.rejects(
      () =>
        verifyModuleManifest(signed, {
          coreVersion: "v3.1.0",
          artifactDir: tmp,
          extraKeys: { "test-key-1": { publicKeyPem: pubPem, dev: false } },
        }),
      (err: unknown) => err instanceof ManifestVerificationError && err.code === "corrupt_artifact",
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("modules-self-test.ts")) {
  runModulesSelfTest()
    .then(() => console.log("✓ modules-self-test geçti"))
    .catch((err) => {
      console.error("✗ modules-self-test başarısız:", err);
      process.exit(1);
    });
}
