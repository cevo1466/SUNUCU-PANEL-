import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { demuxLogs, dockerClient, summarizeStats } from "./docker.js";
import { buildAgent } from "./server.js";
import { containerConfig, containerInput, imageRef } from "./spec.js";

const valid = { name: "ornek", image: "nginx:1.31-alpine", memory_mb: 256, cpus: 0.5 };

function testSpec(): void {
  const config = containerConfig(containerInput.parse({ ...valid, port: 80, volumes: [{ name: "veri", path: "/data" }] }));
  assert.equal(config.HostConfig.PortBindings?.["80/tcp"][0].HostIp, "127.0.0.1", "port dışarı açılmamalı");
  assert.equal(config.HostConfig.Mounts[0].Type, "volume");
  assert.ok(config.HostConfig.Memory > 0 && config.HostConfig.NanoCpus > 0, "sınırsız konteyner açılmamalı");
  const refused: Array<[string, object]> = [
    ["ayrıcalıklı kip", { privileged: true }],
    ["sunucu ağı", { network: "../host" }],
    ["ham HostConfig", { HostConfig: { Binds: ["/:/host"] } }],
    ["sunucu klasörü", { volumes: [{ name: "/etc", path: "/data" }] }],
    ["proc üstüne bağlama", { volumes: [{ name: "veri", path: "/proc/sys" }] }],
    ["üst klasör", { volumes: [{ name: "veri", path: "/data/../etc" }] }],
    ["sınırsız bellek", { memory_mb: 0 }],
    ["imaj adında parametre", { image: "nginx&fromSrc=-" }],
    ["geçersiz değişken adı", { env: { "A=B": "1" } }],
  ];
  for (const [what, change] of refused) {
    assert.equal(containerInput.safeParse({ ...valid, ...change }).success, false, `${what} reddedilmeli`);
  }
  for (const ref of ["nginx", "ghcr.io/a/b:1", "localhost:5000/a", `n8nio/n8n:1.2@sha256:${"a".repeat(64)}`]) {
    assert.ok(imageRef.safeParse(ref).success, `${ref} geçerli olmalı`);
  }
}

function testParsing(): void {
  const frame = (type: number, text: string) => {
    const head = Buffer.alloc(8);
    head[0] = type;
    head.writeUInt32BE(Buffer.byteLength(text), 4);
    return Buffer.concat([head, Buffer.from(text)]);
  };
  assert.equal(demuxLogs(Buffer.concat([frame(1, "bir\n"), frame(2, "iki ş\n")])), "bir\niki ş\n");
  assert.equal(demuxLogs(Buffer.from("terminal çıktısı\n")), "terminal çıktısı\n");
  assert.deepEqual(summarizeStats({}), { cpu_percent: null, memory_bytes: null }, "ölçülemeyen değer 0 görünmemeli");
  assert.deepEqual(
    summarizeStats({
      cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
      memory_stats: { usage: 50, stats: { inactive_file: 20 } },
    }),
    { cpu_percent: 20, memory_bytes: 30 },
  );
}

/** Sahte bir Docker soketiyle: hangi istekler Docker'a gider, hangileri gitmez. */
async function testServer(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-agent-"));
  const socket = path.join(dir, "docker.sock");
  const seen: string[] = [];
  let startFails = false;
  const fake = http.createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    request.resume();
    const send = (status: number, body: unknown) => response.writeHead(status).end(JSON.stringify(body));
    if (request.url?.startsWith("/containers/create")) send(201, { Id: "a".repeat(64) });
    else if (request.url?.endsWith("/start") && startFails) send(500, { message: "port dolu" });
    else if (request.url?.startsWith("/images/create")) send(200, { error: "manifest unknown" });
    else response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => fake.listen(socket, resolve));
  const agent = buildAgent(dockerClient(socket));
  try {
    const created = await agent.inject({ method: "POST", url: "/v1/containers", payload: valid });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().name, "sp-ornek");

    startFails = true;
    const failed = await agent.inject({ method: "POST", url: "/v1/containers", payload: valid });
    assert.equal(failed.statusCode, 500);
    assert.equal(failed.json().error, "port dolu", "Docker'ın hatası kullanıcıya ulaşmalı");
    assert.match(seen.at(-1)!, /^DELETE \/containers\/a+\?force=1$/, "açılamayan konteyner temizlenmeli");

    const pull = await agent.inject({ method: "POST", url: "/v1/images/pull", payload: { image: "yok" } });
    assert.equal(pull.statusCode, 202);
    let pulls: Array<{ status: string; error: string }> = [];
    for (let i = 0; i < 100 && pulls[0]?.status !== "failed"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      pulls = (await agent.inject({ method: "GET", url: "/v1/pulls" })).json();
    }
    assert.equal(pulls[0].error, "manifest unknown", "200 içindeki indirme hatası yakalanmalı");
    const limits = await agent.inject({ method: "PUT", url: "/v1/containers/abc/limits", payload: { memory_mb: 0, cpus: 1 } });
    assert.equal(limits.statusCode, 400, "sınır kaldırılamamalı");

    const before = seen.length;
    for (const id of ["..%2F..%2Finfo", "a%2Fexec", "a%3Fforce%3D1"]) {
      const response = await agent.inject({ method: "POST", url: `/v1/containers/${id}/stop` });
      assert.equal(response.statusCode, 400, `${id} reddedilmeli`);
    }
    assert.equal((await agent.inject({ method: "POST", url: "/v1/containers/abc/exec" })).statusCode, 404);
    assert.equal((await agent.inject({ method: "GET", url: "/containers/json" })).statusCode, 404, "ham Docker API'si kapalı");
    assert.equal(seen.length, before, "reddedilen istek Docker'a gitmemeli");
  } finally {
    await agent.close();
    await new Promise((resolve) => fake.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
  const gone = await buildAgent(dockerClient(socket)).inject({ method: "GET", url: "/v1/info" });
  assert.equal(gone.statusCode, 503, "Docker kapalıyken anlaşılır hata dönmeli");
}

export async function runAgentSelfTest(): Promise<void> {
  testSpec();
  testParsing();
  await testServer();
  console.log("✓ agent self-test geçti (yalnız tanımlı işlemler; ayrıcalık, sunucu klasörü ve sınırsız kaynak reddedilir)");
}
