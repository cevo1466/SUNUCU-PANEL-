import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  brandNameSchema,
  faviconType,
  imageType,
  loadBranding,
  MAX_FAVICON_BYTES,
  MAX_LOGO_BYTES,
  publicBranding,
  readBrandAsset,
  saveBranding,
  type BrandAssetKind,
} from "../lib/branding.js";
import { invalidInput } from "../lib/validation.js";

const logoField = z.base64().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 4).nullable().optional();
const faviconField = z.base64().max(Math.ceil(MAX_FAVICON_BYTES / 3) * 4 + 4).nullable().optional();

const saveSchema = z.object({
  /** null = kurulumda seçilen ad / varsayılan Katvo. */
  name: brandNameSchema.nullable().optional(),
  /** base64; null = kaldır, alan yoksa değişmez. */
  logo: logoField,
  logo_dark: logoField,
  favicon: faviconField,
  login_logo: logoField,
  /** true = tüm özel ad ve görselleri temizleyip varsayılan markaya dön. */
  reset: z.boolean().optional(),
});

function sendAsset(reply: FastifyReply, asset: { data: Buffer; type: string } | null, missingText: string) {
  if (!asset) return reply.code(404).send({ error: missingText });
  return reply
    .header("Content-Type", asset.type)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'")
    .header("Cache-Control", "public, max-age=86400")
    .send(asset.data);
}

function decodeBuffer(value: string | null | undefined): Buffer | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return Buffer.from(value, "base64");
}

export default async function brandingRoutes(fastify: FastifyInstance) {
  // Okunamazsa panel yine açılır, kurulumdaki ad görünür.
  await loadBranding(fastify.pg).catch((err: unknown) => fastify.log.error({ err }, "panel adı ve logosu okunamadı"));

  // Giriş ekranı ve tarayıcı favicon'ı da okur; oturum istemez.
  fastify.get("/api/branding", async () => publicBranding());

  const serve = (kind: BrandAssetKind, missingText: string) => async (_request: unknown, reply: FastifyReply) =>
    sendAsset(reply, await readBrandAsset(fastify.pg, kind), missingText);

  fastify.get("/api/branding/logo", serve("logo", "Logo yüklenmemiş."));
  fastify.get("/api/branding/logo-dark", serve("logo_dark", "Koyu tema logosu yüklenmemiş."));
  fastify.get("/api/branding/favicon", serve("favicon", "Favicon yüklenmemiş."));
  fastify.get("/api/branding/login-logo", serve("login_logo", "Giriş ekranı logosu yüklenmemiş."));

  fastify.put("/api/branding", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const parsed = saveSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));

    if (parsed.data.reset) {
      await saveBranding(fastify.pg, { name: null, reset: true });
      return publicBranding();
    }

    const logo = decodeBuffer(parsed.data.logo);
    const logoDark = decodeBuffer(parsed.data.logo_dark);
    const favicon = decodeBuffer(parsed.data.favicon);
    const loginLogo = decodeBuffer(parsed.data.login_logo);

    if (logo && (logo.length > MAX_LOGO_BYTES || !imageType(logo))) {
      return reply.code(400).send({ error: "Açık tema logosu PNG, JPEG veya WebP olmalı ve 256 KB'ı aşmamalı." });
    }
    if (logoDark && (logoDark.length > MAX_LOGO_BYTES || !imageType(logoDark))) {
      return reply.code(400).send({ error: "Koyu tema logosu PNG, JPEG veya WebP olmalı ve 256 KB'ı aşmamalı." });
    }
    if (loginLogo && (loginLogo.length > MAX_LOGO_BYTES || !imageType(loginLogo))) {
      return reply.code(400).send({ error: "Giriş ekranı logosu PNG, JPEG veya WebP olmalı ve 256 KB'ı aşmamalı." });
    }
    if (favicon && (favicon.length > MAX_FAVICON_BYTES || !faviconType(favicon))) {
      return reply.code(400).send({ error: "Favicon PNG, WebP veya ICO olmalı ve 128 KB'ı aşmamalı." });
    }

    await saveBranding(fastify.pg, {
      name: parsed.data.name ?? null,
      logo,
      logo_dark: logoDark,
      favicon,
      login_logo: loginLogo,
    });
    return publicBranding();
  });
}
