var app = WebApplication.CreateBuilder(args).Build();
app.MapGet("/", () => Results.Text("webtwo"));
app.Run();
