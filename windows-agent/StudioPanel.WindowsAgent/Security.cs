using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace StudioPanel.WindowsAgent;

public static partial class Validators
{
    [GeneratedRegex(@"^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$")]
    private static partial Regex SiteNameRegex();

    [GeneratedRegex(@"^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$")]
    private static partial Regex PoolNameRegex();

    [GeneratedRegex(@"^[a-zA-Z][a-zA-Z0-9_]{1,62}$")]
    private static partial Regex SqlIdentifierRegex();

    [GeneratedRegex(@"^[a-zA-Z0-9._-]{1,120}\.bak$")]
    private static partial Regex BackupFileRegex();

    [GeneratedRegex(@"^[a-zA-Z0-9][a-zA-Z0-9.-]{1,252}$")]
    private static partial Regex HostnameRegex();

    private static readonly HashSet<string> SystemDatabases = new(StringComparer.OrdinalIgnoreCase)
    {
        "master", "model", "msdb", "tempdb", "distribution", "reportserver", "reportservertempdb"
    };

    private static readonly HashSet<string> ReservedLogins = new(StringComparer.OrdinalIgnoreCase)
    {
        "sa", "dbo", "guest", "information_schema", "sys", "public", "nt authority\\system"
    };

    public static bool IsValidSiteName(string? value) => !string.IsNullOrWhiteSpace(value) && SiteNameRegex().IsMatch(value);
    public static bool IsValidPoolName(string? value) => !string.IsNullOrWhiteSpace(value) && PoolNameRegex().IsMatch(value);
    public static bool IsValidHostname(string? value) => !string.IsNullOrWhiteSpace(value) && HostnameRegex().IsMatch(value);
    public static bool IsValidBackupFileName(string? value) => !string.IsNullOrWhiteSpace(value) && BackupFileRegex().IsMatch(value);

    public static bool IsValidSqlDatabaseName(string? value) =>
        !string.IsNullOrWhiteSpace(value) && SqlIdentifierRegex().IsMatch(value) && !SystemDatabases.Contains(value);

    public static bool IsValidSqlLoginName(string? value) =>
        !string.IsNullOrWhiteSpace(value) && SqlIdentifierRegex().IsMatch(value) && !ReservedLogins.Contains(value);

    public static string QuoteSqlIdent(string ident) => "[" + ident.Replace("]", "]]") + "]";

    /// <summary>
    /// Windows yol sınırını doğrular: kök dizin dışına çıkışı (`..`) ve NTFS reparse-point / junction
    /// yönlendirmelerini engeller.
    /// </summary>
    public static string ResolveSafeChildPath(string allowedRoot, string relativeOrName)
    {
        var rootFull = Path.GetFullPath(allowedRoot);
        if (!rootFull.EndsWith(Path.DirectorySeparatorChar))
            rootFull += Path.DirectorySeparatorChar;

        if (string.IsNullOrWhiteSpace(relativeOrName) || relativeOrName.Contains('\0') || Path.IsPathRooted(relativeOrName))
            throw new InvalidOperationException("Geçersiz Windows yolu.");

        var normalized = relativeOrName.Replace('/', Path.DirectorySeparatorChar);
        var candidate = Path.GetFullPath(Path.Combine(rootFull, normalized));
        if (!candidate.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Hedef yol izin verilen hesap dizininin dışına çıkıyor.");

        // Yol üzerindeki mevcut her dizinde ReparsePoint (junction/symlink) kontrolü.
        var dir = candidate;
        while (dir.Length >= rootFull.Length)
        {
            if (Directory.Exists(dir) || File.Exists(dir))
            {
                var attrs = File.GetAttributes(dir);
                if ((attrs & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidOperationException("Güvenlik nedeniyle sembolik bağ / junction içeren yol reddedildi.");
            }
            var parent = Path.GetDirectoryName(dir);
            if (string.IsNullOrEmpty(parent) || parent.Equals(dir, StringComparison.OrdinalIgnoreCase)) break;
            dir = parent;
        }
        return candidate;
    }

    public static bool FixedTimeEquals(string expected, string? actual)
    {
        if (actual is null) return false;
        var a = Encoding.UTF8.GetBytes(expected);
        var b = Encoding.UTF8.GetBytes(actual);
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }
}

public sealed class AgentConfig
{
    public string AuthToken { get; init; } = "";
    public string SiteRootBase { get; init; } = @"C:\inetpub\studio-sites";
    public string BackupRoot { get; init; } = @"C:\ProgramData\StudioPanel\sql-backups";
    public string ConfigBackupRoot { get; init; } = @"C:\ProgramData\StudioPanel\iis-backups";
    public string? ExpectedClientThumbprint { get; init; }
    public bool RequireClientCert { get; init; } = true;
}
