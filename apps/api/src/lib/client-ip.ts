import type { FastifyRequest } from "fastify";

/** İç Nginx'in routing-net adresi — bkz. deploy/container-init.sh. */
const NGINX_ADDRESS = "172.19.0.2";

/**
 * İsteği yapanın adresi. Bütün dış trafik iç Nginx'ten geçtiği için soketin
 * karşı ucu herkes için aynıdır; gerçek adresi Nginx X-Real-IP ile bildirir.
 * Başlığa yalnız bağlantı Nginx'ten geldiyse güvenilir: Nginx istemcinin
 * gönderdiği değeri ezer, doğrudan bağlanan bir süreç ise uydurabilir.
 */
export function clientIp(request: FastifyRequest): string {
  const peer = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  const forwarded = request.headers["x-real-ip"];
  return peer === NGINX_ADDRESS && typeof forwarded === "string" && forwarded ? forwarded : peer;
}
