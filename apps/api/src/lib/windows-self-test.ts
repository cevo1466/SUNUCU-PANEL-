import assert from "node:assert/strict";
import { hashPairingCode, interpretIisFailure, MSSQL_EXPRESS_LIMITS } from "./windows.js";

/**
 * Windows Hosting Linux kontrol düzlemi birim testleri (simülasyon — gerçek Windows Server
 * doğrulaması ayrı olarak GitHub Actions `windows-2022` işinde koşar).
 */
export function runWindowsSelfTest(): void {
  // 1) Eşleştirme kodu özeti deterministik ve düz metin içermemeli
  const code = "spw_test_pairing_token_1234567890";
  const digest = hashPairingCode(code);
  assert.equal(digest.length, 64);
  assert.notEqual(digest, code);
  assert.equal(hashPairingCode(`  ${code}  `), digest);

  // 2) Resmî SQL Server Express sınırları (2022 = 10 GB, 2025 = 50 GB)
  assert.equal(MSSQL_EXPRESS_LIMITS["2022"].max_db_size_gb, 10);
  assert.equal(MSSQL_EXPRESS_LIMITS["2025"].max_db_size_gb, 50);
  assert.equal(MSSQL_EXPRESS_LIMITS["2022"].max_buffer_pool_mb, 1410);

  // 3) IIS hata teşhisi: yanıt kodu tek başına kesin neden sayılmaz, kanıta göre ayrıştırılır
  const err50019 = interpretIisFailure({
    http_status: 500,
    substatus: 19,
    web_config_valid: false,
    web_config_error: "XML etiketi kapatılmamış",
    app_pool_running: true,
    ancm_v2_installed: true,
    aspnet_fx4_installed: true,
    site_kind: "aspnet_core",
  });
  assert.equal(err50019?.code, "iis:500.19");
  assert.equal(err50019?.certain, true);

  const err50031 = interpretIisFailure({
    http_status: 500,
    substatus: 31,
    web_config_valid: true,
    app_pool_running: true,
    ancm_v2_installed: false,
    aspnet_fx4_installed: true,
    site_kind: "aspnet_core",
  });
  assert.equal(err50031?.code, "iis:500.31");
  assert.equal(err50031?.certain, true);

  const err503Unknown = interpretIisFailure({
    http_status: 503,
    web_config_valid: true,
    app_pool_running: true,
    ancm_v2_installed: true,
    aspnet_fx4_installed: true,
    site_kind: "static",
  });
  assert.equal(err503Unknown?.code, "iis:503-unconfirmed");
  assert.equal(err503Unknown?.certain, false, "havuz çalışıyorken 503 tek başına kesin neden sayılmamalı");

  const err50030 = interpretIisFailure({
    http_status: 500,
    substatus: 30,
    web_config_valid: true,
    app_pool_running: true,
    ancm_v2_installed: true,
    aspnet_fx4_installed: true,
    site_kind: "aspnet_core",
  });
  assert.equal(err50030?.code, "iis:500.30");
  assert.equal(err50030?.certain, false, "500.30 kesin kök neden olarak varsayılmamalı");

  console.log("✓ windows hosting kontrol düzlemi self-test geçti (Linux birim doğrulaması)");
}
