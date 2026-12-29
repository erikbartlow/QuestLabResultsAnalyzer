using System.Net;
using System.Net.Security;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using HttpProtocols = Microsoft.AspNetCore.Server.Kestrel.Core.HttpProtocols;
using MySqlConnector;
using QuestLabs;

var builder = WebApplication.CreateBuilder(args);
var password = builder.Configuration["Owner:Password"];
var patientKey = builder.Configuration["Owner:PatientKey"];
var connectionString = builder.Configuration.GetConnectionString("QuestLabs");
if (string.IsNullOrWhiteSpace(password) || password.Length < 24 ||
    string.IsNullOrWhiteSpace(patientKey) || patientKey.Length < 32 ||
    string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException("Configure Owner:Password (24+ characters), Owner:PatientKey (32+ characters) and ConnectionStrings:QuestLabs.");

var passwordDigest = SHA256.HashData(Encoding.UTF8.GetBytes(password));
var certificateDirectory = builder.Configuration["Lan:CertificateDirectory"];
var allowedLan = IPNetwork.Parse(builder.Configuration["Lan:Subnet"] ?? "192.168.0.0/24");
var router = IPAddress.Parse(builder.Configuration["Lan:Router"] ?? "192.168.0.1");
builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = QuestPdfReader.MaxBytes;
    if (certificateDirectory is { Length: > 0 })
    {
        var certificates = new LanCertificate(certificateDirectory);
        options.ListenAnyIP(8080);
        options.ListenAnyIP(8443, endpoint =>
        {
            endpoint.Protocols = HttpProtocols.Http1;
            endpoint.UseHttps(new TlsHandshakeCallbackOptions
            {
                OnConnection = _ => ValueTask.FromResult(new SslServerAuthenticationOptions
                {
                    ServerCertificateContext = certificates.Current()
                })
            });
        });
    }
});
builder.Services.AddSingleton(new LabStore(connectionString));
builder.Services.AddSingleton(new QuestPdfReader(Encoding.UTF8.GetBytes(patientKey)));
builder.Services.AddRazorPages();
builder.Services.AddAntiforgery(options =>
{
    options.HeaderName = "X-Quest-CSRF";
    options.Cookie.Name = "quest-csrf";
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
});
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(options =>
{
    options.LoginPath = "/Login";
    options.Cookie.Name = "quest-owner";
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
    options.ExpireTimeSpan = TimeSpan.FromHours(8);
    options.SlidingExpiration = false;
    options.Events.OnValidatePrincipal = context =>
    {
        var version = context.Principal?.FindFirstValue("password-version");
        if (version != PasswordVersion())
            context.RejectPrincipal();
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToLogin = context =>
    {
        if (context.Request.Path.StartsWithSegments("/api"))
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        else
            context.Response.Redirect("/Login");
        return Task.CompletedTask;
    };
});
builder.Services.AddAuthorizationBuilder().SetFallbackPolicy(
    new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());
if (builder.Configuration["KeyDirectory"] is { Length: > 0 } keyDirectory)
    builder.Services.AddDataProtection().PersistKeysToFileSystem(new DirectoryInfo(keyDirectory)).SetApplicationName("QuestLabs");
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddFixedWindowLimiter("login", limiter =>
    {
        limiter.PermitLimit = 8;
        limiter.Window = TimeSpan.FromMinutes(1);
    });
    options.AddConcurrencyLimiter("upload", limiter => limiter.PermitLimit = 1);
});

var app = builder.Build();
app.Use(async (context, next) =>
{
    if (certificateDirectory is { Length: > 0 } && !context.Request.Path.StartsWithSegments("/health"))
    {
        var remote = context.Connection.RemoteIpAddress;
        if (remote?.IsIPv4MappedToIPv6 == true)
            remote = remote.MapToIPv4();
        if (!context.Request.IsHttps || remote is null || !allowedLan.Contains(remote) || remote.Equals(router))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
    }
    context.Response.Headers.CacheControl = "no-store";
    context.Response.Headers.XContentTypeOptions = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    context.Response.Headers.ContentSecurityPolicy =
        "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'";
    try
    {
        await next(context);
    }
    catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
    {
        context.Abort();
    }
    catch (Exception ex)
    {
        // Provider and PDF exceptions can contain credentials or report content.
        var databaseException = ex as MySqlException ?? ex.InnerException as MySqlException;
        app.Logger.LogError("Request failed ({ExceptionType}, database status {DatabaseStatus}).",
            ex.GetType().Name, databaseException?.Number);
        if (context.Response.HasStarted)
        {
            context.Abort();
            return;
        }
        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        await context.Response.WriteAsJsonAsync(new { error = "The lab workspace is temporarily unavailable." });
    }
});
app.UseStaticFiles();
app.UseRouting();
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();
app.UseAntiforgery();
app.MapRazorPages();

app.MapPost("/session/login", async (HttpContext context, IAntiforgery antiforgery) =>
{
    if (!await antiforgery.IsRequestValidAsync(context))
        return Results.BadRequest("Refresh the sign-in page and try again.");
    var form = await context.Request.ReadFormAsync(context.RequestAborted);
    var supplied = SHA256.HashData(Encoding.UTF8.GetBytes(form["password"].ToString()));
    if (!CryptographicOperations.FixedTimeEquals(supplied, passwordDigest))
        return Results.Redirect("/Login?invalid=true");
    var principal = new ClaimsPrincipal(new ClaimsIdentity(
        [new Claim(ClaimTypes.Name, "Owner"), new Claim("password-version", PasswordVersion())],
        CookieAuthenticationDefaults.AuthenticationScheme));
    await context.SignInAsync(principal);
    return Results.Redirect("/");
}).AllowAnonymous().RequireRateLimiting("login");

app.MapPost("/session/logout", async (HttpContext context, IAntiforgery antiforgery) =>
{
    if (!await antiforgery.IsRequestValidAsync(context))
        return Results.BadRequest("Refresh the page and try again.");
    await context.SignOutAsync();
    return Results.Redirect("/Login");
});

app.MapGet("/health/live", () => Results.Ok()).AllowAnonymous();
app.MapGet("/health/ready", async (LabStore store, CancellationToken cancellationToken) =>
{
    await store.CheckAsync(cancellationToken);
    return Results.Ok();
}).AllowAnonymous();

app.MapGet("/api/reports", (LabStore store, CancellationToken cancellationToken) => store.ListAsync(cancellationToken));
app.MapPost("/api/reports", async (HttpContext context, IAntiforgery antiforgery, QuestPdfReader reader, LabStore store) =>
{
    var request = context.Request;
    var cancellationToken = context.RequestAborted;
    if (!await antiforgery.IsRequestValidAsync(context))
        return Results.Json(new { error = "Refresh the workspace and try again." }, statusCode: 400);
    if (request.ContentType != "application/pdf")
        return Results.Json(new { error = "Choose a PDF report." }, statusCode: 415);
    if (request.ContentLength is > QuestPdfReader.MaxBytes)
        return Results.Json(new { error = "Reports must be 10 MB or smaller." }, statusCode: 413);

    byte[] bytes;
    try
    {
        using var buffer = new MemoryStream();
        await request.Body.CopyToAsync(buffer, cancellationToken);
        bytes = buffer.ToArray();
        CryptographicOperations.ZeroMemory(buffer.GetBuffer().AsSpan(0, (int)buffer.Length));
    }
    catch (BadHttpRequestException ex) when (ex.StatusCode == 413)
    {
        return Results.Json(new { error = "Reports must be 10 MB or smaller." }, statusCode: 413);
    }

    ParsedReport parsed;
    try
    {
        parsed = reader.Read(bytes, cancellationToken);
    }
    catch (ReportFormatException ex)
    {
        return Results.Json(new { error = ex.Message }, statusCode: 422);
    }
    catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
    {
        app.Logger.LogInformation("PDF rejected ({ExceptionType}).", ex.GetType().Name);
        return Results.Json(new { error = "The PDF could not be read. Choose an unencrypted, text-based Quest patient report." }, statusCode: 422);
    }
    finally
    {
        CryptographicOperations.ZeroMemory(bytes);
    }

    try
    {
        var (id, duplicate) = await store.SaveAsync(parsed, cancellationToken);
        return Results.Ok(new { id, duplicate, resultCount = parsed.Report.Results.Count });
    }
    catch (PatientMismatchException ex)
    {
        return Results.Json(new { error = ex.Message }, statusCode: 409);
    }
}).RequireRateLimiting("upload");

app.Run();

string PasswordVersion() => Convert.ToHexString(
    HMACSHA256.HashData(Encoding.UTF8.GetBytes(patientKey), passwordDigest));
