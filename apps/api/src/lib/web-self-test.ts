import assert from "node:assert/strict";
import { buildVhostConfig } from "./nginxTemplate.js";
import { buildLocationBlock } from "./runtime.js";
import { DEFAULT_WEB, documentRootSchema, phpLines, phpSettingsSchema, redirectLines, redirectLoop, redirectSchema, webSettingsSchema } from "./web-settings.js";

const rule = (from: string, to: string, extra: object = {}) => redirectSchema.parse({ from, to, ...extra });

export async function runWebSelfTest(): Promise<void> {
  // Varsayılan ayar v2 çıktısını değiştirmez.
  const root = "/var/www/vhosts/ornek.test/public";
  const php = { runtime_type: "php" as const, php_version: "8.4", proxy_port: null };
  for (const runtime of [php, { runtime_type: "static" as const, php_version: null, proxy_port: null }, { runtime_type: "proxy" as const, php_version: null, proxy_port: 4100 }]) {
    const plain = await buildVhostConfig("ornek.test", root, runtime);
    const same = await buildVhostConfig("ornek.test", root, { ...runtime, web: DEFAULT_WEB, aliases: [] });
    assert.equal(same.content, plain.content);
  }

  // Yönlendirme döngüsü: doğrudan, zincirle, kendi adıyla ve önekle.
  assert.ok(redirectLoop([rule("/a", "/a")], []));
  assert.ok(redirectLoop([rule("/a", "/b"), rule("/b", "/a")], []));
  assert.ok(redirectLoop([rule("/a", "https://www.ornek.test/a")], ["ornek.test", "www.ornek.test"]));
  assert.ok(redirectLoop([rule("/eski", "/eski/yeni", { match: "prefix" })], []));
  assert.equal(redirectLoop([rule("/a", "/b"), rule("/b", "/c")], []), null);
  assert.equal(redirectLoop([rule("/a", "https://baska.test/a")], ["ornek.test"]), null);

  assert.deepEqual(redirectLines([]), []);
  const [, exact, prefix] = redirectLines([rule("/a.html", "/b", { keep_query: false }), rule("/eski/", "https://b.test/yeni", { match: "prefix", code: 302 })]);
  assert.equal(exact, '    rewrite "^/a\\.html$" "/b?" permanent;');
  assert.equal(prefix, '    rewrite "^(?!/\\.well-known/acme-challenge/)/eski(/.*)?$" "https://b.test/yeni$1" redirect;');
  // Nginx ayarına kaçış karakteri giremez.
  for (const bad of ['/a"b', "/a;b", "/a$b", "/a\nb", "a", "/a{b"]) assert.ok(!redirectSchema.safeParse({ from: bad, to: "/x" }).success, bad);
  for (const bad of ['/x"', "javascript:alert(1)", "/x$uri", "/x;", "//kotu.test\n"]) assert.ok(!redirectSchema.safeParse({ from: "/a", to: bad }).success, bad);
  assert.ok(!redirectSchema.safeParse({ from: "/.well-known/acme-challenge/x", to: "/" }).success);

  assert.ok(!phpSettingsSchema.safeParse({ upload_mb: 200, post_mb: 100, memory_mb: 512 }).success);
  assert.ok(!phpSettingsSchema.safeParse({ upload_mb: 200, memory_mb: 128 }).success);
  assert.ok(phpSettingsSchema.safeParse({ upload_mb: 200, post_mb: 210, memory_mb: 256 }).success);
  assert.deepEqual(phpLines({ memory_mb: 256, max_execution_time: 120, workers: 8 }), [
    "php_admin_value[memory_limit] = 256M",
    "php_value[max_execution_time] = 120",
    "request_terminate_timeout = 150s",
    "; workers=8",
  ]);
  for (const bad of ["../x", "mail", "mail/x", "/etc", "a b", ".git", "a/../b"]) assert.ok(!documentRootSchema.safeParse(bad).success, bad);
  assert.ok(documentRootSchema.safeParse("public/web").success);

  const web = webSettingsSchema.parse({ engine: "apache", noindex: true, error_pages: { "404": "/yok.html" }, php: { upload_mb: 100, post_mb: 100, memory_mb: 256 } });
  const block = buildLocationBlock({ ...php, web }, { root: "/r", phpSocket: "/s", apachePort: 40007 }, "ornek.test");
  for (const part of ["client_max_body_size 100m;", 'X-Robots-Tag "noindex, nofollow"', "error_page 404 /yok.html;", "proxy_pass http://172.19.0.1:40007;"]) assert.ok(block.includes(part), part);

  const both = await buildVhostConfig("ornek.test", root, { ...php, web: webSettingsSchema.parse({ canonical: "www" }), aliases: [{ name: "ikinci.test", kind: "alias" }, { name: "park.test", kind: "redirect" }] });
  assert.match(both.content, /if \(\$host = "ornek\.test"\) \{ set \$sp_main "\$\{sp_proto\}:\/\/www\.ornek\.test"; \}/);
  assert.match(both.content, /# sp-alias: ikinci\.test www\.ikinci\.test/);
  assert.match(both.content, /return 301 \$scheme:\/\/www\.ornek\.test\$request_uri;/);
}
