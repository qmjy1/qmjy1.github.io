import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

class FakeStatement {
  constructor(sql) { this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async run() { return { meta: { changes: 1 } }; }
  async first() {
    if (this.sql.startsWith("SELECT count FROM rate_limits")) return { count: 1 };
    return null;
  }
}
class FakeD1 {
  prepare(sql) { return new FakeStatement(sql); }
}
const makeRequest = message => new Request("https://portal.example/chat", {
  method: "POST",
  headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.30" },
  body: JSON.stringify({ message })
});
const env = () => ({ DB: new FakeD1(), DEEPSEEK_API_KEY: "test-only-secret", DEEPSEEK_MODEL: "deepseek-chat" });

test("AI chat returns a successful upstream completion", async t => {
  let requestUrl = "";
  let authorization = "";
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    requestUrl = String(input instanceof Request ? input.url : input);
    authorization = new Headers(init.headers).get("authorization") || "";
    return new Response(JSON.stringify({
      choices: [{ message: { content: "测试回复" } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const response = await worker.fetch(makeRequest("你好"), env());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reply, "测试回复");
  assert.equal(requestUrl, "https://api.deepseek.com/chat/completions");
  assert.equal(authorization, "Bearer test-only-secret");
});

test("AI chat converts a non-JSON provider rate-limit response to a safe message", async t => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("rate limited", { status: 429 }));
  const response = await worker.fetch(makeRequest("你好"), env());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).reply, "AI 服务当前请求繁忙，请稍后重试。");
});

test("AI chat distinguishes upstream timeouts from generic provider failures", async t => {
  const timeout = new Error("internal timeout diagnostic");
  timeout.name = "TimeoutError";
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => { throw timeout; });
  const response = await worker.fetch(makeRequest("你好"), env());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).reply, "AI 服务响应超时，请稍后重试。");
});

test("AI chat distinguishes D1 preparation failures from provider outages", async t => {
  t.mock.method(console, "error", () => {});
  const brokenDb = {
    prepare() {
      return {
        bind() { return this; },
        async run() { throw new Error("private D1 diagnostic"); },
        async first() { throw new Error("private D1 diagnostic"); }
      };
    }
  };
  const response = await worker.fetch(makeRequest("你好"), {
    DB: brokenDb,
    DEEPSEEK_API_KEY: "test-only-secret"
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reply, "AI 服务暂时无法处理请求，请稍后重试。");
});

test("AI chat returns a client error for malformed JSON instead of misreporting an upstream outage", async () => {
  const response = await worker.fetch(new Request("https://portal.example/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{invalid"
  }), env());
  assert.equal(response.status, 400);
  assert.equal((await response.json()).reply, "请求格式无效。");
});
