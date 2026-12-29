import tls from "node:tls";

/** routing-net üzerindeki Nginx — bkz. deploy/container-init.sh create_proxy. */
export const NGINX_ADDRESS = "172.19.0.2";

export interface ServedCertificate {
  names: string[];
  issuer: string;
  valid_from: string;
  valid_to: string;
  self_signed: boolean;
}

/**
 * Nginx'in bu ad için ŞU AN sunduğu sertifika. Sertifika dizini yalnız root'a açıktır
 * ve dosyanın yenilenmiş olması Nginx'in onu sunduğu anlamına gelmez; bu yüzden sorulur.
 */
export function servedCertificate(name: string, host = NGINX_ADDRESS, port = 443): Promise<ServedCertificate | null> {
  return new Promise((resolve) => {
    // Doğrulama bilerek kapalı: burada güven değil, sunulan sertifikanın içeriği okunur.
    const socket = tls.connect({ host, port, servername: name, rejectUnauthorized: false, timeout: 5000 }, () => {
      const cert = socket.getPeerCertificate();
      socket.destroy();
      if (!cert || !cert.valid_to) return resolve(null);
      const names = (cert.subjectaltname ?? "").split(", ").flatMap((item) => (item.startsWith("DNS:") ? [item.slice(4).toLowerCase()] : []));
      const text = (value: unknown) => (Array.isArray(value) ? value.join(" ") : String(value ?? ""));
      resolve({
        names,
        issuer: text(cert.issuer?.O) || text(cert.issuer?.CN),
        valid_from: new Date(cert.valid_from).toISOString(),
        valid_to: new Date(cert.valid_to).toISOString(),
        self_signed: JSON.stringify(cert.issuer) === JSON.stringify(cert.subject),
      });
    });
    socket.on("error", () => resolve(null));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(null);
    });
  });
}

export function certificateCovers(names: string[], host: string): boolean {
  const name = host.toLowerCase();
  return names.some((san) => san === name || (san.startsWith("*.") && name.split(".").slice(1).join(".") === san.slice(2)));
}

/** Sitenin sertifikasının kapsadığı adlar; `has` joker sertifikayı da tanır. */
export async function coveredNames(domainName: string): Promise<Set<string>> {
  const names = (await servedCertificate(domainName))?.names ?? [];
  return new (class extends Set<string> {
    override has(host: string): boolean {
      return certificateCovers(names, host);
    }
  })(names);
}
