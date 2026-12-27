import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { brandNameSchema, imageType, loadBranding, MAX_LOGO_BYTES, publicBranding, readLogo, saveBranding } from "../lib/branding.js";
import { invalidInput } from "../lib/validation.js";

const saveSchema = z.object({
  /** null = kurulumda seçilen ad. */
  name: brandNameSchema.nullable(),
  /** base64; null = varsayılan simge, alan yoksa logo değişmez. */
  logo: z.base64().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4).nullable().optional(),
});

export default async function brandingRoutes(fastify: FastifyInstance) {
  // Okunamazsa panel yine açılır, kurulumdaki ad görünür.
  await loadBranding(fastify.pg).catch((err: unknown) => fastify.log.error({ err }, "panel adı ve logosu okunamadı"));

  // Giriş ekranı da gösterir; oturum istemez.
  fastify.get("/api/branding", async () => publicBranding());

  fastify.get("/api/branding/logo", async (_request, reply) => {
    const logo = await readLogo(fastify.pg);
    if (!logo) return reply.code(404).send({ error: "Logo yüklenmemiş." });
    return reply
      .header("Content-Type", logo.type)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'")
      .header("Cache-Control", "public, max-age=86400")
      .send(logo.data);
  });

  fastify.put("/api/branding", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const parsed = saveSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    const logo = typeof parsed.data.logo === "string" ? Buffer.from(parsed.data.logo, "base64") : parsed.data.logo;
    if (logo && !imageType(logo)) return reply.code(400).send({ error: "Logo PNG, JPEG veya WebP olmalı." });
    await saveBranding(fastify.pg, { name: parsed.data.name, logo });
    return publicBranding();
  });
}
