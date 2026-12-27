#!/usr/bin/env node
// Telefonunu ve kurtarma kodlarını kaybeden yönetici için: iki adımlı girişi
// kapatır ve hesabın açık oturumlarını sonlandırır. Parola değişmez.
import { Client } from "pg";

const [email] = process.argv.slice(2);
if (!email || !process.env.DATABASE_URL) {
  console.error("Kullanım: reset-two-factor.mjs <e-posta>");
  process.exit(2);
}
const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  const { rows } = await client.query(
    `UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL
      WHERE email = $1 RETURNING id`,
    [email],
  );
  if (!rows[0]) {
    console.error("Bu e-postayla panel hesabı yok.");
    process.exitCode = 1;
  } else {
    await client.query("DELETE FROM user_recovery_codes WHERE user_id = $1", [rows[0].id]);
    await client.query("DELETE FROM sessions WHERE user_id = $1", [rows[0].id]);
    await client.query(
      "INSERT INTO audit_events (kind, user_id, actor, action, outcome) VALUES ('auth', $1, 'sunucu', '2fa.reset', 'ok')",
      [rows[0].id],
    );
    console.log("İki adımlı giriş kapatıldı. Parolayla girip yeniden kurabilirsiniz.");
  }
  await client.query("COMMIT");
} finally {
  await client.end();
}
