import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

/** Yayındaki sürümün dışarıya açılan kapısı. Yerelde soket (Relay), uzak sunucuda oranın Nginx'idir (NodeWeb). */
export interface Gate {
  set(app: string, port: number): Promise<void>;
  remove(app: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Nginx'in uygulamaya giden sabit kapısı: <uygulama>.sock. Yeni sürüm sağlıklı
 * çıkınca yalnız buradaki port değişir; açık bağlantılar eski sürümde biter,
 * yeni bağlantılar yeni sürüme gider. Nginx ayarı ve diğer siteler değişmez.
 */
export class Relay implements Gate {
  private readonly targets = new Map<string, number>();
  private readonly servers = new Map<string, { server: net.Server; inode: number }>();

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
    // Önce yan adla açılır, sonra adı devralır: agent güncellenirken eski agent'ın
    // soketi yerine yenisi geçer ve arada bağlantı reddedilen an olmaz.
    const fresh = `${socket}.${process.pid}`;
    await fs.rm(fresh, { force: true });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(fresh, resolve);
    });
    // Klasörün grubu Nginx'tir (2750); soket o gruba geçer.
    await fs.chmod(fresh, 0o660);
    this.servers.set(app, { server, inode: (await fs.stat(fresh)).ino });
    await fs.rename(fresh, socket);
  }

  async remove(app: string): Promise<void> {
    this.targets.delete(app);
    const own = this.servers.get(app);
    this.servers.delete(app);
    const socket = path.join(this.dir, `${app}.sock`);
    // Soketi bu arada başka bir agent devraldıysa ona dokunulmaz.
    if (!own || (await fs.stat(socket).then((stat) => stat.ino === own.inode, () => false))) await fs.rm(socket, { force: true });
    own?.server.close();
  }

  /** Yeni bağlantı almaz; açık bağlantıların bitmesini en çok 8 saniye bekler. */
  async close(): Promise<void> {
    const servers = [...this.servers.values()].map(({ server }) => server);
    for (const app of [...this.servers.keys()]) await this.remove(app);
    const ended = Promise.all(servers.map((server) => new Promise<void>((resolve) => server.getConnections((err, count) => (err || count === 0 ? resolve() : server.once("close", () => resolve()))))));
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 8000).unref())]);
  }
}
