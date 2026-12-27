import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

/**
 * Nginx'in uygulamaya giden sabit kapısı: <uygulama>.sock. Yeni sürüm sağlıklı
 * çıkınca yalnız buradaki port değişir; açık bağlantılar eski sürümde biter,
 * yeni bağlantılar yeni sürüme gider. Nginx ayarı ve diğer siteler değişmez.
 */
export class Relay {
  private readonly targets = new Map<string, number>();
  private readonly servers = new Map<string, net.Server>();

  constructor(private readonly dir: string) {}

  async set(app: string, port: number): Promise<void> {
    this.targets.set(app, port);
    if (this.servers.has(app)) return;
    const socket = path.join(this.dir, `${app}.sock`);
    const server = net.createServer({ allowHalfOpen: true }, (client) => {
      const upstream = net.connect({ host: "127.0.0.1", port: this.targets.get(app) ?? 0, allowHalfOpen: true });
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    });
    this.servers.set(app, server);
    await fs.rm(socket, { force: true });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
    // Klasörün grubu Nginx'tir (2750); soket o gruba geçer.
    await fs.chmod(socket, 0o660);
  }

  async remove(app: string): Promise<void> {
    this.targets.delete(app);
    const server = this.servers.get(app);
    this.servers.delete(app);
    if (server) server.close();
    await fs.rm(path.join(this.dir, `${app}.sock`), { force: true });
  }

  async close(): Promise<void> {
    for (const app of [...this.servers.keys()]) await this.remove(app);
  }
}
