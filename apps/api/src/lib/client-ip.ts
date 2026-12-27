import net from "node:net";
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
  return peer === NGINX_ADDRESS && typeof forwarded === "string" && net.isIP(forwarded) ? forwarded : peer;
}

/**
 * Hız sınırında kullanılacak anahtar. Tek bir ev bağlantısı bile en az bir /64
 * IPv6 bloğu alır; adres başına sayılsaydı her denemede yeni adres kullanılırdı.
 */
export function rateLimitAddress(address: string): string {
  const ip = address.toLowerCase().split("%")[0].replace(/^::ffff:(?=[\d.]+$)/, "");
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // Sondaki noktalı IPv4 iki grup sayılır.
  const size = [...left, ...right].reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - size).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
}
