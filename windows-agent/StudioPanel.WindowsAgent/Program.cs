using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using StudioPanel.WindowsAgent;

var builder = WebApplication.CreateBuilder(args);
builder.Host.UseWindowsService(options => { options.ServiceName = "StudioPanelWindowsAgent"; });

var authToken = Environment.GetEnvironmentVariable("SP_WIN_AGENT_TOKEN") ?? "";
var listenUrl = Environment.GetEnvironmentVariable("SP_WIN_AGENT_URL") ?? "https://127.0.0.1:9445";
var serverPfxPath = Environment.GetEnvironmentVariable("SP_WIN_AGENT_PFX");
var serverPfxPass = Environment.GetEnvironmentVariable("SP_WIN_AGENT_PFX_PASSWORD") ?? "";
var clientCaPath = Environment.GetEnvironmentVariable("SP_WIN_AGENT_CA_CERT");
var requireClientCert = Environment.GetEnvironmentVariable("SP_WIN_REQUIRE_MTLS") != "0";

if (string.IsNullOrWhiteSpace(authToken))
{
    if (!requireClientCert || !File.Exists(serverPfxPath) || !File.Exists(clientCaPath) ||
        listenUrl.Split(';').Any(url => !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
        throw new InvalidOperationException("SP_WIN_AGENT_TOKEN veya doğrulanmış mTLS zorunludur.");
    Console.Error.WriteLine("SP_WIN_AGENT_TOKEN boş. Yalnızca mTLS kimlik doğrulaması kullanılıyor.");
    authToken = "";
}

var config = new AgentConfig
{
    AuthToken = authToken,
    SiteRootBase = Environment.GetEnvironmentVariable("SP_WIN_SITE_ROOT") ?? @"C:\inetpub\studio-sites",
    BackupRoot = Environment.GetEnvironmentVariable("SP_WIN_BACKUP_ROOT") ?? @"C:\ProgramData\StudioPanel\sql-backups",
    ConfigBackupRoot = Environment.GetEnvironmentVariable("SP_WIN_IIS_BACKUP_ROOT") ?? @"C:\ProgramData\StudioPanel\iis-backups",
    RequireClientCert = requireClientCert,
};

builder.Services.AddSingleton(config);
builder.Services.AddSingleton<IisService>();
builder.Services.AddSingleton<MssqlService>();

if (!string.IsNullOrWhiteSpace(serverPfxPath) && File.Exists(serverPfxPath))
{
    var serverCert = X509CertificateLoader.LoadPkcs12FromFile(serverPfxPath, serverPfxPass);
    X509Certificate2? caCert = !string.IsNullOrWhiteSpace(clientCaPath) && File.Exists(clientCaPath)
        ? X509CertificateLoader.LoadCertificateFromFile(clientCaPath)
        : null;

    builder.WebHost.ConfigureKestrel(kestrel =>
    {
        kestrel.ConfigureHttpsDefaults(https =>
        {
            https.ServerCertificate = serverCert;
            https.ClientCertificateMode = requireClientCert ? ClientCertificateMode.RequireCertificate : ClientCertificateMode.AllowCertificate;
            https.ClientCertificateValidation = (cert, _, _) =>
            {
                if (!requireClientCert) return true;
                if (cert is null || caCert is null) return false;
                using var chain = new X509Chain();
                chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
                chain.ChainPolicy.CustomTrustStore.Add(caCert);
                chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
                return chain.Build(cert);
            };
        });
    });
}

builder.WebHost.UseUrls(listenUrl);

var app = builder.Build();

// Kimlik doğrulama ve tekrar oynatma (replay) zaman sınırı ara katmanı
app.Use(async (ctx, next) =>
{
    if (!string.IsNullOrEmpty(config.AuthToken))
    {
        var auth = ctx.Request.Headers.Authorization.ToString();
        var supplied = auth.StartsWith("Bearer ", StringComparison.Ordinal) ? auth[7..] : null;
        if (!Validators.FixedTimeEquals(config.AuthToken, supplied))
        {
            ctx.Response.StatusCode = 401;
            await ctx.Response.WriteAsJsonAsync(new { error = "Yetkisiz Windows ajanı isteği." });
            return;
        }
    }

    if (string.IsNullOrEmpty(config.AuthToken) && (!ctx.Request.IsHttps || ctx.Connection.ClientCertificate is null))
    {
        ctx.Response.StatusCode = 401;
        return;
    }
    if (!string.IsNullOrEmpty(config.AuthToken) || ctx.Request.Headers.ContainsKey("X-SP-Timestamp"))
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (!long.TryParse(ctx.Request.Headers["X-SP-Timestamp"].ToString(), out var unixSec)
            || unixSec < now - 90 || unixSec > now + 90)
        {
            ctx.Response.StatusCode = 401;
            await ctx.Response.WriteAsJsonAsync(new { error = "İstek zaman damgası geçersiz veya süresi dolmuş." });
            return;
        }
    }

    try
    {
        await next();
    }
    catch (InvalidOperationException ex)
    {
        ctx.Response.StatusCode = 422;
        await ctx.Response.WriteAsJsonAsync(new { error = ex.Message });
    }
});

app.MapGet("/v1/windows/health", () => Results.Ok(new
{
    ok = true,
    agent_version = "3.5.0",
    platform = "windows",
    machine = Environment.MachineName,
    utc = DateTimeOffset.UtcNow
}));

app.MapGet("/v1/windows/compatibility", async (IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.ScanCompatibilityAsync(ct)));

app.MapPost("/v1/windows/features", async (FeatureSelectionRequest req, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.InstallFeaturesAsync(req, ct)));

app.MapPost("/v1/windows/iis/sites", async (SiteCreateRequest req, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.CreateSiteAsync(req, ct)));

app.MapDelete("/v1/windows/iis/sites/{siteName}", async (string siteName, bool? purge, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.DeleteSiteAsync(siteName, purge ?? false, ct)));

app.MapPut("/v1/windows/iis/sites/{siteName}/settings", async (string siteName, SiteSettingsUpdateRequest req, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.UpdateSiteSettingsAsync(siteName, req, ct)));

app.MapGet("/v1/windows/iis/sites/{siteName}/web-config", async (string siteName, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.GetWebConfigAsync(siteName, ct)));

app.MapPut("/v1/windows/iis/sites/{siteName}/web-config", async (string siteName, WebConfigUpdateRequest req, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.SaveWebConfigAsync(siteName, req, ct)));

app.MapGet("/v1/windows/iis/sites/{siteName}/logs", async (string siteName, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.GetSiteLogsAsync(siteName, ct)));

app.MapGet("/v1/windows/iis/sites/{siteName}/files", async (string siteName, string? path, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.ListSiteFilesAsync(siteName, path, ct)));

app.MapPost("/v1/windows/iis/sites/{siteName}/{action}", async (string siteName, string action, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.ControlSiteAsync(siteName, action, ct)));

app.MapPost("/v1/windows/iis/sites/{siteName}/deploy-zip", async (string siteName, HttpRequest request, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.DeployZipToSiteAsync(siteName, request.Body, ct)));

app.MapGet("/v1/windows/iis/sites/{siteName}/diagnose", async (string siteName, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.DiagnoseSiteAsync(siteName, ct)));

app.MapPost("/v1/windows/iis/apppools/{poolName}/recycle", async (string poolName, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.RecycleAppPoolAsync(poolName, ct)));

app.MapPut("/v1/windows/iis/apppools/{poolName}", async (string poolName, AppPoolUpdateRequest req, IisService iis, CancellationToken ct) =>
    Results.Ok(await iis.UpdateAppPoolAsync(poolName, req, ct)));

app.MapPost("/v1/windows/iis/config/rollback/{backupName}", async (string backupName, IisService iis, CancellationToken ct) =>
{
    await iis.RollbackIisConfigAsync(backupName, ct);
    return Results.Ok(new { ok = true, restored = backupName });
});

app.MapPost("/v1/windows/mssql/check", async (MssqlInstanceCheckRequest req, MssqlService mssql, CancellationToken ct) =>
    Results.Ok(await mssql.CheckInstanceAsync(req, ct)));

app.MapPost("/v1/windows/mssql/databases", async (MssqlCreateDbRequest req, MssqlService mssql, CancellationToken ct) =>
    Results.Ok(await mssql.CreateDatabaseAndUserAsync(req, ct)));

app.MapPost("/v1/windows/mssql/databases/drop", async (MssqlDropRequest req, MssqlService mssql, CancellationToken ct) =>
    Results.Ok(await mssql.DropDatabaseAsync(req, ct)));

app.MapPost("/v1/windows/mssql/backups", async (MssqlBackupRequest req, MssqlService mssql, CancellationToken ct) =>
    Results.Ok(await mssql.BackupDatabaseAsync(req, ct)));

app.MapPost("/v1/windows/mssql/restore-verify", async (MssqlRestoreVerifyRequest req, MssqlService mssql, CancellationToken ct) =>
    Results.Ok(await mssql.RestoreToDifferentDatabaseAsync(req, ct, req.KeepRestored)));

app.Run();
