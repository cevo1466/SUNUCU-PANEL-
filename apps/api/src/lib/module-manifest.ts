import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * İmzalı modül manifest ve paket bütünlüğü doğrulaması.
 *
 * - Üretimde yalnız burada sabitlenmiş (pinned) Ed25519 genel anahtarları güvenilir sayılır.
 * - İmzalama özel anahtarları ASLA depoya konmaz.
 * - Geliştirme anahtarları üretim ortamında reddedilir (yalnız açık test çağrısında izin verilir).
 */

export const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const moduleArtifactSchema = z.object({
  filename: z.string().regex(SAFE_FILENAME_RE, "Güvensiz paket dosya adı."),
  url: z.string().url("Geçersiz paket indirme adresi.").optional(),
  sha256: z.string().toLowerCase().regex(SHA256_RE, "Geçersiz SHA-256 özeti."),
  size_bytes: z.number().int().positive(),
});

export const moduleManifestSchema = z.object({
  schema_version: z.literal(1),
  module_id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/),
  version: z.string().regex(SEMVER_RE),
  min_core_version: z.string().regex(SEMVER_RE),
  max_core_version: z.string().regex(SEMVER_RE).optional(),
  target_platform: z.enum(["linux-host", "linux-container", "windows-agent"]),
  published_at: z.string().min(10).max(40),
  key_id: z.string().min(2).max(64),
  artifacts: z.array(moduleArtifactSchema).min(1).max(20),
  signature: z.string().min(32).max(512),
});

export type ModuleManifest = z.infer<typeof moduleManifestSchema>;

export interface TrustedPublicKey {
  publicKeyPem: string;
  dev?: boolean;
}

/**
 * Üretim imzalama genel anahtarları (SPKI PEM).
 * Özel anahtarlar yalnızca dış/CI gizli kasasında tutulur; depoya yazılmaz.
 */
export const TRUSTED_PROD_PUBLIC_KEYS: Readonly<Record<string, TrustedPublicKey>> = Object.freeze({});

export function parseSemver(value: string): [number, number, number] {
  const match = SEMVER_RE.exec(value.trim());
  if (!match) throw new Error(`Geçersiz sürüm biçimi: ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** İmza girdisi: `signature` dışındaki tüm alanların deterministik JSON serileştirmesi. */
function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function canonicalManifestPayload(manifest: Omit<ModuleManifest, "signature"> & { signature?: string }): Buffer {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest)) {
    if (k !== "signature" && v !== undefined) rest[k] = v;
  }
  return Buffer.from(JSON.stringify(canonicalizeValue(rest)), "utf8");
}

export interface VerifyManifestOptions {
  coreVersion: string;
  artifactDir?: string;
  /** Yalnız testlerde dış genel anahtar enjekte etmek için. */
  extraKeys?: Record<string, TrustedPublicKey>;
  /** Üretimde her zaman false; geliştirme anahtarlarına yalnız izole testte izin verilir. */
  allowDevKeys?: boolean;
}

export interface VerifiedManifestResult {
  ok: true;
  manifest: ModuleManifest;
  keyId: string;
  devKey: boolean;
}

export class ManifestVerificationError extends Error {
  constructor(
    message: string,
    public code:
      | "invalid_schema"
      | "incompatible_core"
      | "unknown_key"
      | "dev_key_rejected"
      | "invalid_signature"
      | "missing_artifact"
      | "corrupt_artifact",
  ) {
    super(message);
  }
}

export async function verifyModuleManifest(
  raw: unknown,
  options: VerifyManifestOptions,
): Promise<VerifiedManifestResult> {
  const parsed = moduleManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ManifestVerificationError("Modül manifest biçimi geçersiz.", "invalid_schema");
  }
  const manifest = parsed.data;

  if (compareSemver(options.coreVersion, manifest.min_core_version) < 0) {
    throw new ManifestVerificationError(
      `Bu modül sürümü en az çekirdek ${manifest.min_core_version} gerektirir (mevcut: ${options.coreVersion}).`,
      "incompatible_core",
    );
  }
  if (manifest.max_core_version && compareSemver(options.coreVersion, manifest.max_core_version) > 0) {
    throw new ManifestVerificationError(
      `Bu modül sürümü en fazla çekirdek ${manifest.max_core_version} ile uyumludur (mevcut: ${options.coreVersion}).`,
      "incompatible_core",
    );
  }

  const allKeys: Record<string, TrustedPublicKey> = {
    ...TRUSTED_PROD_PUBLIC_KEYS,
    ...(options.extraKeys ?? {}),
  };
  const key = allKeys[manifest.key_id];
  if (!key) {
    throw new ManifestVerificationError(`Güvenilir imzalama anahtarı bulunamadı: ${manifest.key_id}`, "unknown_key");
  }
  const isDev = key.dev === true;
  if (isDev && options.allowDevKeys !== true) {
    throw new ManifestVerificationError("Geliştirme imzalama anahtarı üretim ortamında kabul edilmez.", "dev_key_rejected");
  }

  let sigBytes: Buffer;
  try {
    sigBytes = Buffer.from(manifest.signature, "base64");
  } catch {
    throw new ManifestVerificationError("Manifest imzası çözülemedi.", "invalid_signature");
  }
  if (sigBytes.length !== 64) {
    throw new ManifestVerificationError("Manifest Ed25519 imzası geçersiz.", "invalid_signature");
  }

  let valid = false;
  try {
    valid = crypto.verify(null, canonicalManifestPayload(manifest), key.publicKeyPem, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new ManifestVerificationError("Manifest Ed25519 imzası doğrulanamadı.", "invalid_signature");
  }

  if (options.artifactDir) {
    const baseDir = await fs.realpath(options.artifactDir);
    for (const artifact of manifest.artifacts) {
      const target = path.join(baseDir, artifact.filename);
      let stat;
      try {
        stat = await fs.lstat(target);
      } catch {
        throw new ManifestVerificationError(`Paket dosyası bulunamadı: ${artifact.filename}`, "missing_artifact");
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new ManifestVerificationError(`Geçersiz paket dosyası: ${artifact.filename}`, "corrupt_artifact");
      }
      if (stat.size !== artifact.size_bytes) {
        throw new ManifestVerificationError(
          `Paket boyutu eşleşmiyor (${artifact.filename}): beklenen ${artifact.size_bytes}, gerçek ${stat.size}`,
          "corrupt_artifact",
        );
      }
      const data = await fs.readFile(target);
      const digest = crypto.createHash("sha256").update(data).digest("hex");
      if (digest !== artifact.sha256) {
        throw new ManifestVerificationError(`Paket SHA-256 bütünlüğü bozuk: ${artifact.filename}`, "corrupt_artifact");
      }
    }
  }

  return { ok: true, manifest, keyId: manifest.key_id, devKey: isDev };
}

/** Yalnız otomatik testler için geçici Ed25519 imzalama yardımcısı. */
export function signManifestForTest(
  unsigned: Omit<ModuleManifest, "signature">,
  privateKeyPem: string,
): ModuleManifest {
  const signature = crypto.sign(null, canonicalManifestPayload(unsigned), privateKeyPem).toString("base64");
  return { ...unsigned, signature };
}
