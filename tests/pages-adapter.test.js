import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const adapterUrl = new URL("../public/github-pages.js", import.meta.url);

async function createAdapter(nativeFetch, { localStorageValues = {} } = {}) {
  const documentListeners = {};
  const windowListeners = {};
  const elements = {};
  const makeNode = tagName => ({
    tagName, children: [], style: {}, textContent: "", className: "", href: "", download: "",
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.children.push(item); },
    replaceChildren(...items) { this.children = items; },
    addEventListener() {},
    setAttribute() {},
    remove() {}
  });
  elements["music-list"] = makeNode("div");
  elements["global-audio"] = { canPlayType() { return "probably"; } };
  elements["stat-songs"] = makeNode("span");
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
    getElementById(id) { return elements[id] || null; },
    createElement(tagName) { return makeNode(tagName); }
  };
  const storage = (values = {}) => ({
    getItem(key) { return Object.hasOwn(values, key) ? values[key] : null; },
    setItem(key, value) { values[key] = String(value); },
    removeItem(key) { delete values[key]; }
  });
  const context = {
    window, document,
    location: { href: "https://qmjy1.github.io/", origin: "https://qmjy1.github.io" },
    localStorage: storage(localStorageValues),
    sessionStorage: storage(),
    URL, URLSearchParams, Request, Response, AbortController,
    setTimeout, clearTimeout, Date, console, currentPlaylist: [], currentSongIndex: -1
  };
  const source = await readFile(adapterUrl, "utf8");
  new vm.Script(source, { filename: "github-pages.js" }).runInNewContext(context);
  return { window, documentListeners, windowListeners, elements };
}

test("fresh Worker profile data overrides a stale browser-local snapshot", async () => {
  const { window, elements } = await createAdapter(async input => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://qmjy1.github.io/data/profile.json") {
      return new Response(JSON.stringify({ nickname: "静态昵称" }), { status: 200 });
    }
    if (url === "https://qmjy-portal.qmjy.workers.dev/profile/get") {
      return new Response(JSON.stringify({ nickname: "服务器最新昵称" }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  }, {
    localStorageValues: { "qmjy-pages-profile": JSON.stringify({ nickname: "旧本地昵称" }) }
  });
  elements["p-name"] = { textContent: "" };
  await window.loadProfile();
  assert.equal(elements["p-name"].textContent, "服务器最新昵称");
});

test("server avatar is preferred and the legacy local avatar remains an outage fallback", async () => {
  const legacyAvatar = "data:image/png;base64,b2xk";
  const { window, elements } = await createAdapter(async input => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://qmjy1.github.io/data/profile.json") {
      return new Response(JSON.stringify({ nickname: "静态昵称" }), { status: 200 });
    }
    if (url === "https://qmjy-portal.qmjy.workers.dev/profile/get") {
      return new Response(JSON.stringify({ nickname: "服务器昵称" }), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  }, {
    localStorageValues: {
      "qmjy-pages-profile": JSON.stringify({ nickname: "旧昵称" }),
      "qmjy-pages-avatar": legacyAvatar
    }
  });
  elements["p-name"] = { textContent: "" };
  elements["home-avatar-img"] = { src: "", onerror: null };
  await window.loadProfile();
  assert.equal(elements["p-name"].textContent, "服务器昵称");
  assert.match(elements["home-avatar-img"].src, /^https:\/\/qmjy-portal\.qmjy\.workers\.dev\/avatar\?/);
  elements["home-avatar-img"].onerror();
  assert.equal(elements["home-avatar-img"].src, legacyAvatar);
});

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
    if (url === "https://qmjy1.github.io/data/community-music.json") {
      return new Response("[]", { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  });
  const response = await window.fetch("/music/list");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), snapshot);
  assert.equal(calls.filter(url => url === "https://qmjy-portal.qmjy.workers.dev/music/list").length, 2);
});

test("static and community music manifests merge offline and both use Pages audio URLs", async () => {
  const staticSnapshot = [
    { name: "static-track", file: "二次元/static track.mp3", category: "静态" }
  ];
  const communitySnapshot = [
    { name: "community-track", file: "community/track.mp3", category: "社区" }
  ];
  const calls = [];
  const { window, elements } = await createAdapter(async input => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url === "https://qmjy-portal.qmjy.workers.dev/music/list") {
      return new Response(JSON.stringify({ error: "offline" }), { status: 503 });
    }
    if (url === "https://qmjy1.github.io/data/music.json") {
      return new Response(JSON.stringify(staticSnapshot), { status: 200 });
    }
    if (url === "https://qmjy1.github.io/data/community-music.json") {
      return new Response(JSON.stringify(communitySnapshot), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  });
  await window.loadMusicList();
  const rows = elements["music-list"].children;
  assert.equal(rows.length, 2);
  const communityDownload = rows[0].children[1].children[1];
  const staticDownload = rows[1].children[1].children[1];
  assert.equal(communityDownload.href, "https://qmjy1.github.io/music/community/track.mp3");
  assert.equal(staticDownload.href, "https://qmjy1.github.io/music/%E4%BA%8C%E6%AC%A1%E5%85%83/static%20track.mp3");
  assert.equal(elements["stat-songs"].textContent, "2");
  assert.ok(calls.includes("https://qmjy1.github.io/data/community-music.json"));
});

test("homepage statistics use static forum and music counts when the Worker is offline", async () => {
  const calls = [];
  const { window } = await createAdapter(async input => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url === "https://qmjy-portal.qmjy.workers.dev/stats/get") {
      return new Response(JSON.stringify({ error: "offline" }), { status: 503 });
    }
    if (url === "https://qmjy1.github.io/data/forum.json") {
      return new Response(JSON.stringify([{ content: "a" }, { content: "b" }, { content: "c" }]), { status: 200 });
    }
    if (url === "https://qmjy1.github.io/data/music.json") {
      return new Response(JSON.stringify([{ name: "one" }, { name: "two" }]), { status: 200 });
    }
    if (url === "https://qmjy1.github.io/data/community-music.json") {
      return new Response(JSON.stringify([{ name: "community" }]), { status: 200 });
    }
    throw new Error("Unexpected request: " + url);
  });
  const response = await window.fetch("/stats/get?t=offline");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    days: 0, posts: 3, songs: 3, database_available: false
  });
  assert.equal(calls.filter(url => url.startsWith("https://qmjy-portal.qmjy.workers.dev/stats/get")).length, 2);
});

test("static snapshot read failures are bounded and return a safe empty fallback", async () => {
  const calls = [];
  const { window } = await createAdapter(async input => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.startsWith("https://qmjy-portal.qmjy.workers.dev/music/list")) {
      return new Response(JSON.stringify({ error: "offline" }), { status: 503 });
    }
    if (url === "https://qmjy1.github.io/data/music.json" || url === "https://qmjy1.github.io/data/community-music.json") {
      throw new TypeError("network unavailable");
    }
    throw new Error("Unexpected request: " + url);
  });
  const response = await window.fetch("/music/list");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(calls.filter(url => url.startsWith("https://qmjy-portal.qmjy.workers.dev/music/list")).length, 2);
  assert.equal(calls.filter(url => url === "https://qmjy1.github.io/data/music.json").length, 2);
  assert.equal(calls.filter(url => url === "https://qmjy1.github.io/data/community-music.json").length, 2);
});
