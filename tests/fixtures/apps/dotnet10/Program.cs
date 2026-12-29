using Microsoft.AspNetCore.DataProtection;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddDataProtection().SetApplicationName("studio-sample");

var app = builder.Build();
var version = Environment.GetEnvironmentVariable("APP_VERSION") ?? "v1";
var uploadDir = Environment.GetEnvironmentVariable("UPLOAD_DIR") ?? "/app/uploads";

app.MapGet("/", (HttpContext ctx) =>
{
    var uid = Environment.GetEnvironmentVariable("UID") ?? "";
    if (string.IsNullOrEmpty(uid) && File.Exists("/proc/self/status"))
    {
        var line = File.ReadLines("/proc/self/status").FirstOrDefault(l => l.StartsWith("Uid:"));
        if (line is not null) uid = line.Split('\t', StringSplitOptions.RemoveEmptyEntries).ElementAtOrDefault(1) ?? "";
    }
    return Results.Text($"dotnet10-{version}|uid={uid}|scheme={ctx.Request.Scheme}|host={ctx.Request.Host}");
});

app.MapGet("/health", () =>
{
    if (Environment.GetEnvironmentVariable("FAIL_HEALTH") == "1")
    {
        return Results.StatusCode(503);
    }
    return Results.Text("ok");
});

app.MapGet("/session/issue", (IDataProtectionProvider dp, string? user) =>
{
    var protector = dp.CreateProtector("StudioPanel.Session.v1");
    var payload = $"user:{user ?? "tester"}";
    var token = protector.Protect(payload);
    return Results.Text(token);
});

app.MapGet("/session/verify", (IDataProtectionProvider dp, string token) =>
{
    var protector = dp.CreateProtector("StudioPanel.Session.v1");
    try
    {
        var plain = protector.Unprotect(token);
        return Results.Text($"valid:{plain}");
    }
    catch
    {
        return Results.StatusCode(401);
    }
});

app.MapPost("/uploads", async (HttpRequest req) =>
{
    Directory.CreateDirectory(uploadDir);
    using var reader = new StreamReader(req.Body);
    var body = await reader.ReadToEndAsync();
    var target = Path.Combine(uploadDir, "note.txt");
    await File.WriteAllTextAsync(target, body);
    return Results.Text("saved");
});

app.MapGet("/uploads", async () =>
{
    var target = Path.Combine(uploadDir, "note.txt");
    if (!File.Exists(target)) return Results.NotFound("missing");
    return Results.Text(await File.ReadAllTextAsync(target));
});

app.Run();
