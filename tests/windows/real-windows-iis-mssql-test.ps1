<#
.SYNOPSIS
  Gerçek Windows Server 2022 + IIS + .NET Framework 4.x (.aspx) + App Pool NTFS izolasyonu +
  Microsoft SQL Server (LocalDB / SQLEXPRESS) gerçek yedekleme ve FARKLI veritabanına geri yükleme kabul testi.
  GitHub Actions `windows-2022` üzerinde gerçek Windows çekirdeği, gerçek IIS ve gerçek SQL Server ile çalışır.
#>
$ErrorActionPreference = 'Stop'

$pass = 0
$fail = 0
function Pass($msg) { $script:pass++; Write-Host "✓ $msg" -ForegroundColor Green }
function Fail($msg) { $script:fail++; Write-Host "✗ $msg" -ForegroundColor Red }
function Assert-Eq($label, $expected, $actual) {
  if ("$expected" -eq "$actual") { Pass "$label ($actual)" }
  else { Fail "$label — beklenen '$expected', gelen '$actual'" }
}

$repoRoot = (Resolve-Path "$PSScriptRoot\..\..").Path
$agentProj = Join-Path $repoRoot "windows-agent\StudioPanel.WindowsAgent\StudioPanel.WindowsAgent.csproj"
$publishDir = Join-Path $env:RUNNER_TEMP "sp-win-agent-pub"
$siteRoot = "C:\inetpub\studio-sites-ci"
$backupRoot = "C:\ProgramData\StudioPanel\sql-backups-ci"

Write-Host "» 1) Windows Hosting Ajanı derleme (.NET 10 LTS)"
dotnet publish $agentProj -c Release -o $publishDir --nologo | Out-Host
if (Test-Path (Join-Path $publishDir "StudioPanel.WindowsAgent.dll")) { Pass "Windows Agent .NET 10 derlendi" } else { throw "Agent derlenemedi" }

Write-Host "» 2) Paketleyici doğrulaması (imzasız üretim yayını reddi)"
$pkgOut = Join-Path $env:RUNNER_TEMP "sp-win-pkg"
$env:MODULE_SIGNING_PRIVATE_KEY = ""
python (Join-Path $repoRoot "windows-agent\scripts\package-windows-module.py") `
  --version 3.3.0 --agent-dir $publishDir --installer-dir (Join-Path $repoRoot "windows-agent\installer") `
  --out-dir $pkgOut --base-url "https://github.com/cevo1466/SUNUCU-PANEL-/releases/download/v3.3.0" 2>$null
if ($LASTEXITCODE -ne 0) { Pass "Üretim anahtarı yokken üretim manifest üretimi reddedildi" } else { Fail "İmzasız üretim manifesti engellenmeliydi" }

python (Join-Path $repoRoot "windows-agent\scripts\package-windows-module.py") `
  --version 3.3.0 --agent-dir $publishDir --installer-dir (Join-Path $repoRoot "windows-agent\installer") `
  --out-dir $pkgOut --base-url "https://github.com/cevo1466/SUNUCU-PANEL-/releases/download/v3.3.0" --unsigned-preview
if (Test-Path (Join-Path $pkgOut "studio-panel-windows-agent-3.3.0-win-x64.zip")) { Pass "Sürümlü Windows dağıtım ZIP ve manifest üretildi" } else { Fail "Dağıtım paketi oluşmadı" }

Write-Host "» 3) Ajanı başlat ve güvenlik kontrollerini doğrula (Bearer + Replay koruması)"
$token = "ci-win-agent-secret-token-2026"
$env:SP_WIN_AGENT_TOKEN = $token
$env:SP_WIN_AGENT_URL = "http://127.0.0.1:19445"
$env:SP_WIN_SITE_ROOT = $siteRoot
$env:SP_WIN_BACKUP_ROOT = $backupRoot
$env:SP_WIN_REQUIRE_MTLS = "0"

$agentProc = Start-Process -FilePath "dotnet" -ArgumentList @((Join-Path $publishDir "StudioPanel.WindowsAgent.dll")) -PassThru -NoNewWindow
try {
  function Get-AgentHeaders {
    @{ Authorization = "Bearer $token"; "X-SP-Timestamp" = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString() }
  }

  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    try {
      $h = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/health" -Headers (Get-AgentHeaders) -TimeoutSec 2
      if ($h.ok) { $ready = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  if ($ready) { Pass "Windows Service ajanı yanıt verdi (v$($h.agent_version))" } else { throw "Ajan ayağa kalkmadı" }

  # Yetkisiz istek reddi
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/health" -TimeoutSec 3 | Out-Null
    Fail "Yetkisiz istek 401 dönmeliydi"
  } catch { Pass "Yetkisiz istek 401 ile reddedildi" }

  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/health" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 3 | Out-Null
    Fail "Zaman damgası zorunlu olmalı"
  } catch { Assert-Eq "Eksik zaman damgası" 401 ([int]$_.Exception.Response.StatusCode) }

  $manual = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/features" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ iisStatic = $false; aspNetCoreBundle = $true; urlRewrite = $true; mssqlExpress = $true; licenseAccepted = $true } | ConvertTo-Json)
  Assert-Eq "Elle kurulacak bileşenler başarı sayılmaz" "False" "$($manual.ok)"
  Assert-Eq "Elle kurulacak bileşen sayısı" 3 $manual.pending_manual.Count

  # Süresi dolmuş zaman damgası (replay) reddi
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/health" -Headers @{ Authorization = "Bearer $token"; "X-SP-Timestamp" = "1000000000" } -TimeoutSec 3 | Out-Null
    Fail "Eski zaman damgalı istek reddedilmeliydi"
  } catch { Pass "Replay zaman damgası koruması çalıştı" }

  Write-Host "» 4) Salt okunur uyumluluk taraması ve 'Yalnız seçtiğimi kur' (statik IIS)"
  $compatBefore = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/compatibility" -Headers (Get-AgentHeaders)
  if ($compatBefore.os_caption -match "Windows") { Pass "Gerçek Windows Server algılandı: $($compatBefore.os_caption)" } else { Fail "OS algılanamadı" }

  $featStatic = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/features" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ iisStatic = $true; aspNetCoreBundle = $false; aspNetFramework4x = $false; classicAsp = $false; mssqlExpress = $false } | ConvertTo-Json)
  if ($featStatic.ok) { Pass "Statik IIS seçici kurulumu başarılı" } else { Fail "Statik IIS kurulamadı" }

  $compatStatic = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/compatibility" -Headers (Get-AgentHeaders)
  Assert-Eq "Yalnız seçtiğimi kur: IIS aktif" "True" "$($compatStatic.capabilities.iis_static)"
  Assert-Eq "Yalnız seçtiğimi kur: Classic ASP kurulmadı" "False" "$($compatStatic.capabilities.classic_asp)"

  # İdempotent tekrar çalıştırma
  $featAgain = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/features" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ iisStatic = $true; aspNetCoreBundle = $false; aspNetFramework4x = $false; classicAsp = $false } | ConvertTo-Json)
  Assert-Eq "İdempotent kurulum: ikinci seferde yeni bileşen kurulmadı" "0" "$($featAgain.installed_features.Count)"

  Write-Host "» 5) Gerçek IIS: Statik site, işleyici güvenliği, 2 izole App Pool ve NTFS ACL ayrımı"
  $siteA = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ siteName = "static-a.win.test"; appPoolName = "pool-static-a"; siteKind = "static"; hostname = "static-a.win.test"; port = 8081 } | ConvertTo-Json)
  $siteB = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ siteName = "static-b.win.test"; appPoolName = "pool-static-b"; siteKind = "static"; hostname = "static-b.win.test"; port = 8082 } | ConvertTo-Json)
  if ($siteA.ok -and $siteB.ok) { Pass "İki ayrı IIS sitesi ve App Pool oluşturuldu" } else { Fail "Siteler oluşturulamadı" }

  Set-Content -Path (Join-Path $siteA.physical_path "index.html") -Value "STUDIO_STATIC_A_OK" -Encoding utf8
  Set-Content -Path (Join-Path $siteA.physical_path "leak.aspx") -Value '<%@ Page Language="C#" %><% Response.Write("SECRET_SOURCE"); %>' -Encoding utf8
  Set-Content -Path (Join-Path $siteB.physical_path "index.html") -Value "STUDIO_STATIC_B_OK" -Encoding utf8

  $respA = (Invoke-WebRequest -Uri "http://127.0.0.1:8081/" -Headers @{ Host = "static-a.win.test" } -UseBasicParsing).Content.Trim()
  Assert-Eq "Gerçek IIS statik site A yanıtı" "STUDIO_STATIC_A_OK" $respA

  # İşleyici güvenliği: statik sitede .aspx ham kaynak olarak sızmamalı!
  $aspxBlocked = $false
  try {
    $leak = Invoke-WebRequest -Uri "http://127.0.0.1:8081/leak.aspx" -Headers @{ Host = "static-a.win.test" } -UseBasicParsing
    if ($leak.Content -notmatch "SECRET_SOURCE") { $aspxBlocked = $true }
  } catch { $aspxBlocked = $true }
  if ($aspxBlocked) { Pass "İşleyici güvenliği: statik sitede .aspx kaynak kodu düz metin sunulmadı" } else { Fail ".aspx ham kaynak kodu sızdı!" }

  # Gerçek NTFS ACL ayrımı: pool-static-a yalnızca site A'da, site B'de yok!
  $aclA = (& icacls.exe $siteA.physical_path) -join "`n"
  $aclB = (& icacls.exe $siteB.physical_path) -join "`n"
  if (($aclA -match "pool-static-a") -and ($aclA -notmatch "pool-static-b") -and ($aclB -match "pool-static-b") -and ($aclB -notmatch "pool-static-a")) {
    Pass "NTFS ACL ayrımı kanıtlandı (pool-static-a ve pool-static-b birbirinin klasörüne erişemiyor)"
  } else {
    Fail "NTFS ACL ayrımı eksik!`nA: $aclA`nB: $aclB"
  }

  # Tek havuz geri dönüşümü (iisreset olmadan site B etkilenmez)
  $rec = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/apppools/pool-static-a/recycle" -Method Post -Headers (Get-AgentHeaders)
  $respB = (Invoke-WebRequest -Uri "http://127.0.0.1:8082/" -Headers @{ Host = "static-b.win.test" } -UseBasicParsing).Content.Trim()
  if ($rec.ok -and $respB -eq "STUDIO_STATIC_B_OK") { Pass "Tekil App Pool geri dönüşümü site B'yi kesmedi" } else { Fail "Tekil recycle başarısız" }

  Write-Host "» 6) Gerçek .NET Framework 4.x Web Forms (.aspx) işleme kanıtı"
  $featNetFx = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/features" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ iisStatic = $true; aspNetFramework4x = $true; classicAsp = $false } | ConvertTo-Json)
  if ($featNetFx.ok) { Pass ".NET Framework 4.x IIS bileşeni etkinleştirildi" } else { Fail ".NET Framework 4.x kurulamadı" }

  $webForms = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ siteName = "webforms.win.test"; appPoolName = "pool-webforms"; siteKind = "aspnet_framework"; hostname = "webforms.win.test"; port = 8083; clrVersion = "v4.0" } | ConvertTo-Json)
  Set-Content -Path (Join-Path $webForms.physical_path "Default.aspx") -Value '<%@ Page Language="C#" %>RENDERED_<%= (21 + 21).ToString() %>' -Encoding utf8

  $aspxBody = (Invoke-WebRequest -Uri "http://127.0.0.1:8083/Default.aspx" -Headers @{ Host = "webforms.win.test" } -UseBasicParsing -TimeoutSec 30).Content.Trim()
  if ($aspxBody -eq "RENDERED_42" -and $aspxBody -notmatch "<%") {
    Pass "Gerçek IIS .NET Framework Web Forms (.aspx) sunucuda işlendi: $aspxBody"
  } else {
    Fail ".aspx işlenmedi, gelen: $aspxBody"
  }

  # Teşhis ve yapılandırma geri alma kontrolü + v3.5.0 web.config/files/logs/delete-rollback doğrulaması
  $diag = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites/webforms.win.test/diagnose" -Headers (Get-AgentHeaders)
  Assert-Eq "IIS site teşhisi doğrulandı (site + W3SVC + AppPool + NTFS + .NET 4.x)" "True" "$($diag.site_exists -and $diag.iis_running -and $diag.app_pool_running -and $diag.ntfs_ok -and $diag.aspnet_fx4_installed)"

  # v3.5.0: web.config XML doğrulaması (bozuk XML reddi + geçerli XML kaydı)
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites/static-b.win.test/web-config" -Method Put -Headers (Get-AgentHeaders) -ContentType "application/json" `
      -Body (@{ content = "<configuration><broken>" } | ConvertTo-Json) | Out-Null
    Fail "Bozuk web.config XML reddedilmeliydi"
  } catch { Pass "Bozuk web.config XML reddedildi" }

  $wcSaved = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites/static-b.win.test/web-config" -Method Put -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ content = '<?xml version="1.0" encoding="utf-8"?><configuration><system.webServer /></configuration>' } | ConvertTo-Json)
  if ($wcSaved.ok) { Pass "Geçerli web.config yedeklenerek kaydedildi" } else { Fail "web.config kaydedilemedi" }

  $filesList = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites/static-b.win.test/files" -Headers (Get-AgentHeaders)
  if ($filesList.entries.Count -ge 1) { Pass "Windows site dosya listesi okundu ($($filesList.entries.Count) öğe)" } else { Fail "Dosya listesi boş" }

  $delSite = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/iis/sites/static-b.win.test?purge=true" -Method Delete -Headers (Get-AgentHeaders)
  if ($delSite.ok -and $delSite.pool_deleted -and $delSite.directory_removed) { Pass "IIS site + izole AppPool + dizin temiz silindi (rollback hazır)" } else { Fail "IIS site silme eksik: $($delSite | ConvertTo-Json -Compress)" }

  Write-Host "» 7) Gerçek Microsoft SQL Server: DB, yetkisiz kullanıcı, test verisi, .bak yedek ve FARKLI DB'ye geri yükleme"
  $sqlInstance = $null
  if (Get-Command sqllocaldb -ErrorAction SilentlyContinue) {
    sqllocaldb start MSSQLLocalDB | Out-Host
    $sqlInstance = "(localdb)\MSSQLLocalDB"
  } elseif (Get-Service -Name 'MSSQL$SQLEXPRESS' -ErrorAction SilentlyContinue) {
    Start-Service -Name 'MSSQL$SQLEXPRESS'
    $sqlInstance = ".\SQLEXPRESS"
  }
  if (-not $sqlInstance) { throw "Bu Windows makinesinde SQL Server LocalDB veya Express bulunamadı" }

  $sqlCheck = $null
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    try {
      $sqlCheck = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/check" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
        -Body (@{ serverInstance = $sqlInstance; trustServerCertificate = $true } | ConvertTo-Json) -TimeoutSec 30
      if ($sqlCheck.ok) { break }
    } catch {
      if ($attempt -eq 4) { throw }
      Start-Sleep -Seconds 3
    }
  }
  if ($sqlCheck -and $sqlCheck.ok) { Pass "Gerçek SQL Server bağlantısı doğrulandı: $($sqlCheck.edition) ($($sqlCheck.version))" } else { Fail "SQL Server bağlantı hatası" }

  $dbPwd = "St!dioWinSql2026#Safe"
  $createdDb = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/databases" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ serverInstance = $sqlInstance; databaseName = "StudioWinAppDb"; loginName = "studio_app_user"; password = $dbPwd; trustServerCertificate = $true } | ConvertTo-Json)
  Assert-Eq "MSSQL DB ve db_owner kullanıcı açıldı (sysadmin değil)" "False" "$($createdDb.is_sysadmin)"

  foreach ($pair in @(
    @{ databaseName = "StudioWinAppDb"; loginName = "studio_other_user" },
    @{ databaseName = "StudioOtherDb"; loginName = "studio_app_user" }
  )) {
    try {
      $body = $pair + @{ serverInstance = $sqlInstance; password = "Unused!Other1234"; trustServerCertificate = $true }
      Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/databases" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" -Body ($body | ConvertTo-Json) | Out-Null
      Fail "Mevcut DB veya login reddedilmeliydi"
    } catch { Assert-Eq "MSSQL ad çakışması" 422 ([int]$_.Exception.Response.StatusCode) }
  }

  # Gerçek test verisi yaz (sqlcmd ile)
  $sqlcmdExtra = @()
  if ((sqlcmd -? 2>&1 | Out-String) -match '\s-C\b') { $sqlcmdExtra += '-C' }
  sqlcmd -S $sqlInstance -d StudioWinAppDb -E -b @sqlcmdExtra -Q "CREATE TABLE StudioOrders (Id INT IDENTITY(1,1) PRIMARY KEY, Label NVARCHAR(100)); INSERT INTO StudioOrders (Label) VALUES (N'v3.3.0-gercek-sql-kaydi-1'), (N'v3.3.0-gercek-sql-kaydi-2');" | Out-Host
  Pass "MSSQL test tablosu ve 2 örnek satır yazıldı"

  # Yedek al (.bak + SHA-256 + RESTORE HEADERONLY)
  $bak = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/backups" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ serverInstance = $sqlInstance; databaseName = "StudioWinAppDb"; trustServerCertificate = $true } | ConvertTo-Json)
  if ($bak.ok -and $bak.size_bytes -gt 0 -and $bak.header.database_name -eq "StudioWinAppDb") {
    Pass "Gerçek .bak yedeği alındı ve RESTORE HEADERONLY doğrulandı ($($bak.backup_file), $($bak.size_bytes) B)"
  } else { Fail "MSSQL yedeği başarısız" }

  # Var olan DB üzerine yazmayı reddettiğini kanıtla
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/restore-verify" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
      -Body (@{ serverInstance = $sqlInstance; backupFileName = $bak.backup_file; targetDatabaseName = "StudioWinAppDb"; trustServerCertificate = $true } | ConvertTo-Json) | Out-Null
    Fail "Var olan DB üzerine geri yükleme reddedilmeliydi"
  } catch { Pass "Var olan veritabanı üzerine geri yükleme engellendi" }

  # FARKLI veritabanına gerçek geri yükleme (WITH MOVE) ve örnek satır okuma doğrulaması!
  $restored = Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/restore-verify" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" `
    -Body (@{ serverInstance = $sqlInstance; backupFileName = $bak.backup_file; targetDatabaseName = "StudioWinAppDb_Restored"; verifyTable = "StudioOrders"; trustServerCertificate = $true } | ConvertTo-Json)
  Assert-Eq "Farklı veritabanına gerçek geri yükleme ve örnek satır okuması doğrulandı" "2" "$($restored.sample_row_count)"

  sqlcmd -S $sqlInstance -d master -E -b @sqlcmdExtra -Q "IF DB_ID('StudioWinAppDb_Restored') IS NOT NULL OR DB_ID('StudioOtherDb') IS NOT NULL OR SUSER_ID('studio_other_user') IS NOT NULL THROW 51000, 'Temizlenmeyen kaynak', 1;"
  Assert-Eq "Geçici ve çakışan kaynaklar bırakılmadı" 0 $LASTEXITCODE

  # Özgün veritabanı da hâlâ bozulmadan duruyor
  $origCheck = (sqlcmd -S $sqlInstance -d StudioWinAppDb -E -h -1 -W @sqlcmdExtra -Q "SET NOCOUNT ON; SELECT COUNT(*) FROM StudioOrders;") | Select-Object -First 1
  Assert-Eq "Özgün veritabanı verisi korundu" "2" "$($origCheck.Trim())"

  $drop = @{ serverInstance = $sqlInstance; databaseName = "StudioWinAppDb"; loginName = "studio_app_user"; databaseGuid = $createdDb.database_guid; loginSid = $createdDb.login_sid; trustServerCertificate = $true }
  Invoke-RestMethod -Uri "http://127.0.0.1:19445/v1/windows/mssql/databases/drop" -Method Post -Headers (Get-AgentHeaders) -ContentType "application/json" -Body ($drop | ConvertTo-Json) | Out-Null
  sqlcmd -S $sqlInstance -d master -E -b @sqlcmdExtra -Q "IF DB_ID('StudioWinAppDb') IS NOT NULL OR SUSER_ID('studio_app_user') IS NOT NULL THROW 51000, 'Silinmeyen kaynak', 1;"
  Assert-Eq "Kimliği doğrulanan DB ve login kaldırıldı" 0 $LASTEXITCODE
}
finally {
  if ($agentProc -and -not $agentProc.HasExited) { Stop-Process -Id $agentProc.Id -Force -ErrorAction SilentlyContinue }
}

Write-Host "`nwindows-real: $pass geçti, $fail kaldı"
if ($fail -gt 0) { exit 1 }
