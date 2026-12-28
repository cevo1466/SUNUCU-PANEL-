import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  clearGitHubTokenCache,
  GitHubAppError,
  listInstallationRepos,
  mintInstallationToken,
  signGitHubAppJwt,
  validateRsaPrivateKey,
} from "./github-app.js";

/**
 * GitHub App RS256 JWT imzalama, kısa ömürlü kurulum belirteci önbelleği ve
 * depo listeleme self-testi (yerel sahte GitHub API sunucusuyla).
 */
export async function runGitHubAppSelfTest(): Promise<void> {
  clearGitHubTokenCache();
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  validateRsaPrivateKey(privateKey);
  assert.throws(() => validateRsaPrivateKey("not-a-pem"), GitHubAppError);

  const jwt = signGitHubAppJwt("123456", privateKey, 1_700_000_000);
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg: string; typ: string };
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { iss: string; iat: number; exp: number };
  assert.equal(header.alg, "RS256");
  assert.equal(payload.iss, "123456");
  assert.equal(payload.exp - payload.iat, 600);
  const verified = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], "base64url"),
  );
  assert.equal(verified, true, "RS256 imzası açık anahtarla doğrulanmalı");

  let tokenCalls = 0;
  const mockGitHub = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    if (req.method === "POST" && req.url === "/app/installations/999/access_tokens") {
      tokenCalls += 1;
      const bearer = auth.replace(/^Bearer /, "");
      const [h, p, s] = bearer.split(".");
      const ok = Boolean(h && p && s && crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url")));
      if (!ok) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ message: "Bad JWT" }));
        return;
      }
      res.writeHead(201, { "content-type": "application/json" }).end(
        JSON.stringify({ token: "ghs_test_ephemeral_token_001", expires_at: new Date(Date.now() + 3600_000).toISOString() }),
      );
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/installation/repositories")) {
      if (auth !== "Bearer ghs_test_ephemeral_token_001") {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ message: "Unauthorized" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          repositories: [
            { full_name: "ornek/gizli-web", default_branch: "main", private: true, owner: { login: "ornek" } },
            { full_name: "ornek/acik-site", default_branch: "master", private: false, owner: { login: "ornek" } },
          ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => mockGitHub.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(mockGitHub.address() as AddressInfo).port}`;
    const cfg = { app_id: "123456", installation_id: "999", private_key_pem: privateKey };
    const t1 = await mintInstallationToken(cfg, base);
    assert.equal(t1.token, "ghs_test_ephemeral_token_001");
    // Önbellekten gelmeli, ikinci HTTP çağrısı yapılmamalı
    const t2 = await mintInstallationToken(cfg, base);
    assert.equal(t2.token, t1.token);
    assert.equal(tokenCalls, 1);
    // Aynı numaraları başka anahtarla kaydeden biri önbellekteki belirteci almamalı.
    const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    await assert.rejects(mintInstallationToken({ ...cfg, private_key_pem: stranger }, base));

    const listed = await listInstallationRepos(cfg, base);
    assert.equal(listed.account_login, "ornek");
    assert.equal(listed.repositories.length, 2);
    assert.equal(listed.repositories[0].full_name, "ornek/acik-site");
    assert.equal(listed.repositories[1].private, true);

    console.log("✓ GitHub App self-test geçti (RS256 JWT doğrulama, kurulum belirteci önbelleği, depo listeleme)");
  } finally {
    clearGitHubTokenCache();
    await new Promise<void>((resolve) => mockGitHub.close(() => resolve()));
  }
}
