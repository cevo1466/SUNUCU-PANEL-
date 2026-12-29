import assert from "node:assert/strict";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { interpolate, readCompose } from "./compose.js";
import { demuxLogs, dockerClient, DockerError, summarizeStats } from "./docker.js";
import { detect, DetectError, dockerfileFor, readInside, startShell } from "./detect.js";
import { DATA_PROTECTION_DIR } from "./dotnet.js";
import { Relay } from "./relay.js";
import { builderOf, databaseService, masker, planFor, releaseInput, Releases } from "./releases.js";
import { buildAgent } from "./server.js";
import { containerConfig, containerInput, imageRef } from "./spec.js";
import { serviceBody, shareLimits } from "./stack.js";
import { NodeWeb } from "./web.js";
import { extractSafeZip, ZipError } from "./zip.js";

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
  const client = dockerClient(socket);
  const agent = buildAgent(client, new Releases(client, "", new Relay(dir), dir));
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
  const gone = await buildAgent(client, new Releases(client, "", new Relay(dir), dir)).inject({ method: "GET", url: "/v1/info" });
  assert.equal(gone.statusCode, 503, "Docker kapalıyken anlaşılır hata dönmeli");
}

async function testDetect(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-detect-"));
  const project = async (files: Record<string, string>) => {
    const root = await fs.mkdtemp(path.join(dir, "p-"));
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), content);
    }
    return root;
  };
  const pkg = (value: object) => JSON.stringify(value);
  try {
    const next = await detect(await project({ "package.json": pkg({ dependencies: { next: "16" }, scripts: { build: "next build", start: "next start" }, engines: { node: ">=22" } }), "package-lock.json": "{}" }));
    assert.deepEqual([next.kind, next.install_command, next.build_command, next.start_command, next.node_version, next.port], ["next", "npm ci", "npm run build", "npm run start", "22", 3000]);
    const spa = await detect(await project({ "package.json": pkg({ devDependencies: { vite: "8" }, scripts: { build: "vite build" } }), "pnpm-lock.yaml": "" }));
    assert.deepEqual([spa.kind, spa.build_command, spa.output_dir, spa.port], ["spa", "pnpm run build", "dist", 80]);
    assert.equal((await detect(await project({ "package.json": pkg({ scripts: { start: "node ." } }) }))).kind, "node");
    assert.equal((await detect(await project({ "index.html": "x" }))).kind, "static");
    const docker = await detect(await project({ Dockerfile: "FROM a\nEXPOSE 80\nFROM b\nexpose 8080/tcp\n", "package.json": "{}" }));
    assert.deepEqual([docker.kind, docker.port], ["dockerfile", 8080]);
    await assert.rejects(detect(await project({ "README.md": "x" })), /anlaşılamadı/);
    await assert.rejects(detect(await project({ "package.json": "{" })), /geçerli JSON değil/);

    const django = await detect(await project({
      "manage.py": 'os.environ.setdefault("DJANGO_SETTINGS_MODULE", "ornek.settings")',
      "requirements.txt": "Django==6.1.4\n",
      "ornek/wsgi.py": "",
      "ornek/settings.py": "STATIC_ROOT = 'x'\n",
      "package.json": pkg({ scripts: { start: "vite" } }),
    }));
    assert.deepEqual([django.kind, django.runtime_version, django.build_command, django.start_command], ["django", "3.14", "python manage.py collectstatic --noinput", "gunicorn ornek.wsgi --bind 0.0.0.0:$PORT --workers 2"]);
    assert.match(django.install_command ?? "", /pip install gunicorn$/);
    const fastapi = await detect(await project({ "pyproject.toml": 'dependencies = ["fastapi==0.169.0"]', "main.py": "app = FastAPI()\n" }));
    assert.match(fastapi.start_command ?? "", /^uvicorn main:app /);
    const php = await detect(await project({ "composer.json": pkg({ require: { php: "^8.3" } }), "public/index.php": "", "package.json": pkg({ scripts: { build: "vite build" } }) }));
    assert.deepEqual([php.kind, php.output_dir, php.runtime_version, php.build_command, php.assets], ["php", "public", "8.4", "npm install && npm run build", true]);
    assert.equal((await detect(await project({ "package.json": pkg({ dependencies: { nuxt: "4" }, scripts: { build: "nuxt build" } }) }))).start_command, "node .output/server/index.mjs");
    assert.equal((await detect(await project({ "index.php": "<?php" }))).output_dir, ".");
    const laravel = await detect(await project({ "composer.json": pkg({ require: { php: "~8.3.0", "laravel/framework": "^13" } }), artisan: "", "index.php": "" }));
    assert.deepEqual([laravel.kind, laravel.runtime_version, laravel.assets], ["laravel", "8.3", false]);
    const flask = await detect(await project({ "requirements.txt": "Flask==3\npsycopg2>=2\n", "app.py": "from flask import Flask\nsite = Flask(__name__)\n", ".python-version": "3.12\n" }));
    assert.match(flask.start_command ?? "", /^gunicorn app:site /);
    assert.deepEqual([flask.runtime_version, flask.system_packages.includes("libpq-dev")], ["3.12", true]);
    assert.equal((await detect(await project({ "requirements.txt": "psycopg2-binary\n", "main.py": "" }))).system_packages.length, 0);
    const unknown = await detect(await project({ "requirements.txt": "x\n" })).catch((err: unknown) => err);
    assert.ok(unknown instanceof DetectError && unknown.plan?.kind === "python", "tür anlaşıldıysa elle yazılan komutla yayınlanabilmeli");
    for (const plan of [{ ...django, start_command: "x\nUSER root" }, { ...php, start_command: "x\nUSER root", build_command: "y\nUSER root" }]) {
      const text = dockerfileFor(plan, ["GIZLI"], ["/app/veri"]);
      assert.ok(!/^USER root/m.test(text), "komut Dockerfile'a satır ekleyememeli");
      assert.ok(/^USER (app|www-data)$/m.test(text), "uygulama yetkisiz kullanıcıyla çalışmalı");
    }

    // Depo, dışarıdaki bir dosyayı bağ ile okutamaz.
    const evil = await project({});
    await fs.symlink("/etc/passwd", path.join(evil, "Dockerfile"));
    assert.equal(await readInside(evil, "Dockerfile"), null);
    await assert.rejects(detect(evil), /anlaşılamadı/);

    const file = dockerfileFor({ ...next, start_command: 'node a.js "x"\nUSER root' }, ["GIZLI"]);
    assert.ok(!/^USER root/m.test(file), "komut Dockerfile'a satır ekleyememeli");
    assert.match(file, /--mount=type=secret,id=GIZLI,env=GIZLI/);
    for (const [command, run] of [
      ["npm start -- --port $PORT", "exec npm start -- --port $PORT"],
      ["HOST=0.0.0.0 npm start", "HOST=0.0.0.0 npm start"],
      ["npm run hazirla && npm start", "npm run hazirla && npm start"],
    ]) {
      assert.deepEqual(JSON.parse(startShell(command)), ["sh", "-c", run]);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function testReleaseInput(): void {
  const base = { id: 1, app: "ornek", repo: "ornek/depo", branch: "main", memory_mb: 256, cpus: 1 };
  assert.ok(releaseInput.safeParse({ ...base, branch: "ozellik/yeni-1.2", root: "apps/web" }).success);
  for (const change of [
    { repo: "ornek/depo/../../x" },
    { repo: "https://10.0.0.1/a" },
    { branch: "--upload-pack=x" },
    { branch: "a..b" },
    { root: "../x" },
    { root: "/etc" },
    { commit: "HEAD" },
    { build_command: "a\nb" },
    { app: "../x" },
    { health_path: "//x y" },
    { privileged: true },
  ]) {
    assert.equal(releaseInput.safeParse({ ...base, ...change }).success, false, `${JSON.stringify(change)} reddedilmeli`);
  }
  const mask = masker(["kisa", "cok-gizli-deger", "cok-gizli-deger-uzun", "satir-bir-x\nsatir-iki-x", null]);
  assert.equal(mask("a cok-gizli-deger-uzun b cok-gizli-deger c satir-iki-x kisa"), "a *** b *** c *** kisa");
}

/** Yazılırken kapanan agent yeniden açılabilmeli; aynı anda iki yazma birbirini bozmamalı. */
async function testState(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-state-"));
  try {
    await fs.mkdir(path.join(dir, "releases"));
    const live = { id: 1, app: "ornek", status: "live", error: null, commit: null, message: null, kind: null };
    await fs.writeFile(path.join(dir, "releases", "1.json"), JSON.stringify({ ...live, status: "building" }));
    await fs.writeFile(path.join(dir, "releases", "1.json.new"), '{"id":1,');
    const releases = new Releases({} as never, "", {} as never, dir);
    await releases.start();
    assert.equal(releases.get(1)?.status, "failed");
    assert.deepEqual(await fs.readdir(path.join(dir, "releases")), ["1.json"]);
    const { write } = releases as unknown as { write(name: string, value: unknown): Promise<void> };
    await Promise.all(Array.from({ length: 20 }, (_, index) => write.call(releases, "apps.json", { index })));
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, "apps.json"), "utf8")), { index: 19 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Müşteri uygulamalarının sınırı: hangi uygulamanın durdurulduğu ve ne zaman açılabildiği. */
async function testPolicies(): Promise<void> {
  assert.equal(builderOf(null), "sp-builder");
  const policy = (owner: number, disk_mb: number | null) => ({ owner, compose: false, build_minutes: 5, disk_mb });
  assert.notEqual(builderOf(policy(1, 1)), builderOf(policy(2, 1)), "derleme önbelleği hesaplar arasında paylaşılmamalı");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-policy-"));
  try {
    await fs.mkdir(path.join(dir, "releases"));
    const live = { active: 1, releases: [{ id: 1, port: 28001, image: "x", container: "c" }] };
    await fs.writeFile(path.join(dir, "apps.json"), JSON.stringify({ buyuk: live, kucuk: live, komsu: live, yonetim: live }));
    await fs.writeFile(path.join(dir, "policies.json"), JSON.stringify({ buyuk: policy(1, 100), kucuk: policy(1, 100), komsu: policy(2, 100) }));
    const MB = 1024 * 1024;
    const size: Record<string, number> = { buyuk: 90 * MB, kucuk: 20 * MB, komsu: 99 * MB, yonetim: 999 * MB };
    const docker = {
      json: async () => ({ Volumes: [], Containers: Object.entries(size).map(([app, SizeRw]) => ({ Labels: { "studio-panel.app": app }, SizeRw })) }),
    };
    const releases = new Releases(docker as never, "", {} as never, dir);
    const stopped: string[] = [], started: string[] = [];
    Object.assign(releases, {
      state: JSON.parse(await fs.readFile(path.join(dir, "apps.json"), "utf8")),
      policies: JSON.parse(await fs.readFile(path.join(dir, "policies.json"), "utf8")),
      stopAll: async (app: string) => void stopped.push(app),
      startAll: async (app: string) => void started.push(app),
    });
    await releases.watchDisk(true);
    assert.deepEqual(stopped, ["buyuk"], "yalnız sınırı aşan hesabın en çok yazan uygulaması durmalı");
    assert.match(releases.apps().find((app) => app.name === "buyuk")?.halted ?? "", /100 MB disk sınırını aştı/);
    await releases.watchDisk(true);
    assert.deepEqual(stopped, ["buyuk"], "duran uygulama yeniden sayılmamalı");
    size.buyuk = 150 * MB;
    await assert.rejects(releases.restart("buyuk", 100), /hâlâ 150 MB/);
    await releases.restart("buyuk", 400);
    assert.deepEqual(started, ["buyuk"]);
    assert.equal(releases.apps().find((app) => app.name === "buyuk")?.halted, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Compose dosyası güvenilmez: tanınan ayarlar sınırlı tanıma çevrilir, gerisi hata olur. */
async function testCompose(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-compose-"));
  const read = async (yaml: string, env: Record<string, string> = {}, wanted: string | null = null) => {
    await fs.writeFile(path.join(dir, "compose.yaml"), yaml);
    return readCompose(dir, wanted, env, null);
  };
  try {
    const plan = await read(
      `
x-ortak: &ortak
  restart: always
services:
  web:
    <<: *ortak
    build: { context: ./web, args: { SURUM: "\${SURUM:-1}" } }
    ports: ["8080:3000"]
    environment: { DB: "postgres://a:\${DB_PAROLA}@db/a", BOS: null }
    depends_on: { db: { condition: service_healthy }, hazirlik: { condition: service_completed_successfully } }
  hazirlik: { image: "ornek/is:1", command: sh -c 'echo "iki kelime"', depends_on: [db] }
  db:
    image: postgres:17
    volumes: ["veri:/var/lib/postgresql/data"]
    healthcheck: { test: "pg_isready -U $$POSTGRES_USER", interval: 1m30s }
    mem_limit: 128m
    env_file: .env
  arac: { image: adminer, profiles: [debug], privileged: true }
volumes: { veri: }
`,
      { DB_PAROLA: "gizli-parola" },
    );
    assert.deepEqual([plan.web.name, plan.port, plan.others.map((item) => item.name)], ["web", 3000, ["db", "hazirlik"]]);
    assert.deepEqual([plan.web.env, plan.web.build?.args], [{ DB: "postgres://a:gizli-parola@db/a" }, { SURUM: "1" }]);
    const [db, job] = plan.others;
    assert.deepEqual([job.job, job.command], [true, ["sh", "-c", 'echo "iki kelime"']]);
    assert.deepEqual([db.healthcheck?.test[1], db.healthcheck?.interval, db.memory_mb, db.env], ["pg_isready -U $POSTGRES_USER", 90e9, 128, { DB_PAROLA: "gizli-parola" }]);
    const body = serviceBody({ app: "ornek", service: db, name: "ornek_db-1", image: "postgres:17", volumes: { veri: "sp-ornek_veri" }, memory_mb: 512, cpus: 1 });
    assert.deepEqual(body.HostConfig.Mounts.map((item) => [item.Type, item.Source]), [["volume", "sp-ornek_veri"]]);
    assert.equal(body.HostConfig.Memory, 128 * 1024 * 1024);
    assert.deepEqual(body.HostConfig.SecurityOpt, ["no-new-privileges"]);
    assert.ok(!("PortBindings" in body.HostConfig), "yan servis sunucuda port açmamalı");

    const share = shareLimits([plan.web, db, job], 512, 1);
    assert.deepEqual([share(db).memory_mb, share(plan.web).memory_mb, share(job).memory_mb, share(plan.web).cpus], [128, 192, 192, 0.33], "sınır servislere bölünmeli, çarpılmamalı");
    assert.throws(() => shareLimits([plan.web, db], 100, 1), DetectError);

    const own = databaseService(
      { image: "mysql:8", path: "/var/lib/mysql", env: { A: "1" }, password_env: ["P1", "P2"], app_password_env: "X", command: [], test: "true", memory_mb: 256 },
      "uretilen-parola",
    );
    assert.deepEqual(own.env, { A: "1", P1: "uretilen-parola", P2: "uretilen-parola" });
    const side = serviceBody({ app: "ornek", service: own, name: "ornek_db-1", image: "mysql:8", volumes: { db: "sp-ornek_db.1" }, memory_mb: 256, cpus: 1 });
    assert.ok(!("PortBindings" in side.HostConfig), "mağaza veritabanı sunucuda port açmamalı");
    assert.deepEqual(side.NetworkingConfig.EndpointsConfig["sp-ornek"].Aliases, ["db"]);

    const service = (extra: string, rest = "") => `services: { web: { image: "nginx:1", ports: ["80"], ${extra} } }\n${rest}`;
    for (const [name, yaml] of Object.entries({
      ayrıcalık: service("privileged: true"),
      "sunucu ağı": service("network_mode: host"),
      "ek yetki": service("cap_add: [SYS_ADMIN]"),
      aygıt: service("devices: [/dev/sda]"),
      "docker soketi": service('volumes: ["/var/run/docker.sock:/var/run/docker.sock"]'),
      "göreli klasör": service('volumes: ["./veri:/veri"]'),
      "uzun yazılmış klasör": service("volumes: [{ type: bind, source: /etc, target: /etc2 }]"),
      "değişkenden gelen klasör": service('volumes: ["${KLASOR}:/veri"]'),
      "driver_opts ile klasör": service('volumes: ["v:/veri"]', "volumes: { v: { driver_opts: { type: none, o: bind, device: /etc } } }"),
      "başkasının verisi": service('volumes: ["v:/veri"]', "volumes: { v: { external: true } }"),
      "sistem klasörü": service('volumes: ["v:/proc/x"]', "volumes: { v: }"),
      "bilinmeyen ayar": service("oom_score_adj: -1000"),
      "başka dosya": service('extends: { file: "../../etc/passwd", service: x }'),
      "depo dışı derleme": 'services: { web: { build: "../..", ports: ["80"] } }',
      "başka uygulamanın yerel imajı": "services: { web: { image: \"sp-app/m1-site:3\", ports: [\"80\"] } }",
      "tam adıyla yerel imaj": "services: { web: { image: \"docker.io/sp-app/m1-site:3\", ports: [\"80\"] } }",
      "uzak derleme": 'services: { web: { build: "https://ornek.test/x.git", ports: ["80"] } }',
      "eksik değişken": service('environment: { A: "${YOK}" }'),
      döngü: 'services: { web: { image: "a:1", ports: ["80"], depends_on: [b] }, b: { image: "b:1", depends_on: [web] } }',
      "belirsiz servis": 'services: { a: { image: "a:1", ports: ["80"] }, b: { image: "b:1", ports: ["81"] } }',
      "servis yok": "services: {}",
    })) {
      await assert.rejects(read(yaml, { KLASOR: "/etc" }), DetectError, name);
    }
    // Paketi Compose'a kapalı müşteri, servisi seçemeyen dosyada da asıl nedeni görür.
    await fs.writeFile(path.join(dir, "compose.yaml"), 'services: { a: { image: "a:1", ports: ["80"] }, b: { image: "b:1", ports: ["81"] } }');
    const asked = { compose: null, build_command: null, start_command: null, port: null };
    const closed = { owner: 1, compose: false, build_minutes: 5, disk_mb: null };
    await assert.rejects(planFor({ ...asked, policy: closed }, dir), /Compose projeleri kapalı/);
    await assert.rejects(planFor({ ...asked, compose: "a", policy: closed }, dir), /Compose projeleri kapalı/);
    await assert.rejects(planFor({ ...asked, policy: { ...closed, compose: true } }, dir), /hangi servisin/);
    assert.equal((await planFor({ ...asked, compose: "a", policy: null }, dir)).kind, "compose");
    const bomb = ["a: &a [x,x,x,x,x,x,x,x,x]", ..."bcdefghi".split("").map((key, i) => `${key}: &${key} [${Array(9).fill(`*${"abcdefgh"[i]}`).join(",")}]`)].join("\n");
    await assert.rejects(read(`${bomb}\nservices: { web: { image: "a:1" } }`), DetectError, "şişen dosya");
    await fs.rm(path.join(dir, "compose.yaml"));
    await fs.symlink("/etc/hostname", path.join(dir, "compose.yaml"));
    await assert.rejects(readCompose(dir, null, {}, null), DetectError, "depo dışını gösteren bağ");
    assert.equal(interpolate("$$A ${A:+var} ${B:-yok} ${B-}", { A: "1" }), "$A var yok ");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Depodaki `build.args` adları docker komutunun ortamına geçmemeli: LD_PRELOAD agent'ın yetkisiyle kod çalıştırırdı. */
async function testBuildArguments(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-build-"));
  const PATH = process.env.PATH;
  try {
    await fs.mkdir(path.join(dir, "bin"));
    await fs.writeFile(path.join(dir, "Dockerfile"), "FROM scratch\n");
    await fs.writeFile(path.join(dir, "bin", "docker"), `#!/bin/sh\n[ "$2" != build ] || { env > ${dir}/env; printf '%s\\n' "$@" > ${dir}/args; }\n`, { mode: 0o755 });
    process.env.PATH = `${dir}/bin:${PATH}`;
    const releases = new Releases({} as never, "", {} as never, dir);
    const hostile = { GIT_DIR: "sahte", GIT_CONFIG_COUNT: "1", LD_PRELOAD: "/x.so", HTTPS_PROXY: "http://x", SURUM: "a b=c" };
    await (releases as unknown as { build: (...args: unknown[]) => Promise<void> }).build(
      { id: 1, env: { NEXT_PUBLIC_AD: "açık", GIZLI: "sir" }, volumes: [], policy: null }, "dockerfile", dir, "x:1", { add: () => {} },
      { context: ".", dockerfile: "Dockerfile", target: null, args: hostile },
    );
    const environment = await fs.readFile(path.join(dir, "env"), "utf8");
    for (const name of Object.keys(hostile)) assert.ok(!new RegExp(`^${name}=`, "m").test(environment), `${name} docker komutunun ortamına geçti`);
    const args = await fs.readFile(path.join(dir, "args"), "utf8");
    assert.ok(args.includes("--build-arg\nSURUM=a b=c\n") && args.includes("--build-arg\nNEXT_PUBLIC_AD=açık\n"));
    assert.ok(!(environment + args).includes("sir"), "gizli değişken derleme geçmişine yazılmamalı");
  } finally {
    process.env.PATH = PATH;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Panelin arşivinden gelen veri: özeti tutmayan hiçbir şey saklanmaz, saklanan aynen geri okunur. */
async function testBackupTransfer(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-backup-"));
  let volumeExists = false;
  const docker = { raw: async () => { if (!volumeExists) throw new DockerError(404, "yok"); return Buffer.alloc(0); } };
  const agent = buildAgent(docker as never, new Releases(docker as never, "", {} as never, dir));
  try {
    const data = crypto.randomBytes(300_000);
    const meta = { image: "ornek@sha256:1", version: "1.0", data_path: "/veri", size_bytes: String(data.length), sha256: crypto.createHash("sha256").update(data).digest("hex") };
    const put = (id: string, query: Record<string, string>, payload = data) =>
      agent.inject({ method: "PUT", url: `/v1/apps/ornek/backups/${id}/data?${new URLSearchParams(query)}`, headers: { "content-type": "application/gzip" }, payload });
    assert.equal((await put("100", { ...meta, sha256: "0".repeat(64) })).statusCode, 422, "özeti tutmayan yedek");
    assert.equal((await put("100", meta, data.subarray(0, 1000))).statusCode, 422, "yarım gelen yedek");
    assert.equal((await put("100", { ...meta, size_bytes: "1000" })).statusCode, 422, "beklenenden büyük yedek");
    assert.equal((await put("100", { ...meta, data_path: "/veri/../etc" })).statusCode, 400);
    assert.equal((await put("..%2Fx", meta)).statusCode, 400);
    assert.deepEqual(await fs.readdir(path.join(dir, "backups", "ornek")), [], "reddedilen yedek iz bırakmamalı");
    const saved = await put("100", meta);
    assert.equal(saved.statusCode, 201, saved.body);
    const back = await agent.inject({ method: "GET", url: "/v1/apps/ornek/backups/100/data" });
    assert.ok(back.rawPayload.equals(data), "aynı veri geri okunmalı");
    volumeExists = true;
    assert.equal((await put("101", meta)).statusCode, 409, "duran verinin üzerine yazılmamalı");
  } finally {
    await agent.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Ubuntu 24.04'ün AppArmor profili MySQL'e giden sinyalleri engeller; veritabanı
 * yalnız içeriden kapanır. Yeni açılan veritabanı bu komuta hemen yanıt vermez.
 */
async function testRemoveStartingDatabase(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-remove-"));
  const containers = new Set(["web", "db"]);
  const volumes = new Set(["sp-ghost_data.1", "sp-ghost_db.1"]);
  let running = true;
  let attempts = 0;
  const raw = async (method: string, url: string) => {
    const target = url.split(/[/?]/)[2];
    if (url.endsWith("/exec")) attempts++;
    // İlk iki deneme veritabanı bağlantı kabul etmeden gelir.
    if (url.startsWith("/exec/") && url.endsWith("/start") && attempts > 2) running = false;
    if (target === "db" && running && (url.includes("/stop") || method === "DELETE")) throw new DockerError(500, "permission denied");
    if (method === "DELETE" && url.startsWith("/containers/")) containers.delete(target);
    if (method === "DELETE" && url.startsWith("/volumes/")) {
      if (target === "sp-ghost_db.1" && containers.has("db")) throw new DockerError(409, "volume is in use");
      volumes.delete(target);
    }
    return Buffer.alloc(0);
  };
  const json = async (method: string, url: string) => {
    await raw(method, url);
    if (url.startsWith("/volumes")) return { Volumes: [...volumes].map((Name) => ({ Name })) };
    if (url.startsWith("/exec/")) return { Running: false, ExitCode: running ? 1 : 0 };
    if (url.endsWith("/exec")) return { Id: "1" };
    return { State: { Running: running } };
  };
  const relay = { set: async () => {}, remove: async () => {} };
  const database = { container: "db", image: "mysql", volume: "sp-ghost_db.1", password: "gizli-parola", stop: { cmd: ["mysqladmin", "shutdown"], password_env: "MYSQL_PWD" } };
  const kept = { id: 1, container: "web", image: "ghost", port: 1, data: { volume: "sp-ghost_data.1", path: "/veri", version: "1", database } };
  try {
    await fs.writeFile(path.join(dir, "apps.json"), JSON.stringify({ ghost: { active: 1, releases: [kept] } }));
    const releases = new Releases({ raw, json } as never, "", relay as never, dir);
    await releases.start();
    await releases.remove("ghost", true);
    assert.deepEqual([[...containers], [...volumes]], [[], []], "açılmakta olan veritabanı da verisiyle kaldırılmalı");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Trafik değişirken açık bağlantı eski sürümde kalır, yeni bağlantı yenisine gider. */
async function testRelay(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-relay-"));
  const servers = ["eski", "yeni"].map((name) => http.createServer((_request, response) => response.end(name)));
  const ports: number[] = [];
  for (const server of servers) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    ports.push((server.address() as { port: number }).port);
  }
  const relay = new Relay(dir);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = (options: http.RequestOptions = {}) =>
    new Promise<string>((resolve, reject) => {
      http
        .get({ socketPath: path.join(dir, "ornek.sock"), path: "/", agent: false, ...options }, (response) => {
          let body = "";
          response.on("data", (part) => (body += part)).on("end", () => resolve(body));
        })
        .on("error", reject);
    });
  try {
    await relay.set("ornek", ports[0]);
    assert.equal(await get({ agent }), "eski");
    await relay.set("ornek", ports[1]);
    assert.equal(await get({ agent }), "eski", "açık bağlantı kopmamalı");
    assert.equal(await get(), "yeni");
    await relay.remove("ornek");
    await assert.rejects(get());
  } finally {
    agent.destroy();
    await relay.close();
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Arka plandaki yenileme ile "sertifika al" isteği çakışınca certbot kendi kilidine takılmamalı. */
async function testCertificateQueue(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-web-"));
  await fs.mkdir(path.join(dir, "bin"));
  const PATH = process.env.PATH;
  const bin = async (name: string, script: string) => fs.writeFile(path.join(dir, "bin", name), `#!/bin/sh\n${script}`, { mode: 0o755 });
  await bin("nginx", "echo 'nginx version: nginx/1.24.0' >&2\n");
  // Gerçek certbot gibi: ikinci kopyayı reddeder, sertifikayı live/<ad> altına yazar.
  await bin("certbot", `cd ${dir} || exit 1
mkdir lock 2>/dev/null || { echo 'Another instance of Certbot is already running.' >&2; echo 'Ask for help or search for solutions' >&2; exit 1; }
while [ $# -gt 1 ]; do [ "$1" = --cert-name ] && name=$2; [ "$1 $2" = '-d www.uc.test' ] && { rmdir lock; exit 1; }; shift; done
echo "$name" >> runs; sleep 0.3; mkdir -p "certbot/live/$name"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 90 -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \\
  -keyout "certbot/live/$name/privkey.pem" -out "certbot/live/$name/fullchain.pem" 2>/dev/null
rmdir lock
`);
  process.env.PATH = `${dir}/bin:${PATH}`;
  const web = new NodeWeb({ dir, transitPort: 1, tls: { cert: "", key: "", ca: "" } });
  const lookup = dns.lookup;
  Object.assign(web, { reload: async () => {} }); // Nginx'in kendisi node-vm-test.sh'te sınanır
  try {
    await web.start();
    const site = { app: "ornek", paused: false, basic_auth: null, certificate: null };
    await Promise.all([web.publish("bir.test", site), web.publish("iki.test", site)]);
    await Promise.all([web.issueNow("bir.test"), web.issueNow("iki.test"), web.issueNow("bir.test")]);
    assert.deepEqual((await fs.readFile(path.join(dir, "runs"), "utf8")).trim().split("\n").sort(), ["bir.test", "iki.test"], "her ad için tek alım");
    // www başka sunucuyu gösterse de ana ad sertifikasını alır.
    dns.lookup = (async () => ({ address: "192.0.2.1", family: 4 })) as unknown as typeof dns.lookup;
    await web.publish("uc.test", site);
    await web.issueNow("uc.test");
    const third = (await web.status()).sites.find((item) => item.domain === "uc.test");
    assert.deepEqual([third?.certificate_error, Boolean(third?.https)], [null, true]);
    // Agent yeniden açılınca yayındaki sitenin portu ilk yazımda bilinir; yoksa site 503 verirdi.
    await web.close();
    const again = new NodeWeb({ dir, transitPort: 1, tls: { cert: "", key: "", ca: "" } });
    Object.assign(again, { reload: async () => {} });
    await again.start([["ornek", 28001]]);
    const conf = (await fs.readdir(path.join(dir, "sites"))).filter((name) => name.startsWith("bir.test"));
    assert.match(await fs.readFile(path.join(dir, "sites", conf[0]), "utf8"), /127\.0\.0\.1:28001/);
    await again.close();
  } finally {
    dns.lookup = lookup;
    await web.close();
    process.env.PATH = PATH;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Minimal stored ZIP builder for unit tests (supports custom entry names & Unix modes). */
function buildTestZip(entries: Array<{ name: string; content: string; unixMode?: number }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const dataBuf = Buffer.from(item.content, "utf8");
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, dataBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(((item.unixMode ?? 0o100644) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lfh.length + nameBuf.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function testDotnetAndZip(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-dotnet-"));
  const project = async (files: Record<string, string>) => {
    const root = await fs.mkdtemp(path.join(dir, "d-"));
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), content);
    }
    return root;
  };
  try {
    // 1) .NET 10 LTS + package.json içeren proje Node olarak yanlış algılanmamalı.
    const net10 = await detect(
      await project({
        "WebApp.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
        "Properties/launchSettings.json": '{"profiles":{"http":{"applicationUrl":"http://localhost:5000"}}}',
        "package.json": JSON.stringify({ scripts: { start: "node index.js" } }),
      }),
    );
    assert.deepEqual([net10.kind, net10.runtime_version, net10.port, net10.entry_dll], ["dotnet", "10.0", 8080, "WebApp.dll"]);
    assert.equal(net10.eol_warning, undefined, ".NET 10 LTS destek dışı uyarısı vermemeli");
    assert.equal(net10.data_protection_dir, DATA_PROTECTION_DIR);

    // 2) Destek dışı net8.0 / net9.0: hedef sürüm değiştirilmeden korunur, dürüst uyarı verilir.
    const net8 = await detect(
      await project({
        "OldApi.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
      }),
    );
    assert.equal(net8.runtime_version, "8.0");
    assert.match(net8.eol_warning ?? "", /10 Kasım 2026/);

    // 3) Blazor WebAssembly statik olarak ayrışır.
    const wasm = await detect(
      await project({
        "Client.csproj": '<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
      }),
    );
    assert.deepEqual([wasm.kind, wasm.port, wasm.output_dir], ["blazor-wasm", 80, "wwwroot"]);
    const wasmDocker = dockerfileFor(wasm, []);
    assert.match(wasmDocker, /FROM mcr\.microsoft\.com\/dotnet\/sdk:10\.0 AS build/);
    assert.match(wasmDocker, /FROM nginx:/);
    assert.match(wasmDocker, /application\/wasm wasm/);

    // 4) Çok projeli .slnx çözüm: sessiz tahmin yapılmaz, aday listesi döner; seçilince çalışır.
    const multiRoot = await project({
      "App.slnx": '<Solution><Project Path="WebA/WebA.csproj" /><Project Path="WebB/WebB.csproj" /><Project Path="Lib/Lib.csproj" /></Solution>',
      "WebA/WebA.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
      "WebB/WebB.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
      "Lib/Lib.csproj": '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
    });
    const multiErr = await detect(multiRoot).catch((e: unknown) => e);
    assert.ok(multiErr instanceof DetectError && multiErr.plan?.projects?.length === 2, "çok projeli çözüm adayları sunmalı");
    const chosen = await detect(multiRoot, "WebB/WebB.csproj");
    assert.equal(chosen.project_file, "WebB/WebB.csproj");
    assert.equal(chosen.entry_dll, "WebB.dll");

    // 5) Klasik ASP.NET Framework / Web Forms & WPF: Windows'a özel olarak bildirilir.
    const legacyErr = await detect(
      await project({
        "OldSite.csproj": '<Project ToolsVersion="15.0"><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Web" /></ItemGroup></Project>',
        "Default.aspx": "<%@ Page Language=\"C#\" %>",
      }),
    ).catch((e: unknown) => e);
    assert.ok(legacyErr instanceof DetectError && legacyErr.plan?.windows_only === true, "ASP.NET Framework Windows'a yönlendirilmeli");
    assert.match(legacyErr.message, /Windows Hosting/);

    const winTfmErr = await detect(
      await project({
        "WinOnly.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0-windows</TargetFramework></PropertyGroup></Project>',
      }),
    ).catch((e: unknown) => e);
    assert.ok(winTfmErr instanceof DetectError && winTfmErr.plan?.windows_only === true);

    // 6) Hazır dotnet publish paketi: SDK kullanmadan doğrudan aspnet runtime imajı.
    const pubPlan = await detect(
      await project({
        "ReadyApp.dll": "binary",
        "ReadyApp.runtimeconfig.json": JSON.stringify({
          runtimeOptions: { tfm: "net10.0", frameworks: [{ name: "Microsoft.AspNetCore.App", version: "10.0.1" }] },
        }),
      }),
    );
    assert.deepEqual([pubPlan.kind, pubPlan.runtime_version, pubPlan.entry_dll], ["dotnet-publish", "10.0", "ReadyApp.dll"]);
    const pubDocker = dockerfileFor(pubPlan, []);
    assert.ok(!/dotnet\/sdk:/.test(pubDocker), "hazır yayın paketinde SDK imajı olmamalı");
    assert.match(pubDocker, /FROM mcr\.microsoft\.com\/dotnet\/aspnet:10\.0/);
    assert.match(pubDocker, /USER app/);

    // 7) Özel NuGet sırrı yalnız BuildKit secret mount ile geçer; katmana/Dockerfile'a yazılmaz; SDK çalışma aşamasında yok.
    const df = dockerfileFor(net10, ["DB_PASS"], ["/app/uploads"], { hasNugetSecret: true, runTests: true });
    assert.match(df, /--mount=type=secret,id=sp_nuget_config,target=\/tmp\/sp-nuget\.config/);
    assert.match(df, /dotnet test --no-restore -c Release/);
    assert.match(df, /FROM mcr\.microsoft\.com\/dotnet\/aspnet:10\.0/);
    assert.match(df, /USER app/);
    assert.match(df, /ASPNETCORE_FORWARDEDHEADERS_ENABLED=true/);
    assert.match(df, new RegExp(DATA_PROTECTION_DIR.replace(/[/.]/g, "\\$&")));

    // 8) Güvenli ZIP açıcı: geçerli ZIP açılır, Zip Slip ve symlink reddedilir.
    const goodZip = path.join(dir, "good.zip");
    await fs.writeFile(
      goodZip,
      buildTestZip([
        { name: "app-main/Sample.csproj", content: '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>' },
        { name: "app-main/Program.cs", content: "var app = WebApplication.Create(); app.Run();" },
      ]),
    );
    const outDir = path.join(dir, "out");
    const extracted = await extractSafeZip(goodZip, outDir);
    assert.equal((await detect(extracted.root)).kind, "dotnet");

    const slipZip = path.join(dir, "slip.zip");
    await fs.writeFile(slipZip, buildTestZip([{ name: "../../etc/evil", content: "nope" }]));
    await assert.rejects(extractSafeZip(slipZip, path.join(dir, "out-slip")), ZipError);

    const symZip = path.join(dir, "sym.zip");
    await fs.writeFile(symZip, buildTestZip([{ name: "link.txt", content: "/etc/passwd", unixMode: 0o120777 }]));
    await assert.rejects(extractSafeZip(symZip, path.join(dir, "out-sym")), ZipError);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function runAgentSelfTest(): Promise<void> {
  testSpec();
  testParsing();
  testReleaseInput();
  await testDetect();
  await testDotnetAndZip();
  await testCompose();
  await testRelay();
  await testState();
  await testPolicies();
  await testBackupTransfer();
  await testBuildArguments();
  await testCertificateQueue();
  await testRemoveStartingDatabase();
  await testServer();
  console.log("✓ agent self-test geçti (yalnız tanımlı işlemler; ayrıcalık, sunucu klasörü ve sınırsız kaynak reddedilir)");
}
