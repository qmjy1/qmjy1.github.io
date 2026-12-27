import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const brokenDb = {
  prepare() {
    return {
      bind() { return this; },
      async first() { throw new Error("private database diagnostic"); },
      async all() { throw new Error("private database diagnostic"); },
      async run() { throw new Error("private database diagnostic"); }
    };
  }
};

const assets = {
  async fetch() {
    return new Response(JSON.stringify({ nickname: "静态恢复资料" }), {
      headers: { "content-type": "application/json" }
    });
  }
};

test("unexpected D1 errors become a CORS-readable JSON 503 without leaking internals", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const path of ["/profile/get", "/forum/get"]) {
    const response = await worker.fetch(new Request("https://portal.example" + path, {
      headers: { Origin: "https://qmjy1.github.io" }
    }), { DB: brokenDb, ASSETS: assets });
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://qmjy1.github.io", path);
    assert.match(response.headers.get("content-type") || "", /application\/json/i, path);
    const body = await response.json();
    assert.equal(body.code, "internal_error", path);
    assert.equal(body.error, "服务暂时不可用，请稍后重试。", path);
    assert.equal(JSON.stringify(body).includes("private database diagnostic"), false, path);
  }
});

test("statistics keep their static fallback when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://portal.example/stats/get"), {
    DB: brokenDb,
    ASSETS: assets
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.database_available, false);
  assert.equal(body.posts, 0);
  assert.equal(body.songs, 0);
});

test("Worker keeps expected route-level health degradation distinct from unexpected failures", async () => {
  const response = await worker.fetch(new Request("https://portal.example/health"), {
    DB: brokenDb,
    ASSETS: assets
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "degraded");
});
