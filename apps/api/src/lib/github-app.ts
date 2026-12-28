import crypto from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { secretBox } from "./secret-box.js";

const box = secretBox("panel-secret.key");
const DEFAULT_GITHUB_API = "https://api.github.com";

export interface GitHubAppRow {
  id: number;
  /** Bağlantının sahibi. NULL = yönetici; müşteri uygulamasında kullanılamaz. */
  user_id: number | null;
  name: string;
  app_id: string;
  installation_id: string;
  private_key_encrypted: string;
  webhook_secret_encrypted: string | null;
  account_login: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicGitHubApp {
  id: number;
  user_id: number | null;
  name: string;
  app_id: string;
  installation_id: string;
  account_login: string | null;
  has_webhook_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface GitHubAppRepo {
  full_name: string;
  default_branch: string;
  private: boolean;
}

export class GitHubAppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function validateRsaPrivateKey(pem: string): void {
  try {
    const key = crypto.createPrivateKey(pem);
    if (key.asymmetricKeyType !== "rsa") {
      throw new Error("RSA özel anahtarı gerekli.");
    }
  } catch {
    throw new GitHubAppError(400, "Geçerli bir GitHub App RSA özel anahtarı (.pem) yapıştırın.");
  }
}

export const githubAppCreateSchema = z.object({
  name: z.string().trim().min(2, "Bağlantı adı en az 2 karakter olmalı.").max(80),
  app_id: z.string().trim().regex(/^\d{1,20}$/, "GitHub App ID yalnızca rakamlardan oluşmalı."),
  installation_id: z.string().trim().regex(/^\d{1,20}$/, "Installation ID yalnızca rakamlardan oluşmalı."),
  private_key: z.string().trim().min(100, "RSA özel anahtar (.pem) gerekli.").max(16_384),
  webhook_secret: z.string().trim().max(256).nullish().transform((v) => v || null),
});

export function toPublicGitHubApp(row: GitHubAppRow): PublicGitHubApp {
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    app_id: row.app_id,
    installation_id: row.installation_id,
    account_login: row.account_login,
    has_webhook_secret: row.webhook_secret_encrypted !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const sealGitHubSecret = (value: string): string => box.encrypt(value);
export const openGitHubSecret = (value: string): string => box.decrypt(value);

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** GitHub App için 9 dakikalık RS256 JWT üretir (harici bağımlılık yok). */
export function signGitHubAppJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId }));
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKeyPem).toString("base64url");
  return `${signingInput}.${signature}`;
}

const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();

/** Belirli bir GitHub App kurulumu için kısa ömürlü (1 saat) salt okunur belirteç üretir. */
export async function mintInstallationToken(
  config: { app_id: string; installation_id: string; private_key_pem: string },
  apiBaseUrl = process.env.GITHUB_API_URL ?? DEFAULT_GITHUB_API,
): Promise<{ token: string; expires_at: string }> {
  // Anahtar da kimliğin parçasıdır: numaralar gizli değildir; yalnız onları bilen biri
  // kendi anahtarıyla kaydolup başkasının belirtecini önbellekten alamasın.
  const keyHash = crypto.createHash("sha256").update(config.private_key_pem).digest("hex");
  const cacheKey = `${apiBaseUrl}|${config.app_id}|${config.installation_id}|${keyHash}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - Date.now() > 5 * 60_000) {
    return { token: cached.token, expires_at: new Date(cached.expiresAtMs).toISOString() };
  }

  const jwt = signGitHubAppJwt(config.app_id, config.private_key_pem);
  const url = `${apiBaseUrl.replace(/\/$/, "")}/app/installations/${encodeURIComponent(config.installation_id)}/access_tokens`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "Studio-Panel",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new GitHubAppError(502, `GitHub API'ye ulaşılamadı: ${(err as Error).message}`);
  }

  const data = (await response.json().catch(() => null)) as { token?: string; expires_at?: string; message?: string } | null;
  if (!response.ok || !data?.token) {
    throw new GitHubAppError(
      response.status === 401 || response.status === 404 ? 401 : 502,
      `GitHub App belirteci alınamadı (${response.status}): ${data?.message ?? "kimlik bilgilerini kontrol edin."}`,
    );
  }

  const expiresAtMs = data.expires_at ? Date.parse(data.expires_at) : Date.now() + 55 * 60_000;
  tokenCache.set(cacheKey, { token: data.token, expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 55 * 60_000 });
  return { token: data.token, expires_at: data.expires_at ?? new Date(Date.now() + 55 * 60_000).toISOString() };
}

export async function listInstallationRepos(
  config: { app_id: string; installation_id: string; private_key_pem: string },
  apiBaseUrl = process.env.GITHUB_API_URL ?? DEFAULT_GITHUB_API,
): Promise<{ account_login: string | null; repositories: GitHubAppRepo[] }> {
  const { token } = await mintInstallationToken(config, apiBaseUrl);
  const url = `${apiBaseUrl.replace(/\/$/, "")}/installation/repositories?per_page=100`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "Studio-Panel",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new GitHubAppError(502, `GitHub depo listesi alınamadı: ${(err as Error).message}`);
  }
  const data = (await response.json().catch(() => null)) as {
    repositories?: Array<{ full_name?: string; default_branch?: string; private?: boolean; owner?: { login?: string } }>;
    message?: string;
  } | null;
  if (!response.ok || !Array.isArray(data?.repositories)) {
    throw new GitHubAppError(502, `GitHub depo listesi okunamadı (${response.status}): ${data?.message ?? "yetkileri kontrol edin."}`);
  }
  const repositories: GitHubAppRepo[] = data.repositories
    .filter((repo): repo is { full_name: string; default_branch?: string; private?: boolean; owner?: { login?: string } } => typeof repo.full_name === "string")
    .map((repo) => ({
      full_name: repo.full_name,
      default_branch: repo.default_branch ?? "main",
      private: Boolean(repo.private),
    }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const firstOwner = data.repositories[0]?.owner?.login ?? repositories[0]?.full_name.split("/")[0] ?? null;
  return { account_login: firstOwner, repositories };
}

export async function getGitHubApp(pg: Pool, id: number): Promise<GitHubAppRow | null> {
  const { rows } = await pg.query<GitHubAppRow>("SELECT * FROM github_apps WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/** GitHub App kimliğinden kısa ömürlü kurulum belirteci üretir. */
export async function mintTokenForGitHubAppId(pg: Pool, githubAppId: number): Promise<string> {
  const row = await getGitHubApp(pg, githubAppId);
  if (!row) throw new GitHubAppError(404, "Seçilen GitHub App bağlantısı bulunamadı.");
  const { token } = await mintInstallationToken({
    app_id: row.app_id,
    installation_id: row.installation_id,
    private_key_pem: openGitHubSecret(row.private_key_encrypted),
  });
  return token;
}

export function clearGitHubTokenCache(): void {
  tokenCache.clear();
}
