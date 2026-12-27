import fs from "node:fs/promises";
import { dockerClient } from "./docker.js";
import { buildAgent } from "./server.js";

const SOCKET = process.env.AGENT_SOCKET ?? "/var/lib/apps/agent.sock";
const DOCKER_SOCKET = process.env.AGENT_DOCKER_SOCKET ?? "/run/apps-docker/docker.sock";

const app = buildAgent(dockerClient(DOCKER_SOCKET));
// Önceki çalışmadan kalan soket dosyası dinlemeyi engeller.
await fs.rm(SOCKET, { force: true });
await app.listen({ path: SOCKET });
// Klasörün grubu paneldir (2750); panel dışında kimse bağlanamaz.
await fs.chmod(SOCKET, 0o660);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
