using SharedLib;
var app = WebApplication.CreateBuilder(args).Build();
app.MapGet("/", () => Results.Text($"webone:{Greeter.Label()}"));
app.Run();
