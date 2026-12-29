import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { recordAuth } from "./audit.js";
import { verifyPassword } from "./password.js";
import { hitRateLimit } from "./rate-limit.js";

/**
 * Açık bir oturum yetmez: hassas işlemde parola yeniden sorulur.
 * Yanlışsa yanıtı kendisi gönderir ve false döner.
 */
export async function confirmPassword(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  password: string,
): Promise<boolean> {
  const userId = request.currentUser!.loginId;
  if (hitRateLimit(`reauth:${userId}`, 8, 60_000)) {
    reply.code(429).send({ error: "Çok fazla deneme. Bir dakika sonra tekrar deneyin." });
    return false;
  }
  const { rows } = await fastify.pg.query("SELECT password_hash FROM users WHERE id = $1", [userId]);
  if (rows[0] && (await verifyPassword(password, rows[0].password_hash))) return true;
  await recordAuth(fastify, request, "login.failed", { outcome: "denied" });
  // 401 değil: oturum geçerli, istemci girişe yönlendirmemeli.
  reply.code(403).send({ error: "Parola hatalı." });
  return false;
}
