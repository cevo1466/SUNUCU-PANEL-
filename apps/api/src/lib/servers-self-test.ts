import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { dockerClient } from "../agent/docker.js";
import { Relay } from "../agent/relay.js";
import { Releases } from "../agent/releases.js";
import { buildAgent } from "../agent/server.js";
import { AppsAgentError } from "./apps-agent.js";
import { callRemoteAgent, generateServerCertBundle, isValidHost, sealSecret } from "./servers.js";

/**
 * Çoklu sunucu mTLS + Bearer doğrulama ve uzak düğüm self-testi.
 * Gerçek ECDSA P-256 CA/sunucu/istemci sertifikaları üretir, gerçek HTTPS mTLS
 * agent'ını ayağa kaldırır ve yetkisiz/geçersiz isteklerin reddedildiğini doğrular.
 */
export async function runServersSelfTest(): Promise<void> {
  assert.equal(isValidHost("127.0.0.1"), true);
  assert.equal(isValidHost("node1.ornek.test"), true);
  assert.equal(isValidHost("bad host!"), false);
  assert.equal(isValidHost(""), false);

  const bundle = await generateServerCertBundle("127.0.0.1", "test-node");
  assert.ok(bundle.caCertPem.includes("BEGIN CERTIFICATE"));
  assert.ok(bundle.agentCertPem.includes("BEGIN CERTIFICATE"));
  assert.ok(bundle.clientCertPem.includes("BEGIN CERTIFICATE"));
  assert.equal(bundle.token.length, 64);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-remote-agent-"));
  const dockerSock = path.join(dir, "docker.sock");
  let activeContainers = 1;
  const fakeDocker = http.createServer((req, res) => {
    req.resume();
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/info") {
      send(200, { ServerVersion: "27.5.1", Containers: activeContainers, ContainersRunning: activeContainers, Images: 2, NCPU: 4, MemTotal: 4294967296 });
    } else if (req.url?.startsWith("/containers/json")) {
      send(200, [
        {
          Id: "a".repeat(64),
          Names: ["/sp-uzak-test"],
          Image: "nginx:alpine",
          State: "running",
          Status: "Up 2 minutes",
          Created: Math.floor(Date.now() / 1000) - 120,
          Labels: { "studio-panel.managed": "1" },
          Ports: [],
        },
      ]);
    } else {
      res.writeHead(204).end();
    }
  });
  await new Promise<void>((resolve) => fakeDocker.listen(dockerSock, resolve));

  const docker = dockerClient(dockerSock);
  const relay = new Relay(dir);
  const releases = new Releases(docker, "", relay, dir);
  const agent = buildAgent(docker, releases, {
    authToken: bundle.token,
    https: {
      ca: bundle.caCertPem,
      cert: bundle.agentCertPem,
      key: bundle.agentKeyPem,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
  });

  try {
    await agent.listen({ host: "127.0.0.1", port: 0 });
    const port = (agent.server.address() as AddressInfo).port;
    const remoteServer = {
      name: "Test Düğüm",
      host: "127.0.0.1",
      port,
      ca_cert_pem: bundle.caCertPem,
      client_cert_pem: bundle.clientCertPem,
      client_key_encrypted: sealSecret(bundle.clientKeyPem),
      token_encrypted: sealSecret(bundle.token),
    };

    // 1. Geçerli mTLS + geçerli Bearer belirteci → 200
    const info = await callRemoteAgent<{ version: string; running: number }>(remoteServer, "GET", "/info");
    assert.equal(info.version, "27.5.1");
    assert.equal(info.running, 1);

    const hostInfo = await callRemoteAgent<{ hostname: string; cpu_cores: number; agent_version: string }>(remoteServer, "GET", "/host/info");
    assert.ok(hostInfo.hostname.length > 0);
    assert.ok(hostInfo.cpu_cores >= 1);

    const hostMetrics = await callRemoteAgent<{ cpu: { cores: number | null }; memory: { totalBytes: number } | null }>(remoteServer, "GET", "/host/metrics");
    assert.ok((hostMetrics.cpu?.cores ?? 0) >= 1);
    assert.ok((hostMetrics.memory?.totalBytes ?? 0) > 0);

    const services = await callRemoteAgent<{ services: Array<{ name: string }> }>(remoteServer, "GET", "/host/services");
    assert.ok(services.services.some((s) => s.name === "docker"));

    const logs = await callRemoteAgent<{ lines: string[] }>(remoteServer, "GET", "/host/logs/agent");
    assert.ok(Array.isArray(logs.lines));

    const containers = await callRemoteAgent<Array<{ name: string }>>(remoteServer, "GET", "/containers");
    assert.equal(containers[0]?.name, "sp-uzak-test");

    // 2. Geçerli mTLS ama YANLIŞ Bearer belirteci → 401 reddedilmeli
    const wrongTokenServer = { ...remoteServer, token_encrypted: sealSecret("0".repeat(64)) };
    await assert.rejects(
      () => callRemoteAgent(wrongTokenServer, "GET", "/info"),
      (err: unknown) => err instanceof AppsAgentError && err.status === 401,
      "yanlış belirteç 401 ile reddedilmeli",
    );

    // 3. İstemci sertifikası OLMADAN bağlanma → TLS el sıkışması reddedilmeli
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const req = https.request(
            {
              host: "127.0.0.1",
              port,
              path: "/v1/info",
              ca: bundle.caCertPem,
              rejectUnauthorized: true,
              headers: { authorization: `Bearer ${bundle.token}` },
            },
            (res) => resolve(res.statusCode),
          );
          req.on("error", reject);
          req.end();
        }),
      "istemci sertifikası olmadan mTLS el sıkışması reddedilmeli",
    );

    // 4. Farklı bir CA ile üretilmiş istemci sertifikası → TLS reddedilmeli
    const foreign = await generateServerCertBundle("127.0.0.1", "yabanci");
    const foreignServer = {
      ...remoteServer,
      client_cert_pem: foreign.clientCertPem,
      client_key_encrypted: sealSecret(foreign.clientKeyPem),
    };
    await assert.rejects(
      () => callRemoteAgent(foreignServer, "GET", "/info"),
      "yabancı CA sertifikası reddedilmeli",
    );

    console.log("✓ çoklu sunucu mTLS self-test geçti (ECDSA PKI, mTLS el sıkışması, Bearer koruması, uzak host/docker uçları)");
  } finally {
    await agent.close().catch(() => undefined);
    await relay.close().catch(() => undefined);
    await new Promise<void>((resolve) => fakeDocker.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
}
