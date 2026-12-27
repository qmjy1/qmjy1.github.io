import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const adapterUrl = new URL("../public/github-pages.js", import.meta.url);

async function createAdapter(nativeFetch) {
  const documentListeners = {};
  const windowListeners = {};
  const window = {
    fetch: nativeFetch,
    addEventListener(name, callback) { windowListeners[name] = callback; },
    setInterval() { return 1; },
    prompt() { return null; }
  };
  const document = {
    baseURI: "https://qmjy1.github.io/",
    hidden: false,
    body: { appendChild() {} },
    addEventListener(name, callback) { documentListeners[name] = callback; },
    getElementById() { return null; },
    createElement() { return { style: {}, setAttribute() {}, remove() {} }; }
  };
  const storage = () => ({
    getItem() { return null; },
    setItem() {},
    removeItem() {}
  });
  const context = {
    window, document,
    location: { href: "https://qmjy1.github.io/", origin: "https://qmjy1.github.io" },
    localStorage: storage(),
    sessionStorage: storage(),
    URL, URLSearchParams, Request, Response, AbortController,
    setTimeout, clearTimeout, Date, console
  };
  const source = await readFile(adapterUrl, "utf8");
  new vm.Script(source, { filename: "github-pages.js" }).runInNewContext(context);
  return { window, documentListeners, windowListeners };
}

test("Pages adapter retries a transient read failure once and reaches the Worker", async () => {
  const calls = [];
  const { window } = await createAdapter(async (input) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return calls.length === 1
      ? new Response(JSON.stringify({ error: "temporarily unavailable" }), { status: 503 })
      : new Response(JSON.stringify({ board: [] }), { status: 200 });
  });
  const response = await window.fetch("/api/state");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { board: [] });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(url => url === "https://qmjy-portal.qmjy.workers.dev/api/state"));
});

test("Pages adapter never automatically replays a failed write request", async () => {
  const calls = [];
  const { window } = await createAdapter(async (input, init = {}) => {
    calls.push({ url: String(input instanceof Request ? input.url : input), method: init.method });
    return new Response(JSON.stringify({ error: "temporary failure" }), { status: 503 });
  });
  const response = await window.fetch("/forum/post", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: "test" })
  });
  assert.equal(response.status, 503);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://qmjy-portal.qmjy.workers.dev/forum/post");
});

test("Pages adapter serves the static music snapshot when Worker reads fail", async () => {
  const calls = [];
  const snapshot = [{ name: "snapshot-track", file: "snapshot-track.mp3" }];
  const { window } = await createAdapter(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url === "https://qmjy-portal.qmjy.workers.dev/music/list") {
      return new Response(JSON.stringify({ error: "offline" }), { status: 503 });
    }
    if (url === "https://qmjy1.github.io/data/music.json") {
      return new Response(JSON.stringify(snapshot), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  });
  const response = await window.fetch("/music/list");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), snapshot);
  assert.equal(calls.filter(url => url === "https://qmjy-portal.qmjy.workers.dev/music/list").length, 2);
});
