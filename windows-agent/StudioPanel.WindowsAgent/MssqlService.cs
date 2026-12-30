using System.Security.Cryptography;
using Microsoft.Data.SqlClient;

namespace StudioPanel.WindowsAgent;

public sealed record MssqlInstanceCheckRequest(
    string ServerInstance,
    bool TrustServerCertificate = false,
    string? AdminUser = null,
    string? AdminPassword = null
);

public sealed record MssqlCreateDbRequest(
    string ServerInstance,
    string DatabaseName,
    string LoginName,
    string Password,
    string Collation = "Turkish_CI_AS",
    bool TrustServerCertificate = false,
    string? AdminUser = null,
    string? AdminPassword = null
);

public sealed record MssqlDropRequest(
    string ServerInstance, string DatabaseName, string LoginName,
    Guid? DatabaseGuid, string? LoginSid, bool TrustServerCertificate = false
);

public sealed record MssqlBackupRequest(
    string ServerInstance,
    string DatabaseName,
    bool TrustServerCertificate = false,
    string? AdminUser = null,
    string? AdminPassword = null
);

public sealed record MssqlRestoreVerifyRequest(
    string ServerInstance,
    string BackupFileName,
    string TargetDatabaseName,
    string? VerifyTable = null,
    bool KeepRestored = false,
    bool TrustServerCertificate = false,
    string? AdminUser = null,
    string? AdminPassword = null
);

/// <summary>
/// İsteğe bağlı Microsoft SQL Server yönetimi.
/// - Sistem veritabanlarını (master, model, msdb, tempdb) korur.
/// - Uygulamalara asla `sa` veya `sysadmin` vermez; yalnız kendi DB'sinde `db_owner` atar.
/// - Yedek yolunu sunucu tarafında sınırlar, var olan DB üzerine varsayılan olarak yazmaz.
/// - Geri yükleme doğrulamasında VERIFYONLY ile yetinmez: ayrı veritabanına gerçek geri yükleme yapıp okuma kanıtlar.
/// </summary>
public sealed class MssqlService(AgentConfig config)
{
    private static string BuildConnectionString(
        string serverInstance,
        string database,
        bool trustServerCert,
        string? user,
        string? password)
    {
        var csb = new SqlConnectionStringBuilder
        {
            DataSource = serverInstance,
            InitialCatalog = database,
            Encrypt = SqlConnectionEncryptOption.Optional,
            TrustServerCertificate = trustServerCert,
            ConnectTimeout = 15,
        };
        if (!string.IsNullOrWhiteSpace(user))
        {
            csb.UserID = user;
            csb.Password = password ?? "";
        }
        else
        {
            csb.IntegratedSecurity = true;
        }
        return csb.ConnectionString;
    }

    public async Task<object> CheckInstanceAsync(MssqlInstanceCheckRequest req, CancellationToken ct = default)
    {
        await using var conn = new SqlConnection(BuildConnectionString(req.ServerInstance, "master", req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
        await conn.OpenAsync(ct);

        await using var cmd = new SqlCommand("""
SELECT
  CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128)) AS ver,
  CAST(SERVERPROPERTY('Edition') AS NVARCHAR(128)) AS edition,
  CAST(SERVERPROPERTY('ServerName') AS NVARCHAR(128)) AS server_name,
  CAST(SERVERPROPERTY('Collation') AS NVARCHAR(128)) AS collation
""", conn);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        await reader.ReadAsync(ct);
        var version = reader.GetString(0);
        var edition = reader.GetString(1);
        var serverName = reader.GetString(2);
        var collation = reader.GetString(3);

        var major = int.TryParse(version.Split('.')[0], out var m) ? m : 0;
        var isExpress = edition.Contains("Express", StringComparison.OrdinalIgnoreCase);
        // Resmî Microsoft belgeleri: SQL Server 2022 Express (16.x) = 10 GB, SQL Server 2025 Express (17.x) = 50 GB.
        int? maxDbGb = isExpress ? (major >= 17 ? 50 : 10) : null;

        return new
        {
            ok = true,
            server_name = serverName,
            version,
            edition,
            collation,
            is_express = isExpress,
            max_db_size_gb = maxDbGb,
            express_buffer_pool_mb = isExpress ? 1410 : (int?)null,
            express_max_cores = isExpress ? 4 : (int?)null,
        };
    }

    public async Task<object> CreateDatabaseAndUserAsync(MssqlCreateDbRequest req, CancellationToken ct = default)
    {
        if (!Validators.IsValidSqlDatabaseName(req.DatabaseName))
            throw new InvalidOperationException("Geçersiz veya korumalı veritabanı adı.");
        if (!Validators.IsValidSqlLoginName(req.LoginName))
            throw new InvalidOperationException("Geçersiz veya korumalı SQL kullanıcı adı (sa / sysadmin kullanılamaz).");
        if (string.IsNullOrEmpty(req.Password) || req.Password.Length < 12)
            throw new InvalidOperationException("SQL kullanıcı parolası en az 12 karakter olmalıdır.");

        var dbIdent = Validators.QuoteSqlIdent(req.DatabaseName);
        var loginIdent = Validators.QuoteSqlIdent(req.LoginName);
        var safeCollation = System.Text.RegularExpressions.Regex.IsMatch(req.Collation, @"^[A-Za-z0-9_]+$") ? req.Collation : "Turkish_CI_AS";

        await using var conn = new SqlConnection(BuildConnectionString(req.ServerInstance, "master", req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
        await conn.OpenAsync(ct);

        await using (var exists = new SqlCommand("SELECT CASE WHEN DB_ID(@db) IS NOT NULL OR SUSER_ID(@login) IS NOT NULL THEN 1 ELSE 0 END", conn))
        {
            exists.Parameters.AddWithValue("@db", req.DatabaseName);
            exists.Parameters.AddWithValue("@login", req.LoginName);
            if (Convert.ToInt32(await exists.ExecuteScalarAsync(ct)) != 0)
                throw new InvalidOperationException("Veritabanı veya SQL kullanıcı adı zaten kullanımda.");
        }

        // Eşzamanlı oluşturmada yalnız başarılı CREATE işlemlerimizi geri al.
        await using var createDb = new SqlCommand($"CREATE DATABASE {dbIdent} COLLATE {safeCollation};", conn);
        await createDb.ExecuteNonQueryAsync(ct);
        var loginCreated = false;
        try
        {
            var escapedPwd = req.Password.Replace("'", "''");
            await using var createLogin = new SqlCommand($"CREATE LOGIN {loginIdent} WITH PASSWORD = N'{escapedPwd}', CHECK_POLICY = ON, DEFAULT_DATABASE = {dbIdent};", conn);
            await createLogin.ExecuteNonQueryAsync(ct);
            loginCreated = true;

            await using var dbConn = new SqlConnection(BuildConnectionString(req.ServerInstance, req.DatabaseName, req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
            await dbConn.OpenAsync(ct);
            await using (var grant = new SqlCommand($"""
IF USER_ID(@login) IS NULL CREATE USER {loginIdent} FOR LOGIN {loginIdent};
ALTER ROLE [db_owner] ADD MEMBER {loginIdent};
""", dbConn))
            {
                grant.Parameters.AddWithValue("@login", req.LoginName);
                await grant.ExecuteNonQueryAsync(ct);
            }

            // Uygulama hesabının sysadmin olmadığını kanıtla.
            await using var checkSys = new SqlCommand("SELECT IS_SRVROLEMEMBER('sysadmin', @login);", conn);
            checkSys.Parameters.AddWithValue("@login", req.LoginName);
            var isSysAdmin = Convert.ToInt32(await checkSys.ExecuteScalarAsync(ct)) == 1;
            if (isSysAdmin) throw new InvalidOperationException("Güvenlik ihlali: uygulama kullanıcısı sysadmin olamaz.");

            await using var identity = new SqlCommand("SELECT database_guid, CONVERT(varchar(172), SUSER_SID(@login), 2) FROM sys.database_recovery_status WHERE database_id = DB_ID(@db)", conn);
            identity.Parameters.AddWithValue("@db", req.DatabaseName);
            identity.Parameters.AddWithValue("@login", req.LoginName);
            await using var reader = await identity.ExecuteReaderAsync(ct);
            if (!await reader.ReadAsync(ct)) throw new InvalidOperationException("SQL kimliği okunamadı.");
            return new
            {
                ok = true,
                database = req.DatabaseName,
                database_guid = reader.GetGuid(0),
                login_sid = reader.GetString(1),
                login = req.LoginName,
                collation = safeCollation,
                role = "db_owner",
                is_sysadmin = false
            };
        }
        catch
        {
            await DropCreatedAsync(conn, dbIdent, loginCreated ? loginIdent : null);
            throw;
        }
    }

    private static async Task DropCreatedAsync(SqlConnection conn, string dbIdent, string? loginIdent)
    {
        await using var drop = new SqlCommand($"ALTER DATABASE {dbIdent} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE {dbIdent};", conn);
        await drop.ExecuteNonQueryAsync(CancellationToken.None);
        if (loginIdent != null)
        {
            await using var login = new SqlCommand($"DROP LOGIN {loginIdent};", conn);
            await login.ExecuteNonQueryAsync(CancellationToken.None);
        }
    }

    public async Task<object> DropDatabaseAsync(MssqlDropRequest req, CancellationToken ct)
    {
        if (!Validators.IsValidSqlDatabaseName(req.DatabaseName) || !Validators.IsValidSqlLoginName(req.LoginName))
            throw new InvalidOperationException("Geçersiz veya korumalı SQL kaynağı.");
        var db = Validators.QuoteSqlIdent(req.DatabaseName);
        var login = Validators.QuoteSqlIdent(req.LoginName);
        await using var conn = new SqlConnection(BuildConnectionString(req.ServerInstance, "master", req.TrustServerCertificate, null, null));
        await conn.OpenAsync(ct);
        // Eski kayıtlarda yalnız eşleşen varsayılan DB ve kullanıcı bağını kabul et.
        // SID kaydı olmayan eski login başka bir veritabanında da kullanılıyor olabilir.
        await using var check = new SqlCommand($"""
SELECT CASE
 WHEN DB_ID(@db) IS NULL THEN 0
 WHEN DB_ID(@db) <= 4 OR IS_SRVROLEMEMBER('sysadmin', @login) = 1 THEN -1
 WHEN @guid IS NOT NULL AND EXISTS (
   SELECT 1 FROM sys.database_recovery_status WHERE database_id = DB_ID(@db) AND database_guid = @guid
 ) AND CONVERT(varchar(172), SUSER_SID(@login), 2) = @sid THEN 1
 WHEN @guid IS NULL AND @sid IS NULL AND EXISTS (
   SELECT 1 FROM sys.sql_logins WHERE name = @login AND default_database_name = @db
 ) THEN 2 ELSE -1 END
""", conn);
        check.Parameters.AddWithValue("@db", req.DatabaseName);
        check.Parameters.AddWithValue("@login", req.LoginName);
        check.Parameters.Add("@guid", System.Data.SqlDbType.UniqueIdentifier).Value = (object?)req.DatabaseGuid ?? DBNull.Value;
        check.Parameters.Add("@sid", System.Data.SqlDbType.VarChar, 172).Value = (object?)req.LoginSid ?? DBNull.Value;
        var state = Convert.ToInt32(await check.ExecuteScalarAsync(ct));
        if (state == 2)
        {
            await using var mapped = new SqlCommand($"SELECT COUNT(*) FROM {db}.sys.database_principals WHERE name = @login AND sid = SUSER_SID(@login)", conn);
            mapped.Parameters.AddWithValue("@login", req.LoginName);
            if (Convert.ToInt32(await mapped.ExecuteScalarAsync(ct)) != 1) state = -1;
        }
        if (state < 0) throw new InvalidOperationException("SQL kaynağının sahipliği doğrulanamadı.");
        if (state > 0) await DropCreatedAsync(conn, db, state == 1 ? login : null);
        else if (req.LoginSid != null)
        {
            await using var retry = new SqlCommand($"IF CONVERT(varchar(172), SUSER_SID(@login), 2) = @sid AND IS_SRVROLEMEMBER('sysadmin', @login) = 0 DROP LOGIN {login}", conn);
            retry.Parameters.AddWithValue("@login", req.LoginName);
            retry.Parameters.AddWithValue("@sid", req.LoginSid);
            await retry.ExecuteNonQueryAsync(ct);
        }
        return new { ok = true };
    }

    public async Task<object> BackupDatabaseAsync(MssqlBackupRequest req, CancellationToken ct = default)
    {
        if (!Validators.IsValidSqlDatabaseName(req.DatabaseName))
            throw new InvalidOperationException("Geçersiz veya korumalı veritabanı adı.");

        Directory.CreateDirectory(config.BackupRoot);
        var fileName = $"{req.DatabaseName}-{DateTime.UtcNow:yyyyMMddHHmmss}.bak";
        var backupPath = Validators.ResolveSafeChildPath(config.BackupRoot, fileName);
        var dbIdent = Validators.QuoteSqlIdent(req.DatabaseName);

        await using var conn = new SqlConnection(BuildConnectionString(req.ServerInstance, "master", req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
        await conn.OpenAsync(ct);

        await using (var cmd = new SqlCommand($"BACKUP DATABASE {dbIdent} TO DISK = @path WITH INIT, FORMAT, CHECKSUM, STATS = 50;", conn))
        {
            cmd.CommandTimeout = 300;
            cmd.Parameters.AddWithValue("@path", backupPath);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        // .bak başlık incelemesi (RESTORE HEADERONLY)
        string? headerDb = null;
        string? finishDate = null;
        await using (var headerCmd = new SqlCommand("RESTORE HEADERONLY FROM DISK = @path;", conn))
        {
            headerCmd.Parameters.AddWithValue("@path", backupPath);
            await using var reader = await headerCmd.ExecuteReaderAsync(ct);
            if (await reader.ReadAsync(ct))
            {
                headerDb = reader["DatabaseName"]?.ToString();
                finishDate = reader["BackupFinishDate"]?.ToString();
            }
        }

        var fi = new FileInfo(backupPath);
        string sha256;
        await using (var fs = File.OpenRead(backupPath))
        {
            sha256 = Convert.ToHexStringLower(await SHA256.HashDataAsync(fs, ct));
        }

        return new
        {
            ok = true,
            database = req.DatabaseName,
            backup_file = fileName,
            size_bytes = fi.Length,
            sha256,
            header = new { database_name = headerDb, finish_date = finishDate }
        };
    }

    /// <summary>
    /// Yedeği mevcut veritabanının üzerine yazmadan FARKLI bir adla geri yükler (WITH MOVE)
    /// ve gerçek SQL sorgusuyla örnek satır okumasını doğrular.
    /// </summary>
    public async Task<object> RestoreToDifferentDatabaseAsync(MssqlRestoreVerifyRequest req, CancellationToken ct = default, bool keepRestored = false)
    {
        if (!Validators.IsValidBackupFileName(req.BackupFileName))
            throw new InvalidOperationException("Geçersiz yedek dosya adı.");
        if (!Validators.IsValidSqlDatabaseName(req.TargetDatabaseName))
            throw new InvalidOperationException("Geçersiz hedef veritabanı adı.");

        var backupPath = Validators.ResolveSafeChildPath(config.BackupRoot, req.BackupFileName);
        if (!File.Exists(backupPath)) throw new InvalidOperationException("Yedek dosyası sunucuda bulunamadı.");

        var targetIdent = Validators.QuoteSqlIdent(req.TargetDatabaseName);

        await using var conn = new SqlConnection(BuildConnectionString(req.ServerInstance, "master", req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
        await conn.OpenAsync(ct);

        // Var olan veritabanının üzerine varsayılan olarak yazma!
        await using (var existsCmd = new SqlCommand("SELECT DB_ID(@db);", conn))
        {
            existsCmd.Parameters.AddWithValue("@db", req.TargetDatabaseName);
            if (await existsCmd.ExecuteScalarAsync(ct) is not DBNull and not null)
                throw new InvalidOperationException($"Hedef veritabanı ({req.TargetDatabaseName}) zaten var; üzerine yazılmadı.");
        }

        // Mantıksal dosya adlarını ve varsayılan veri dizinini oku (WITH MOVE)
        var logicalFiles = new List<(string LogicalName, string Type)>();
        await using (var listCmd = new SqlCommand("RESTORE FILELISTONLY FROM DISK = @path;", conn))
        {
            listCmd.Parameters.AddWithValue("@path", backupPath);
            await using var reader = await listCmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                logicalFiles.Add((reader["LogicalName"].ToString()!, reader["Type"].ToString()!));
            }
        }
        if (logicalFiles.Count == 0) throw new InvalidOperationException("Yedek dosyası içinde veritabanı dosyası bulunamadı.");

        string defaultDataDir;
        await using (var pathCmd = new SqlCommand("SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS NVARCHAR(4000));", conn))
        {
            var rawVal = await pathCmd.ExecuteScalarAsync(ct);
            var rawDir = rawVal is DBNull or null ? null : rawVal.ToString();
            defaultDataDir = string.IsNullOrWhiteSpace(rawDir)
                ? Path.Combine(config.BackupRoot, "restored-data")
                : rawDir.Trim();
        }
        Directory.CreateDirectory(defaultDataDir);

        var moves = new List<string>();
        var idx = 0;
        foreach (var (logical, type) in logicalFiles)
        {
            var ext = type.Equals("L", StringComparison.OrdinalIgnoreCase) ? ".ldf" : (idx == 0 ? ".mdf" : $".ndf");
            var targetFile = Path.Combine(defaultDataDir, $"{req.TargetDatabaseName}_{idx}{ext}");
            moves.Add($"MOVE N'{logical.Replace("'", "''")}' TO N'{targetFile.Replace("'", "''")}'");
            idx++;
        }

        var restoreSql = $"RESTORE DATABASE {targetIdent} FROM DISK = @path WITH {string.Join(", ", moves)}, RECOVERY, STATS = 50;";
        await using (var restoreCmd = new SqlCommand(restoreSql, conn))
        {
            restoreCmd.CommandTimeout = 300;
            restoreCmd.Parameters.AddWithValue("@path", backupPath);
            await restoreCmd.ExecuteNonQueryAsync(ct);
        }

        var verified = false;
        try
        {
            // Gerçek geri yükleme sonrası okuma doğrulaması
            await using var verifyConn = new SqlConnection(BuildConnectionString(req.ServerInstance, req.TargetDatabaseName, req.TrustServerCertificate, req.AdminUser, req.AdminPassword));
            await verifyConn.OpenAsync(ct);
            int tableCount;
            await using (var tCmd = new SqlCommand("SELECT COUNT(*) FROM sys.tables;", verifyConn))
            {
                tableCount = Convert.ToInt32(await tCmd.ExecuteScalarAsync(ct));
            }
            int? sampleRows = null;
            if (!string.IsNullOrWhiteSpace(req.VerifyTable) && Validators.IsValidSqlDatabaseName(req.VerifyTable))
            {
                var tbl = Validators.QuoteSqlIdent(req.VerifyTable);
                await using var rCmd = new SqlCommand($"SELECT COUNT(*) FROM {tbl};", verifyConn);
                sampleRows = Convert.ToInt32(await rCmd.ExecuteScalarAsync(ct));
            }

            verified = true;
            return new
            {
                ok = true,
                kept = keepRestored,
                restored_database = req.TargetDatabaseName,
                table_count = tableCount,
                sample_row_count = sampleRows,
                verified_at = DateTime.UtcNow
            };
        }
        finally
        {
            if (!keepRestored || !verified) await DropCreatedAsync(conn, targetIdent, null);
        }
    }
}
