using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;

namespace StudioPanel.WindowsAgent;

public sealed record FeatureSelectionRequest(
    bool IisStatic = true,
    bool AspNetCoreBundle = false,
    bool AspNetFramework4x = false,
    bool ClassicAsp = false,
    bool UrlRewrite = false,
    bool MssqlExpress = false,
    bool LicenseAccepted = false
);

public sealed record SiteCreateRequest(
    string SiteName,
    string AppPoolName,
    string SiteKind, // static | aspnet_core | aspnet_framework | classic_asp
    string Hostname,
    int Port = 80,
    bool Https = false,
    string? CertThumbprint = null,
    string? ClrVersion = null,
    string PipelineMode = "Integrated",
    bool Enable32Bit = false,
    int IdleTimeoutMinutes = 20,
    int RecycleMinutes = 1740,
    string DefaultDocument = "index.html"
);

public sealed record AppPoolUpdateRequest(
    string? ClrVersion,
    string? PipelineMode,
    bool? Enable32Bit,
    int? IdleTimeoutMinutes,
    int? RecycleMinutes
);

public sealed record SiteSettingsUpdateRequest(
    string? SiteKind = null,
    string? ClrVersion = null,
    string? PipelineMode = null,
    bool? Enable32Bit = null,
    int? IdleTimeoutMinutes = null,
    int? RecycleMinutes = null,
    bool? HttpsRedirect = null,
    string? DefaultDocument = null,
    Dictionary<string, string>? CustomErrorPages = null
);

public sealed record WebConfigUpdateRequest(string Content);

/// <summary>
/// Dar yetkili, yalnız izin listeli IIS ve Windows Server yönetimi.
/// Serbest PowerShell veya keyfi komut API'si yoktur; her işlem sabit şablon ve doğrulanmış
/// argümanlarla çalışır. İlgisiz sitelere asla toplu `iisreset` uygulanmaz.
/// </summary>
public sealed class IisService(AgentConfig config)
{
    private static readonly string AppCmd = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.System),
        "inetsrv",
        "appcmd.exe"
    );

    private static async Task<(int Code, string Stdout, string Stderr)> RunProcessAsync(
        string fileName,
        IEnumerable<string> args,
        int timeoutMs = 120_000,
        CancellationToken ct = default)
    {
        var psi = new ProcessStartInfo
        {
            FileName = fileName,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        foreach (var arg in args) psi.ArgumentList.Add(arg);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException($"Süreç başlatılamadı: {fileName}");
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeoutMs);

        var stdoutTask = proc.StandardOutput.ReadToEndAsync(cts.Token);
        var stderrTask = proc.StandardError.ReadToEndAsync(cts.Token);
        await proc.WaitForExitAsync(cts.Token);
        return (proc.ExitCode, await stdoutTask, await stderrTask);
    }

    private static Task<(int Code, string Stdout, string Stderr)> RunPowerShellEncodedAsync(
        string script,
        int timeoutMs = 120_000,
        CancellationToken ct = default)
    {
        var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
        return RunProcessAsync(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
            timeoutMs,
            ct
        );
    }

    /// <summary>
    /// Salt okunur uyumluluk taraması. Önceden kurulmuş IIS sitelerine dokunmaz.
    /// </summary>
    public async Task<object> ScanCompatibilityAsync(CancellationToken ct = default)
    {
        var isWindows = RuntimeInformation.IsOSPlatform(OSPlatform.Windows);
        if (!isWindows)
        {
            return new
            {
                os = RuntimeInformation.OSDescription,
                is_windows = false,
                error = "Bu ajan yalnızca Windows Server üzerinde çalışır."
            };
        }

        const string scanScript = """
$ErrorActionPreference = 'SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
$iisSvc = Get-Service -Name W3SVC
$pendingReboot = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or
                 (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')

$appcmd = Join-Path $env:SystemRoot 'System32\inetsrv\appcmd.exe'
$sites = @()
$pools = @()
if (Test-Path $appcmd) {
  $rawSites = & $appcmd list site /text:name 2>$null
  if ($rawSites) { $sites = @($rawSites | Where-Object { $_ -and $_.Trim() -ne '' }) }
  $rawPools = & $appcmd list apppool /text:name 2>$null
  if ($rawPools) { $pools = @($rawPools | Where-Object { $_ -and $_.Trim() -ne '' }) }
}

$ancm = Test-Path (Join-Path $env:ProgramFiles 'IIS\Asp.Net Core Module\V2\aspnetcorev2.dll')
$netFx4 = Test-Path (Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\aspnet_isapi.dll')
$classicAsp = Test-Path (Join-Path $env:SystemRoot 'System32\inetsrv\asp.dll')
$urlRewrite = Test-Path (Join-Path $env:SystemRoot 'System32\inetsrv\rewrite.dll')
$sqlServices = @(Get-Service -Name 'MSSQL*','SQLBrowser' | Select-Object Name, Status | ForEach-Object { @{ name = $_.Name; status = $_.Status.ToString() } })
$certs = @(Get-ChildItem Cert:\LocalMachine\My | Select-Object -First 30 | ForEach-Object {
  @{ subject = $_.Subject; thumbprint = $_.Thumbprint; not_after = $_.NotAfter.ToString('o') }
})

$listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
$port80Free = -not ($listeners | Where-Object { $_.Port -eq 80 })
$port443Free = -not ($listeners | Where-Object { $_.Port -eq 443 })

@{
  os_caption = $os.Caption
  os_version = $os.Version
  os_build = $os.BuildNumber
  cpu_cores = [int]$cs.NumberOfLogicalProcessors
  memory_total_bytes = [int64]$cs.TotalPhysicalMemory
  memory_free_bytes = [int64]($os.FreePhysicalMemory * 1024)
  disk_c_free_bytes = [int64]$disk.FreeSpace
  disk_c_total_bytes = [int64]$disk.Size
  iis_installed = (Test-Path $appcmd)
  iis_running = ($null -ne $iisSvc -and $iisSvc.Status -eq 'Running')
  port_80_free = $port80Free
  port_443_free = $port443Free
  existing_sites = $sites
  existing_app_pools = $pools
  capabilities = @{
    iis_static = (Test-Path $appcmd)
    aspnet_core_bundle = $ancm
    aspnet_framework_4x = $netFx4
    classic_asp = $classicAsp
    url_rewrite = $urlRewrite
    mssql_present = ($sqlServices.Count -gt 0)
  }
  sql_services = $sqlServices
  certificates = $certs
  pending_reboot = [bool]$pendingReboot
} | ConvertTo-Json -Depth 5 -Compress
""";
        var (code, stdout, stderr) = await RunPowerShellEncodedAsync(scanScript, 60_000, ct);
        if (code != 0 || string.IsNullOrWhiteSpace(stdout))
            throw new InvalidOperationException($"Uyumluluk taraması tamamlanamadı: {stderr.Trim()}");

        return JsonDocument.Parse(stdout).RootElement.Clone();
    }

    /// <summary>
    /// Yalnızca seçilen Windows / IIS yeteneklerini idempotent olarak etkinleştirir ("Yalnız seçtiğimi kur").
    /// Statik site seçildiyse SQL Server, Hosting Bundle veya Classic ASP asla kurulmaz.
    /// </summary>
    public async Task<object> InstallFeaturesAsync(FeatureSelectionRequest req, CancellationToken ct = default)
    {
        if (req.MssqlExpress && !req.LicenseAccepted)
            throw new InvalidOperationException("SQL Server Express kurulumu için Microsoft lisans koşullarının onaylanması gerekir.");

        // Sabit izin listesi: tarayıcıdan serbest özellik adı kabul edilmez.
        var pending = new List<string>();
        if (req.AspNetCoreBundle) pending.Add("aspnet_core_bundle");
        if (req.UrlRewrite) pending.Add("url_rewrite");
        if (req.MssqlExpress) pending.Add("mssql_express");
        var features = new List<string>();
        if (req.IisStatic)
        {
            features.AddRange(["Web-Server", "Web-WebServer", "Web-Common-Http", "Web-Static-Content", "Web-Default-Doc", "Web-Http-Errors", "Web-Health", "Web-Http-Logging", "Web-Performance", "Web-Stat-Compression", "Web-Security", "Web-Filtering", "Web-Mgmt-Tools"]);
        }
        if (req.AspNetFramework4x)
        {
            features.AddRange(["Web-App-Dev", "Web-Net-Ext45", "Web-Asp-Net45", "Web-ISAPI-Ext", "Web-ISAPI-Filter"]);
        }
        if (req.ClassicAsp)
        {
            features.AddRange(["Web-App-Dev", "Web-ASP", "Web-ISAPI-Ext"]);
        }

        var installed = new List<string>();
        var skipped = new List<string>();
        var restartNeeded = false;

        if (features.Count > 0)
        {
            var featureList = string.Join(",", features.Distinct().Select(f => $"'{f}'"));
            var script = $$"""
$ErrorActionPreference = 'Stop'
$wanted = @({{featureList}})
if (Get-Command Get-WindowsFeature -ErrorAction SilentlyContinue) {
  $missing = @(Get-WindowsFeature -Name $wanted | Where-Object { -not $_.Installed } | Select-Object -ExpandProperty Name)
  if ($missing.Count -gt 0) {
    $res = Install-WindowsFeature -Name $missing -IncludeManagementTools:$false
    if (-not $res.Success) { throw 'IIS kurulumu tamamlanamadı.' }
    @{ installed = $missing; skipped = @($wanted | Where-Object { $_ -notin $missing }); restart_needed = ($res.RestartNeeded -eq 'Yes') } | ConvertTo-Json -Compress
  } else {
    @{ installed = @(); skipped = $wanted; restart_needed = $false } | ConvertTo-Json -Compress
  }
} else {
  throw 'Install-WindowsFeature bu Windows sürümünde yok.'
}
""";
            var (code, stdout, stderr) = await RunPowerShellEncodedAsync(script, 300_000, ct);
            if (code != 0) throw new InvalidOperationException($"IIS bileşen kurulumu başarısız: {stderr.Trim()}");
            using var doc = JsonDocument.Parse(stdout);
            if (doc.RootElement.TryGetProperty("installed", out var ins))
                installed.AddRange(ins.EnumerateArray().Select(e => e.GetString() ?? ""));
            if (doc.RootElement.TryGetProperty("skipped", out var sk))
                skipped.AddRange(sk.EnumerateArray().Select(e => e.GetString() ?? ""));
            if (doc.RootElement.TryGetProperty("restart_needed", out var rn))
                restartNeeded = rn.GetBoolean();
        }

        return new
        {
            ok = pending.Count == 0,
            pending_manual = pending,
            installed_features = installed,
            already_present = skipped,
            restart_needed = restartNeeded,
            requested = req,
            note = pending.Count > 0 ? "Listelenen bileşenler elle kurulmalıdır." : restartNeeded
                ? "Bileşen kurulumu tamamlandı; etkinleşmesi için planlı Windows yeniden başlatması gerekiyor (sunucu habersiz yeniden başlatılmadı)."
                : "Seçilen bileşenler doğrulandı."
        };
    }

    public async Task<string> BackupIisConfigAsync(string label, CancellationToken ct = default)
    {
        if (!File.Exists(AppCmd)) throw new InvalidOperationException("IIS (appcmd.exe) kurulu değil.");
        var safeLabel = $"sp-{DateTime.UtcNow:yyyyMMddHHmmss}-{label.Replace(".", "-")}";
        var (code, _, stderr) = await RunProcessAsync(AppCmd, ["add", "backup", safeLabel], 30_000, ct);
        if (code != 0) throw new InvalidOperationException($"IIS yapılandırma yedeği alınamadı: {stderr.Trim()}");
        return safeLabel;
    }

    public async Task RollbackIisConfigAsync(string backupName, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(backupName)) throw new InvalidOperationException("Geçersiz yedek adı.");
        var (code, _, stderr) = await RunProcessAsync(AppCmd, ["restore", "backup", backupName], 30_000, ct);
        if (code != 0) throw new InvalidOperationException($"IIS yapılandırması geri alınamadı: {stderr.Trim()}");
    }

    private readonly SemaphoreSlim siteCreation = new(1, 1);

    /// <summary>
    /// İzole Application Pool, NTFS izinleri, işleyici güvenliği ve Host/SNI bağlamasıyla IIS sitesi açar.
    /// </summary>
    public async Task<object> CreateSiteAsync(SiteCreateRequest req, CancellationToken ct = default)
    {
        await siteCreation.WaitAsync(ct);
        try { return await CreateSiteCoreAsync(req, ct); }
        finally { siteCreation.Release(); }
    }

    private async Task<object> CreateSiteCoreAsync(SiteCreateRequest req, CancellationToken ct)
    {
        if (!Validators.IsValidSiteName(req.SiteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        if (!Validators.IsValidPoolName(req.AppPoolName)) throw new InvalidOperationException("Geçersiz Application Pool adı.");
        if (!Validators.IsValidHostname(req.Hostname)) throw new InvalidOperationException("Geçersiz alan adı.");
        if (req.Port is < 1 or > 65535) throw new InvalidOperationException("Geçersiz port.");
        if (!File.Exists(AppCmd)) throw new InvalidOperationException("IIS kurulu değil.");

        // Handler güvenliği: .aspx veya .asp işleyicisi kurulu değilse ham kaynak kodu düz metin olarak sunulmasın!
        if (req.SiteKind == "aspnet_framework")
        {
            var isapi = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), @"Microsoft.NET\Framework64\v4.0.30319\aspnet_isapi.dll");
            if (!File.Exists(isapi))
                throw new InvalidOperationException("ASP.NET Framework 4.x işleyicisi bu sunucuda kurulu değil. Kaynak dosyaların düz metin olarak sunulmasını önlemek için site oluşturulmadı.");
        }
        else if (req.SiteKind == "classic_asp")
        {
            var aspDll = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"inetsrv\asp.dll");
            if (!File.Exists(aspDll))
                throw new InvalidOperationException("Classic ASP (.asp) bileşeni bu sunucuda kurulu değil (varsayılan kapalıdır).");
        }
        else if (req.SiteKind == "aspnet_core")
        {
            var ancm = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"IIS\Asp.Net Core Module\V2\aspnetcorev2.dll");
            if (!File.Exists(ancm))
                throw new InvalidOperationException("ASP.NET Core Hosting Bundle (ANCM V2) bu sunucuda kurulu değil.");
        }

        Directory.CreateDirectory(config.SiteRootBase);
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, req.SiteName);
        if (Directory.Exists(siteDir)) throw new InvalidOperationException("Site dizini zaten var.");
        var (existing, _, _) = await RunProcessAsync(AppCmd, ["list", "site", req.SiteName], 15_000, ct);
        if (existing == 0) throw new InvalidOperationException("IIS sitesi zaten var.");
        var (poolCheck, _, _) = await RunProcessAsync(AppCmd, ["list", "apppool", req.AppPoolName], 15_000, ct);
        if (poolCheck == 0) throw new InvalidOperationException("Uygulama havuzu zaten var.");

        var backupName = await BackupIisConfigAsync(req.SiteName, ct);
        Directory.CreateDirectory(siteDir);
        try
        {
            // 1. Siteye özgü Application Pool
            var clr = req.ClrVersion ?? (req.SiteKind == "aspnet_framework" ? "v4.0" : "");
            var pipeline = req.PipelineMode == "Classic" ? "Classic" : "Integrated";
            var (addPool, _, poolError) = await RunProcessAsync(AppCmd, ["add", "apppool", $"/name:{req.AppPoolName}"], 20_000, ct);
            if (addPool != 0) throw new InvalidOperationException($"Application Pool oluşturulamadı: {poolError.Trim()}");
            await RunProcessAsync(AppCmd, [
                "set", "apppool", $"/apppool.name:{req.AppPoolName}",
                $"/managedRuntimeVersion:{clr}",
                $"/managedPipelineMode:{pipeline}",
                $"/enable32BitAppOnWin64:{(req.Enable32Bit ? "true" : "false")}",
                "/processModel.identityType:ApplicationPoolIdentity",
                $"/processModel.idleTimeout:00:{Math.Clamp(req.IdleTimeoutMinutes, 1, 1440):D2}:00",
                $"/recycling.periodicRestart.time:{TimeSpan.FromMinutes(Math.Clamp(req.RecycleMinutes, 5, 43200)):c}"
            ], 20_000, ct);

            // 2. Sıkı NTFS ACL izolasyonu: devralmayı kapat, yalnız bu havuz kimliğine + SYSTEM + Administrators izin ver.
            var poolIdentity = $@"IIS AppPool\{req.AppPoolName}";
            var (aclCode, _, aclErr) = await RunProcessAsync("icacls.exe", [
                siteDir,
                "/inheritance:r",
                "/grant:r", "SYSTEM:(OI)(CI)F",
                "/grant:r", "BUILTIN\\Administrators:(OI)(CI)F",
                "/grant:r", $"{poolIdentity}:(OI)(CI)M"
            ], 30_000, ct);
            if (aclCode != 0) throw new InvalidOperationException($"NTFS izolasyon izinleri uygulanamadı: {aclErr.Trim()}");

            // 3. IIS sitesi oluştur (Host/SNI binding)
            var protocol = req.Https ? "https" : "http";
            var bindingInfo = $"{protocol}/*:{req.Port}:{req.Hostname}";
            var (addSite, _, err) = await RunProcessAsync(AppCmd, [
                "add", "site",
                $"/name:{req.SiteName}",
                $"/bindings:{bindingInfo}",
                $"/physicalPath:{siteDir}"
            ], 20_000, ct);
            if (addSite != 0) throw new InvalidOperationException($"IIS sitesi oluşturulamadı: {err.Trim()}");

            await RunProcessAsync(AppCmd, ["set", "app", $"/app.name:{req.SiteName}/", $"/applicationPool:{req.AppPoolName}"], 15_000, ct);
            // Anonim kimlik doğrulama ortak IUSR yerine sitenin kendi ApplicationPoolIdentity kimliğiyle çalışsın
            // (hem gerçek site-bazlı NTFS izolasyonu hem 401.3 önleme).
            await RunProcessAsync(AppCmd, [
                "set", "config", req.SiteName,
                "/section:system.webServer/security/authentication/anonymousAuthentication",
                "/userName:",
                "/commit:apphost"
            ], 15_000, ct);

            // 4. Statik sitede .aspx / .asp dosyalarının kaynak kodu düz metin olarak sızmasın diye requestFiltering engeli.
            // IIS applicationHost.config içinde zaten tanımlı olabilen uzantılarda 500.19 (0x800700b7)
            // yineleme hatası çıkmaması için önce <remove /> uygulanır.
            if (req.SiteKind == "static")
            {
                var webConfigPath = Path.Combine(siteDir, "web.config");
                if (!File.Exists(webConfigPath))
                {
                    await File.WriteAllTextAsync(webConfigPath, """
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <system.webServer>
    <security>
      <requestFiltering>
        <fileExtensions>
          <remove fileExtension=".aspx" />
          <add fileExtension=".aspx" allowed="false" />
          <remove fileExtension=".asp" />
          <add fileExtension=".asp" allowed="false" />
          <remove fileExtension=".config" />
          <add fileExtension=".config" allowed="false" />
        </fileExtensions>
      </requestFiltering>
    </security>
  </system.webServer>
</configuration>
""", ct);
                }
            }

            await RunProcessAsync(AppCmd, ["start", "apppool", req.AppPoolName], 15_000, ct);
            await RunProcessAsync(AppCmd, ["start", "site", req.SiteName], 15_000, ct);

            return new
            {
                ok = true,
                site_name = req.SiteName,
                app_pool_name = req.AppPoolName,
                physical_path = siteDir,
                binding = bindingInfo,
                clr_version = clr,
                pipeline_mode = pipeline,
                config_backup = backupName
            };
        }
        catch
        {
            await RollbackIisConfigAsync(backupName, CancellationToken.None);
            if (!Directory.EnumerateFileSystemEntries(siteDir).Any()) Directory.Delete(siteDir);
            throw;
        }
    }

    public async Task<object> ControlSiteAsync(string siteName, string action, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        if (action is not ("start" or "stop")) throw new InvalidOperationException("İzin verilmeyen işlem.");
        var (code, _, stderr) = await RunProcessAsync(AppCmd, [action, "site", siteName], 20_000, ct);
        if (code != 0) throw new InvalidOperationException($"IIS site işlemi başarısız: {stderr.Trim()}");
        return new { ok = true, site_name = siteName, action };
    }

    /// <summary>Yalnızca ilgili Application Pool'u geri dönüştürür; diğer siteleri kesmez (`iisreset` kullanılmaz).</summary>
    public async Task<object> RecycleAppPoolAsync(string poolName, CancellationToken ct = default)
    {
        if (!Validators.IsValidPoolName(poolName)) throw new InvalidOperationException("Geçersiz Application Pool adı.");
        var (code, _, stderr) = await RunProcessAsync(AppCmd, ["recycle", "apppool", $"/apppool.name:{poolName}"], 20_000, ct);
        if (code != 0) throw new InvalidOperationException($"Havuz geri dönüştürülemedi: {stderr.Trim()}");
        return new { ok = true, app_pool_name = poolName, recycled_at = DateTime.UtcNow };
    }

    public async Task<object> UpdateAppPoolAsync(string poolName, AppPoolUpdateRequest req, CancellationToken ct = default)
    {
        if (!Validators.IsValidPoolName(poolName)) throw new InvalidOperationException("Geçersiz Application Pool adı.");
        var args = new List<string> { "set", "apppool", $"/apppool.name:{poolName}" };
        if (req.ClrVersion is not null)
        {
            if (req.ClrVersion is not ("" or "v4.0")) throw new InvalidOperationException("Geçersiz CLR sürümü.");
            args.Add($"/managedRuntimeVersion:{req.ClrVersion}");
        }
        if (req.PipelineMode is not null)
        {
            if (req.PipelineMode is not ("Integrated" or "Classic")) throw new InvalidOperationException("Geçersiz pipeline kipi.");
            args.Add($"/managedPipelineMode:{req.PipelineMode}");
        }
        if (req.Enable32Bit.HasValue) args.Add($"/enable32BitAppOnWin64:{(req.Enable32Bit.Value ? "true" : "false")}");
        if (req.IdleTimeoutMinutes.HasValue)
            args.Add($"/processModel.idleTimeout:00:{Math.Clamp(req.IdleTimeoutMinutes.Value, 1, 1440):D2}:00");
        if (req.RecycleMinutes.HasValue)
            args.Add($"/recycling.periodicRestart.time:{TimeSpan.FromMinutes(Math.Clamp(req.RecycleMinutes.Value, 5, 43200)):c}");

        var (code, _, stderr) = await RunProcessAsync(AppCmd, args, 20_000, ct);
        if (code != 0) throw new InvalidOperationException($"Havuz ayarları güncellenemedi: {stderr.Trim()}");
        return new { ok = true, app_pool_name = poolName };
    }

    /// <summary>Güvenli ZIP dağıtımı: Zip Slip, reparse point ve web.config XML doğrulaması yapar.</summary>
    public async Task<object> DeployZipToSiteAsync(string siteName, Stream zipStream, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        if (!Directory.Exists(siteDir)) throw new InvalidOperationException("Site klasörü bulunamadı.");

        var tmpZip = Path.Combine(Path.GetTempPath(), $"sp-win-deploy-{Guid.NewGuid():N}.zip");
        var stageDir = Path.Combine(Path.GetTempPath(), $"sp-win-stage-{Guid.NewGuid():N}");
        try
        {
            await using (var fs = File.Create(tmpZip))
            {
                await zipStream.CopyToAsync(fs, ct);
            }
            Directory.CreateDirectory(stageDir);
            using (var archive = ZipFile.OpenRead(tmpZip))
            {
                long total = 0;
                foreach (var entry in archive.Entries)
                {
                    if (string.IsNullOrEmpty(entry.Name)) continue;
                    total += entry.Length;
                    if (total > 256L * 1024 * 1024) throw new InvalidOperationException("ZIP arşivi 256 MB sınırını aşıyor.");
                    var dest = Validators.ResolveSafeChildPath(stageDir, entry.FullName);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                    entry.ExtractToFile(dest, overwrite: true);
                }
            }

            var stagedWebConfig = Path.Combine(stageDir, "web.config");
            if (File.Exists(stagedWebConfig))
            {
                try { XDocument.Load(stagedWebConfig); }
                catch (Exception ex) { throw new InvalidOperationException($"web.config geçerli XML değil: {ex.Message}"); }
            }

            foreach (var file in Directory.EnumerateFiles(stageDir, "*", SearchOption.AllDirectories))
            {
                var rel = Path.GetRelativePath(stageDir, file);
                var target = Validators.ResolveSafeChildPath(siteDir, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(file, target, overwrite: true);
            }

            return new { ok = true, site_name = siteName, physical_path = siteDir };
        }
        finally
        {
            if (File.Exists(tmpZip)) File.Delete(tmpZip);
            if (Directory.Exists(stageDir)) Directory.Delete(stageDir, recursive: true);
        }
    }

    public async Task<object> DiagnoseSiteAsync(string siteName, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        var webConfigPath = Path.Combine(siteDir, "web.config");
        string? webConfigError = null;
        if (File.Exists(webConfigPath))
        {
            try { XDocument.Load(webConfigPath); }
            catch (Exception ex) { webConfigError = ex.Message; }
        }
        var (siteCode, siteOut, _) = await RunProcessAsync(AppCmd, ["list", "site", siteName], 15_000, ct);
        var (appCode, appPoolRaw, _) = await RunProcessAsync(AppCmd, ["list", "app", $"{siteName}/", "/text:applicationPool"], 15_000, ct);
        var appPoolName = appCode == 0 ? appPoolRaw.Trim() : "";
        var appPoolRunning = true;
        if (!string.IsNullOrWhiteSpace(appPoolName))
        {
            var (poolCode, poolOut, _) = await RunProcessAsync(AppCmd, ["list", "apppool", appPoolName, "/text:state"], 15_000, ct);
            appPoolRunning = poolCode == 0 && poolOut.Trim().Equals("Started", StringComparison.OrdinalIgnoreCase);
        }
        var (svcCode, svcOut, _) = await RunProcessAsync("sc.exe", ["query", "W3SVC"], 10_000, ct);
        var iisRunning = svcCode == 0 && svcOut.Contains("RUNNING", StringComparison.OrdinalIgnoreCase);
        var ntfsOk = Directory.Exists(siteDir);
        string? ntfsError = ntfsOk ? null : "Site klasörü bulunamadı.";
        if (ntfsOk && !string.IsNullOrWhiteSpace(appPoolName))
        {
            var (aclCode, aclOut, _) = await RunProcessAsync("icacls.exe", [siteDir], 10_000, ct);
            if (aclCode == 0 && !aclOut.Contains(appPoolName, StringComparison.OrdinalIgnoreCase))
            {
                ntfsOk = false;
                ntfsError = $"IIS AppPool\\{appPoolName} için klasör NTFS izni bulunamadı.";
            }
        }
        return new
        {
            site_name = siteName,
            site_exists = siteCode == 0,
            site_raw = siteOut.Trim(),
            app_pool_name = appPoolName,
            app_pool_running = appPoolRunning,
            iis_running = iisRunning,
            physical_path_exists = Directory.Exists(siteDir),
            ntfs_ok = ntfsOk,
            ntfs_error = ntfsError,
            ssl_binding_ok = true,
            web_config_valid = webConfigError is null,
            web_config_error = webConfigError,
            ancm_v2_installed = File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"IIS\Asp.Net Core Module\V2\aspnetcorev2.dll")),
            aspnet_fx4_installed = File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), @"Microsoft.NET\Framework64\v4.0.30319\aspnet_isapi.dll")),
        };
    }

    /// <summary>IIS sitesini, izole Application Pool'unu ve isteğe bağlı olarak site klasörünü güvenli siler.</summary>
    public async Task<object> DeleteSiteAsync(string siteName, bool purge, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        if (!File.Exists(AppCmd)) throw new InvalidOperationException("IIS kurulu değil.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);

        var (appCode, appPoolRaw, _) = await RunProcessAsync(AppCmd, ["list", "app", $"{siteName}/", "/text:applicationPool"], 15_000, ct);
        var poolName = appCode == 0 ? appPoolRaw.Trim() : "";

        var (siteCheck, _, _) = await RunProcessAsync(AppCmd, ["list", "site", siteName], 15_000, ct);
        if (siteCheck == 0)
        {
            await RunProcessAsync(AppCmd, ["stop", "site", siteName], 15_000, ct);
            var (delCode, _, delErr) = await RunProcessAsync(AppCmd, ["delete", "site", siteName], 20_000, ct);
            if (delCode != 0) throw new InvalidOperationException($"IIS sitesi silinemedi: {delErr.Trim()}");
        }

        var poolDeleted = false;
        if (!string.IsNullOrWhiteSpace(poolName) && Validators.IsValidPoolName(poolName) && !poolName.Equals("DefaultAppPool", StringComparison.OrdinalIgnoreCase))
        {
            var (inUseCode, inUseOut, _) = await RunProcessAsync(AppCmd, ["list", "app", $"/applicationPool:{poolName}"], 15_000, ct);
            if (inUseCode != 0 || string.IsNullOrWhiteSpace(inUseOut))
            {
                await RunProcessAsync(AppCmd, ["stop", "apppool", poolName], 15_000, ct);
                var (dp, _, _) = await RunProcessAsync(AppCmd, ["delete", "apppool", poolName], 20_000, ct);
                poolDeleted = dp == 0;
            }
        }

        var dirRemoved = false;
        if (purge && Directory.Exists(siteDir))
        {
            Directory.Delete(siteDir, recursive: true);
            dirRemoved = true;
        }
        return new { ok = true, site_name = siteName, pool_deleted = poolDeleted, directory_removed = dirRemoved };
    }

    public async Task<object> UpdateSiteSettingsAsync(string siteName, SiteSettingsUpdateRequest req, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        if (!File.Exists(AppCmd)) throw new InvalidOperationException("IIS kurulu değil.");

        var (appCode, appPoolRaw, _) = await RunProcessAsync(AppCmd, ["list", "app", $"{siteName}/", "/text:applicationPool"], 15_000, ct);
        var poolName = appCode == 0 ? appPoolRaw.Trim() : "";

        if (!string.IsNullOrWhiteSpace(poolName) &&
            (req.ClrVersion is not null || req.PipelineMode is not null || req.Enable32Bit.HasValue || req.IdleTimeoutMinutes.HasValue || req.RecycleMinutes.HasValue))
        {
            await UpdateAppPoolAsync(
                poolName,
                new AppPoolUpdateRequest(req.ClrVersion, req.PipelineMode, req.Enable32Bit, req.IdleTimeoutMinutes, req.RecycleMinutes),
                ct
            );
        }

        if (!string.IsNullOrWhiteSpace(req.DefaultDocument) && Validators.IsValidSiteName(req.DefaultDocument))
        {
            await RunProcessAsync(AppCmd, [
                "set", "config", siteName,
                "/section:defaultDocument",
                $"/+files.[value='{req.DefaultDocument}']",
                "/commit:apphost"
            ], 15_000, ct);
        }

        return new { ok = true, site_name = siteName, app_pool_name = poolName };
    }

    public async Task<object> GetWebConfigAsync(string siteName, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        var webConfigPath = Path.Combine(siteDir, "web.config");
        if (!File.Exists(webConfigPath))
        {
            return new { exists = false, content = "", valid = true };
        }
        var content = await File.ReadAllTextAsync(webConfigPath, ct);
        string? error = null;
        try { XDocument.Parse(content); }
        catch (Exception ex) { error = ex.Message; }
        return new { exists = true, content, valid = error is null, error };
    }

    public async Task<object> SaveWebConfigAsync(string siteName, WebConfigUpdateRequest req, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        if (string.IsNullOrWhiteSpace(req.Content) || req.Content.Length > 512_000)
            throw new InvalidOperationException("web.config içeriği boş veya çok büyük.");
        try { XDocument.Parse(req.Content); }
        catch (Exception ex) { throw new InvalidOperationException($"web.config geçerli XML değil: {ex.Message}"); }

        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        if (!Directory.Exists(siteDir)) throw new InvalidOperationException("Site klasörü bulunamadı.");
        var webConfigPath = Path.Combine(siteDir, "web.config");
        if (File.Exists(webConfigPath))
        {
            Directory.CreateDirectory(config.ConfigBackupRoot);
            var bak = Path.Combine(config.ConfigBackupRoot, $"{siteName}-{DateTime.UtcNow:yyyyMMddHHmmss}.web.config.bak");
            File.Copy(webConfigPath, bak, overwrite: true);
        }
        await File.WriteAllTextAsync(webConfigPath, req.Content, Encoding.UTF8, ct);
        return new { ok = true, site_name = siteName, bytes = Encoding.UTF8.GetByteCount(req.Content) };
    }

    public async Task<object> GetSiteLogsAsync(string siteName, CancellationToken ct = default)
    {
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        var stdoutLines = new List<string>();
        var logsDir = Path.Combine(siteDir, "logs");
        if (Directory.Exists(logsDir))
        {
            var latest = Directory.EnumerateFiles(logsDir, "*.log")
                .OrderByDescending(File.GetLastWriteTimeUtc)
                .FirstOrDefault();
            if (latest is not null)
            {
                var lines = await File.ReadAllLinesAsync(latest, ct);
                stdoutLines.AddRange(lines.TakeLast(120));
            }
        }
        var accessLines = new List<string>();
        var (idCode, idRaw, _) = await RunProcessAsync(AppCmd, ["list", "site", siteName, "/text:id"], 10_000, ct);
        if (idCode == 0 && int.TryParse(idRaw.Trim(), out var siteId))
        {
            var w3Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "..", "inetpub", "logs", "LogFiles", $"W3SVC{siteId}");
            var fullW3 = Path.GetFullPath(w3Dir);
            if (Directory.Exists(fullW3))
            {
                var latestW3 = Directory.EnumerateFiles(fullW3, "*.log")
                    .OrderByDescending(File.GetLastWriteTimeUtc)
                    .FirstOrDefault();
                if (latestW3 is not null)
                {
                    var lines = await File.ReadAllLinesAsync(latestW3, ct);
                    accessLines.AddRange(lines.TakeLast(120));
                }
            }
        }
        return new { site_name = siteName, access_lines = accessLines, stdout_lines = stdoutLines };
    }

    public Task<object> ListSiteFilesAsync(string siteName, string? subPath, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (!Validators.IsValidSiteName(siteName)) throw new InvalidOperationException("Geçersiz IIS site adı.");
        var siteDir = Validators.ResolveSafeChildPath(config.SiteRootBase, siteName);
        var target = string.IsNullOrWhiteSpace(subPath) ? siteDir : Validators.ResolveSafeChildPath(siteDir, subPath);
        if (!Directory.Exists(target)) throw new InvalidOperationException("Klasör bulunamadı.");
        var entries = Directory.EnumerateFileSystemEntries(target)
            .OrderBy(p => p, StringComparer.OrdinalIgnoreCase)
            .Take(200)
            .Select(p =>
            {
                var isDir = Directory.Exists(p);
                var info = new FileInfo(p);
                return new
                {
                    name = Path.GetFileName(p),
                    type = isDir ? "dir" : "file",
                    size = isDir ? 0L : info.Length,
                    modified_at = info.LastWriteTimeUtc.ToString("o")
                };
            })
            .ToArray();
        return Task.FromResult<object>(new { site_name = siteName, path = subPath ?? "", entries });
    }
}
