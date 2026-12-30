import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { middleware } from "../middleware";

async function run() {
  const original = globalThis.fetch;
  try {
    for (const [role, databases, status, allowed] of [
      ["admin", false, 200, true],
      ["customer", true, 200, true],
      ["customer", false, 200, false],
      ["customer", "true", 200, false],
      ["admin", true, 401, false],
    ] as const) {
      globalThis.fetch = async () => Response.json({ user: { role, rights: { databases } } }, { status });
      const response = await middleware(new NextRequest("https://panel.test/adminer/", {
        headers: { cookie: "studio_session=test" },
      }));
      assert.equal(response.headers.get("x-middleware-next") === "1", allowed);
    }
  } finally {
    globalThis.fetch = original;
  }
}

void run();
