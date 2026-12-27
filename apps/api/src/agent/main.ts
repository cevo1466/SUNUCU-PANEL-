import fs from "node:fs/promises";
import { dockerClient } from "./docker.js";
import { Relay } from "./relay.js";
import { Releases } from "./releases.js";
import { buildAgent } from "./server.js";

const SOCKET = process.env.AGENT_SOCKET ?? "/var/lib/apps/agent.sock";
const DOCKER_SOCKET = process.env.AGENT_DOCKER_SOCKET ?? "/run/apps-docker/docker.sock";

const docker = dockerClient(DOCKER_SOCKET);
const relay = new Relay(process.env.AGENT_RELAY_DIR ?? "/var/lib/apps-sockets");
const releases = new Releases(docker, `unix://${DOCKER_SOCKET}`, relay, process.env.AGENT_WORK_DIR ?? "/work");
// Önce yayındaki uygulamaların kapıları açılır; panel sonra bağlanır.
await releases.start();

const app = buildAgent(docker, releases);
// Önceki çalışmadan kalan soket dosyası dinlemeyi engeller.
await fs.rm(SOCKET, { force: true });
await app.listen({ path: SOCKET });
// Klasörün grubu paneldir (2750); panel dışında kimse bağlanamaz.
await fs.chmod(SOCKET, 0o660);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void Promise.all([app.close(), relay.close()]).finally(() => process.exit(0)));
}
