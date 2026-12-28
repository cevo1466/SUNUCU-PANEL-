#!/usr/bin/env node
// İlk yönetici hesabını açar. Parola işlem listesinde görünmesin diye standart
// girdiden okunur. Hesap zaten varsa hiçbir şey değişmez.
//
//   seed-admin.mjs <e-posta> <kullanıcı-adı>   standart girdi: parola
//   seed-admin.mjs --json                      standart girdi: {email, username, password,
//                                              totp_secret?, recovery_codes?}; panel kullanıcısıyla çalışır
//   seed-admin.mjs --exists <e-posta>          hesap varsa 0 ile çıkar
import crypto from "node:crypto";
import { Client } from "pg";
import { hash } from "@node-rs/argon2";

const args = process.argv.slice(2);
if (args.length !== (args[0] === "--json" ? 1 : 2) || !process.env.DATABASE_URL) {
  console.error("Kullanım: seed-admin.mjs <email> <username> | --json (parola stdin) | --exists <email>");
  process.exit(2);
}

async function readInput() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk.toString();
  return text;
}

let account;
if (args[0] === "--json") account = JSON.parse(await readInput());
else if (args[0] === "--exists") account = { email: args[1] };
else account = { email: args[0], username: args[1], password: (await readInput()).replace(/\r?\n$/, "") };
if (args[0] !== "--exists" && !account.password) {
  console.error("Yönetici parolası boş olamaz.");
  process.exit(2);
}

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const { rows } = await client.query("SELECT id FROM users WHERE email = $1", [account.email]);
  if (args[0] === "--exists") {
    process.exitCode = rows.length ? 0 : 1;
  } else if (rows.length) {
    console.log("Yönetici hesabı zaten var; parola değiştirilmedi.");
  } else {
    let secret = null;
    if (account.totp_secret) {
      const { secretBox } = await import("../../apps/api/dist/lib/secret-box.js");
      secret = secretBox("panel-secret.key").encrypt(account.totp_secret);
    }
    await client.query("BEGIN");
    const { rows: created } = await client.query(
      `INSERT INTO users (username, email, password_hash, role, totp_secret_enc, totp_enabled_at)
       VALUES ($1, $2, $3, 'admin', $4, CASE WHEN $4::text IS NULL THEN NULL ELSE NOW() END) RETURNING id`,
      [account.username, account.email, await hash(account.password), secret],
    );
    if (secret) {
      // Panelle aynı biçim (lib/two-factor.ts): tiresiz kodun SHA-256 özeti.
      const hashes = account.recovery_codes.map((code) =>
        crypto.createHash("sha256").update(code.replaceAll("-", "")).digest("hex"));
      await client.query("INSERT INTO user_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])", [created[0].id, hashes]);
    }
    await client.query("COMMIT");
    console.log("Yönetici hesabı oluşturuldu.");
  }
} finally {
  await client.end();
}
