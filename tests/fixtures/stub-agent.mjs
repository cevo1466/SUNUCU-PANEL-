// Uygulama agent'ının yerine geçen küçük sunucu: panelin alan adı geçişlerini
// gerçek Docker olmadan sınamak için. Uygulama servisinin kendisini SINAMAZ.
// Dalı "bozuk" olan yayın başarısız olur.
import fs from "node:fs";
import http from "node:http";

const SOCKET = "/var/lib/panel-state/apps/agent.sock";
const RELAYS = "/var/www/vhosts/_apps";
const releases = new Map();
const live = new Map();
fs.mkdirSync("/var/lib/panel-state/apps", { recursive: true, mode: 0o755 });
fs.mkdirSync(RELAYS, { recursive: true, mode: 0o755 });

function serve(app) {
  if (live.has(app)) return;
  const socket = `${RELAYS}/${app}.sock`;
  fs.rmSync(socket, { force: true });
  const server = http.createServer((_request, response) => response.end(`uygulama:${app}`));
  server.listen(socket, () => fs.chmodSync(socket, 0o666));
  live.set(app, server);
}

fs.rmSync(SOCKET, { force: true });
http
  .createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const input = body ? JSON.parse(body) : {};
    const url = new URL(request.url, "http://agent");
    const path = url.pathname.replace(/^\/v1/, "");
    const send = (value, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && (path === "/releases" || path === "/rollback")) {
      const failed = input.branch === "bozuk";
      releases.set(input.id, { status: failed ? "failed" : "live", error: failed ? "Sağlık kontrolü geçmedi." : null, commit: null, message: null, kind: "static" });
      if (!failed) serve(input.app);
      return send({ id: input.id }, 202);
    }
    const release = /^\/releases\/(\d+)$/.exec(path);
    if (release) return releases.has(Number(release[1])) ? send(releases.get(Number(release[1]))) : send({ error: "yok" }, 404);
    if (request.method === "GET" && path === "/apps") {
      return send([...live.keys()].map((name) => ({ name, active: 1, container: "x", releases: [1], version: null, services: [], has_volumes: false })));
    }
    const app = /^\/apps\/([a-z0-9-]+)$/.exec(path);
    if (app && request.method === "DELETE") {
      if (fs.existsSync("/tmp/agent-silemez")) return send({ error: "Son yedek alınamadı." }, 500);
      live.get(app[1])?.close();
      live.delete(app[1]);
      return send({ ok: true });
    }
    send({ error: "yok" }, 404);
  })
  .listen(SOCKET, () => fs.chmodSync(SOCKET, 0o666));
