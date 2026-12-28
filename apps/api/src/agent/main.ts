import fs from "node:fs/promises";
import { dockerClient } from "./docker.js";
import { Relay } from "./relay.js";
import { liveApps, Releases } from "./releases.js";
import { buildAgent } from "./server.js";
import { NodeWeb } from "./web.js";

const SOCKET = process.env.AGENT_SOCKET ?? "/var/lib/apps/agent.sock";
const DOCKER_SOCKET = process.env.AGENT_DOCKER_SOCKET ?? "/run/apps-docker/docker.sock";
const TLS_PORT = process.env.AGENT_TLS_PORT ? Number(process.env.AGENT_TLS_PORT) : null;

const docker = dockerClient(DOCKER_SOCKET);
const { AGENT_TLS_CERT: certPath, AGENT_TLS_KEY: keyPath, AGENT_TLS_CA: caPath, AGENT_WEB_DIR: webDir } = process.env;

// Uzak sunucuda ziyaretçiyi bu sunucunun kendi Nginx'i karşılar; panelin
// sunucusunda ise paneldeki Nginx, uygulamaya bir Unix soketinden bağlanır.
const web =
  TLS_PORT !== null && webDir && certPath && keyPath && caPath
    ? new NodeWeb({
        dir: webDir,
        transitPort: TLS_PORT + 1,
        tls: { cert: certPath, key: keyPath, ca: caPath },
        email: process.env.AGENT_ACME_EMAIL || undefined,
        acmeServer: process.env.AGENT_ACME_SERVER || undefined,
      })
    : null;
await web?.start(await liveApps(process.env.AGENT_WORK_DIR ?? "/work"));
const gate = web ?? new Relay(process.env.AGENT_RELAY_DIR ?? "/var/lib/apps-sockets");
if (process.env.AGENT_RELAY_ONLY === "1") {
  // Güncelleme sırasında asıl agent yenilenirken kapıları açık tutan geçici kopya:
  // yalnız yayındaki sürümlerin kaydını okur, hiçbir şeyi değiştirmez (update.sh).
  for (const [name, port] of await liveApps(process.env.AGENT_WORK_DIR ?? "/work")) await gate.set(name, port);
  console.log("kapılar açık");
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void gate.close().finally(() => process.exit(0)));
  await new Promise<never>(() => setInterval(() => {}, 1 << 30));
}
const releases = new Releases(docker, `unix://${DOCKER_SOCKET}`, gate, process.env.AGENT_WORK_DIR ?? "/work");
// Önce yayındaki uygulamaların kapıları açılır; panel sonra bağlanır.
await releases.start();
setInterval(() => void releases.watchDisk().catch(() => {}), 15_000).unref();

let app: ReturnType<typeof buildAgent>;
if (TLS_PORT !== null) {
  if (!Number.isInteger(TLS_PORT) || TLS_PORT < 1 || TLS_PORT > 65535) {
    throw new Error("AGENT_TLS_PORT geçersiz.");
  }
  const authToken = process.env.AGENT_AUTH_TOKEN?.trim();
  if (!certPath || !keyPath || !caPath || !authToken || authToken.length < 32) {
    throw new Error("Uzak mTLS kipi için AGENT_TLS_CERT, AGENT_TLS_KEY, AGENT_TLS_CA ve en az 32 karakterlik AGENT_AUTH_TOKEN zorunludur.");
  }
  const [cert, key, ca] = await Promise.all([fs.readFile(certPath), fs.readFile(keyPath), fs.readFile(caPath)]);
  app = buildAgent(docker, releases, {
    authToken,
    web: web ?? undefined,
    https: {
      cert,
      key,
      ca,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
  });
  const host = process.env.AGENT_TLS_HOST ?? "0.0.0.0";
  await app.listen({ host, port: TLS_PORT });
} else {
  app = buildAgent(docker, releases);
  // Önceki çalışmadan kalan soket dosyası dinlemeyi engeller.
  await fs.rm(SOCKET, { force: true });
  await app.listen({ path: SOCKET });
  // Klasörün grubu paneldir (2750); panel dışında kimse bağlanamaz.
  await fs.chmod(SOCKET, 0o660);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void Promise.all([app.close(), gate.close()]).finally(() => process.exit(0)));
}
