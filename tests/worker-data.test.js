import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const snapshots = {
  "/data/profile.json": {
    nickname: "静态昵称",
    cn_name: "静态姓名",
    location: "静态位置",
    motto: "静态签名"
  },
  "/data/forum.json": [
    { content: "历史帖子", time: "历史时间" }
  ],
  "/data/music.json": [
    { name: "静态曲目", file: "static/track.mp3", category: "静态分类" }
  ],
  "/data/community-music.json": [
    { name: "社区曲目", file: "community/one.mp3", category: "社区分类" }
  ]
};

class PortalStatement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async first() {
    if (this.sql.startsWith("SELECT data FROM profile")) {
      return this.db.profileData ? { data: this.db.profileData } : null;
    }
    if (this.sql.startsWith("SELECT expires_at FROM admin_sessions")) {
      return { expires_at: Math.floor(Date.now() / 1000) + 3600 };
    }
    if (this.sql.startsWith("SELECT id FROM community_music WHERE sha256=")) {
      const track = this.db.music.find(item => item.sha256 === this.args[0]);
      return track ? { id: track.id || 1 } : null;
    }
    if (this.sql.startsWith("SELECT count FROM rate_limits")) return { count: 1 };
    if (this.sql.startsWith("SELECT COUNT(*) AS posts FROM forum_posts")) return { posts: this.db.posts.length };
    if (this.sql.startsWith("SELECT content_type, data FROM site_assets")) return this.db.assets.get("avatar") || null;
    return null;
  }
  async all() {
    if (this.sql.includes("FROM forum_posts ORDER BY")) return { results: this.db.posts.slice() };
    if (this.sql.startsWith("SELECT file FROM community_music")) {
      return { results: this.db.music.map(track => ({ file: track.file })) };
    }
    if (this.sql.includes("FROM community_music")) return { results: this.db.music.slice() };
    return { results: [] };
  }
  async run() {
    if (this.sql.startsWith("INSERT INTO profile")) this.db.profileData = this.args[0];
    if (this.sql.startsWith("INSERT INTO forum_posts(content)")) {
      this.db.posts.unshift({ content: this.args[0], time: "刚刚" });
    }
    if (this.sql.startsWith("INSERT INTO community_music")) {
      this.db.music.push({
        name: this.args[0], file: this.args[1], category: this.args[2],
        mime: this.args[3], sha256: this.args[4]
      });
    }
    if (this.sql.startsWith("INSERT INTO site_assets")) {
      this.db.assets.set("avatar", { content_type: this.args[0], data: this.args[1] });
    }
    return { meta: { changes: 1 } };
  }
}
class PortalD1 {
  constructor() {
    this.profileData = null;
    this.posts = [];
    this.music = [];
    this.assets = new Map();
  }
  prepare(sql) { return new PortalStatement(this, sql); }
}
function makeAssets() {
  return {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/avatar.png") return new Response("static-avatar", { status: 200 });
      const payload = snapshots[path];
      return payload
        ? new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })
        : new Response("not found", { status: 404 });
    }
  };
}
const makeEnv = () => ({ DB: new PortalD1(), ASSETS: makeAssets() });

test("profile reads merge D1 data with the static recovery snapshot", async () => {
  const env = makeEnv();
  env.DB.profileData = JSON.stringify({ nickname: "数据库昵称", location: "", custom_field: "保留字段" });
  const response = await worker.fetch(new Request("https://portal.example/profile/get"), env);
  assert.equal(response.status, 200);
  const profile = await response.json();
  assert.equal(profile.nickname, "数据库昵称");
  assert.equal(profile.location, "静态位置");
  assert.equal(profile.cn_name, "静态姓名");
  assert.equal(profile.custom_field, "保留字段");
});

test("profile updates require an admin session and persist sanitized values", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://portal.example/profile/update", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Admin-Token": "test-admin-session" },
    body: JSON.stringify({ nickname: "新昵称", motto: "新签名", bad$key: "discard", age: 16 })
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  const stored = JSON.parse(env.DB.profileData);
  assert.equal(stored.nickname, "新昵称");
  assert.equal(stored.motto, "新签名");
  assert.equal(stored.age, "16");
  assert.equal(Object.hasOwn(stored, "bad$key"), false);
});

test("forum reads preserve historical snapshots alongside persisted posts", async () => {
  const env = makeEnv();
  env.DB.posts.push({ content: "数据库帖子", time: "今天" });
  const response = await worker.fetch(new Request("https://portal.example/forum/get"), env);
  assert.equal(response.status, 200);
  const posts = await response.json();
  assert.equal(posts.length, 2);
  assert.equal(posts[0].content, "数据库帖子");
  assert.equal(posts[1].content, "历史帖子");
});

test("forum reads do not duplicate legacy posts already migrated into D1", async () => {
  const env = makeEnv();
  env.DB.posts.push({ content: "历史帖子", time: "历史时间" });
  const response = await worker.fetch(new Request("https://portal.example/forum/get"), env);
  assert.equal(response.status, 200);
  const posts = await response.json();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].content, "历史帖子");
});

test("forum merge preserves repeated snapshot entries without duplicating their D1 copies", async () => {
  const env = makeEnv();
  env.DB.posts.push({ content: "重复留言", time: "刚刚" });
  env.ASSETS = {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/data/forum.json") {
        return new Response(JSON.stringify([
          { content: "重复留言", time: "刚刚" },
          { content: "重复留言", time: "刚刚" },
          { content: "尚未迁移", time: "历史时间" }
        ]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }
  };
  const response = await worker.fetch(new Request("https://portal.example/forum/get"), env);
  assert.equal(response.status, 200);
  const posts = await response.json();
  assert.equal(posts.length, 3);
  assert.equal(posts.filter(post => post.content === "重复留言").length, 2);
  assert.equal(posts.filter(post => post.content === "尚未迁移").length, 1);
});

test("forum submissions persist without administrator authentication", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://portal.example/forum/post", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.41" },
    body: JSON.stringify({ content: "一条新帖子" })
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  assert.equal(env.DB.posts[0].content, "一条新帖子");
});

test("music and statistics reconcile D1 records with missing static community rows without duplicates", async () => {
  const env = makeEnv();
  env.DB.music.push({
    name: "数据库曲目",
    file: "community/shared.mp3",
    category: "社区",
    mime: "audio/mpeg"
  });
  env.ASSETS = {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const data = path === "/data/music.json"
        ? [{ name: "静态曲目", file: "static/track.mp3", category: "静态" }]
        : path === "/data/community-music.json"
          ? [
              { name: "数据库旧快照", file: "community/shared.mp3", category: "社区" },
              { name: "D1写入失败后的曲目", file: "community/orphan.mp3", category: "社区" }
            ]
          : path === "/data/forum.json" ? [] : {};
      return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
  };

  const listResponse = await worker.fetch(new Request("https://portal.example/music/list"), env);
  assert.equal(listResponse.status, 200);
  const tracks = await listResponse.json();
  assert.deepEqual(tracks.map(track => track.name), [
    "数据库曲目",
    "D1写入失败后的曲目",
    "静态曲目"
  ]);

  const statsResponse = await worker.fetch(new Request("https://portal.example/stats/get"), env);
  assert.equal(statsResponse.status, 200);
  const stats = await statsResponse.json();
  assert.equal(stats.songs, tracks.length);
});

test("community upload retries adopt an existing GitHub file after the first D1 write fails", async t => {
  t.mock.method(console, "error", () => {});
  const env = makeEnv();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  let failFirstInsert = true;
  env.DB.prepare = sql => {
    if (sql.startsWith("INSERT INTO community_music")) {
      return {
        args: [],
        bind(...args) { this.args = args; return this; },
        async run() {
          if (failFirstInsert) {
            failFirstInsert = false;
            throw new Error("simulated D1 write failure");
          }
          return originalPrepare(sql).bind(...this.args).run();
        }
      };
    }
    return originalPrepare(sql);
  };

  let putCalls = 0;
  const githubCalls = [];
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    githubCalls.push({ method, url: String(input) });
    if (method === "PUT") {
      putCalls++;
      return new Response(JSON.stringify({ content: { path: "public/music/community/hash.mp3" } }), {
        status: putCalls === 1 ? 201 : 422,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ size: 3 }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  });

  const makeUpload = () => new Request("https://portal.example/music/upload?name=retry.mp3&category=社区", {
    method: "POST",
    headers: { "content-type": "audio/mpeg", "CF-Connecting-IP": "192.0.2.80" },
    body: new Uint8Array([1, 2, 3])
  });
  const first = await worker.fetch(makeUpload(), { ...env, GITHUB_TOKEN: "test-token" });
  assert.equal(first.status, 503);
  assert.equal(env.DB.music.length, 0);

  const retry = await worker.fetch(makeUpload(), { ...env, GITHUB_TOKEN: "test-token" });
  assert.equal(retry.status, 201);
  const result = await retry.json();
  assert.match(result.file, /^community\/[a-f0-9]{64}\.mp3$/);
  assert.equal(env.DB.music.length, 1);
  assert.equal(putCalls, 2);
  assert.deepEqual(githubCalls.map(call => call.method), ["PUT", "PUT", "GET"]);
  assert.equal(githubCalls[0].url, githubCalls[1].url);
});

test("music list preserves static community uploads if the D1 query fails", async t => {
  t.mock.method(console, "warn", () => {});
  const env = makeEnv();
  env.DB.prepare = () => ({
    async all() { throw new Error("private D1 music diagnostic"); }
  });
  const response = await worker.fetch(new Request("https://portal.example/music/list"), env);
  assert.equal(response.status, 200);
  const tracks = await response.json();
  assert.deepEqual(tracks.map(track => track.name), ["社区曲目", "静态曲目"]);
});

test("music list combines community uploads and the static catalog", async () => {
  const env = makeEnv();
  env.DB.music.push({ name: "社区曲目", file: "community/one.mp3", category: "社区", mime: "audio/mpeg" });
  const response = await worker.fetch(new Request("https://portal.example/music/list"), env);
  assert.equal(response.status, 200);
  const tracks = await response.json();
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].name, "社区曲目");
  assert.equal(tracks[1].name, "静态曲目");
});

test("statistics count database posts and preserve static catalog counts", async () => {
  const env = makeEnv();
  env.DB.posts.push({ content: "第一条", time: "今天" }, { content: "第二条", time: "今天" });
  env.DB.music.push({ name: "社区曲目", file: "community/one.mp3", category: "社区", mime: "audio/mpeg" });
  const response = await worker.fetch(new Request("https://portal.example/stats/get"), env);
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.posts, 3);
  assert.equal(stats.songs, 2);
});

test("statistics count the forum snapshot only once after its rows are migrated into D1", async () => {
  const env = makeEnv();
  env.DB.posts.push(
    { content: "历史帖子", time: "历史时间" },
    { content: "新帖子", time: "今天" }
  );
  const response = await worker.fetch(new Request("https://portal.example/stats/get"), env);
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.posts, 2);
  assert.equal(stats.database_available, true);
});

test("uploaded avatar bytes persist in D1 and are served by the avatar endpoint", async () => {
  const env = makeEnv();
  const uploaded = await worker.fetch(new Request("https://portal.example/upload_avatar", {
    method: "POST",
    headers: { "X-Admin-Token": "test-admin-session" },
    body: "data:image/png;base64,AQID"
  }), env);
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).status, "ok");

  const served = await worker.fetch(new Request("https://portal.example/avatar"), env);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await served.arrayBuffer())], [1, 2, 3]);
});

test("statistics retain static counts when D1 is temporarily unavailable", async t => {
  t.mock.method(console, "warn", () => {});
  const env = makeEnv();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.includes("FROM forum_posts ORDER BY")) {
      return { async all() { throw new Error("private D1 diagnostic"); } };
    }
    return originalPrepare(sql);
  };
  const response = await worker.fetch(new Request("https://portal.example/stats/get"), env);
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.posts, 1);
  assert.equal(stats.songs, 2);
  assert.equal(stats.database_available, false);
});

test("profile persistence failures return a safe service error, not an internal database message", async t => {
  t.mock.method(console, "error", () => {});
  const env = makeEnv();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.startsWith("INSERT INTO profile")) {
      return {
        bind() { return this; },
        async run() { throw new Error("private D1 write diagnostic"); }
      };
    }
    return originalPrepare(sql);
  };
  const response = await worker.fetch(new Request("https://portal.example/profile/update", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Admin-Token": "test-admin-session" },
    body: JSON.stringify({ nickname: "新昵称" })
  }), env);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "资料保存失败，请稍后重试。");
  assert.equal(JSON.stringify(body).includes("private D1 write diagnostic"), false);
});

test("forum persistence failures are reported as temporary service errors", async t => {
  t.mock.method(console, "error", () => {});
  const env = makeEnv();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.startsWith("INSERT INTO forum_posts")) {
      return {
        bind() { return this; },
        async run() { throw new Error("private forum storage diagnostic"); }
      };
    }
    return originalPrepare(sql);
  };
  const response = await worker.fetch(new Request("https://portal.example/forum/post", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.52" },
    body: JSON.stringify({ content: "测试帖子" })
  }), env);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "论坛暂时无法发布，请稍后重试。");
  assert.equal(JSON.stringify(body).includes("private forum storage diagnostic"), false);
});

test("avatar upload returns a safe error when D1 storage is unavailable", async t => {
  t.mock.method(console, "error", () => {});
  const env = makeEnv();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.startsWith("INSERT INTO site_assets")) {
      return {
        bind() { return this; },
        async run() { throw new Error("private avatar storage diagnostic"); }
      };
    }
    return originalPrepare(sql);
  };
  const response = await worker.fetch(new Request("https://portal.example/upload_avatar", {
    method: "POST",
    headers: { "X-Admin-Token": "test-admin-session" },
    body: "data:image/png;base64,AQID"
  }), env);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "头像保存失败，请稍后重试。");
  assert.equal(JSON.stringify(body).includes("private avatar storage diagnostic"), false);
});
