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
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const data = path === "/data/profile.json"
      ? { nickname: "静态恢复资料", motto: "静态签名" }
      : path === "/data/forum.json"
        ? [{ content: "历史帖子", time: "历史时间" }]
        : path === "/data/music.json"
          ? [{ name: "静态曲目", file: "track.mp3" }]
          : path === "/data/community-music.json"
            ? [{ name: "社区曲目", file: "community/upload.mp3" }]
            : {};
    return new Response(JSON.stringify(data), {
      headers: { "content-type": "application/json" }
    });
  }
};

test("profile and forum reads serve static recovery snapshots when D1 is unavailable", async () => {
  const profileResponse = await worker.fetch(new Request("https://portal.example/profile/get", {
    headers: { Origin: "https://qmjy1.github.io" }
  }), { DB: brokenDb, ASSETS: assets });
  assert.equal(profileResponse.status, 200);
  assert.equal(profileResponse.headers.get("access-control-allow-origin"), "https://qmjy1.github.io");
  const profile = await profileResponse.json();
  assert.equal(profile.nickname, "静态恢复资料");
  assert.equal(profile.motto, "静态签名");

  const forumResponse = await worker.fetch(new Request("https://portal.example/forum/get", {
    headers: { Origin: "https://qmjy1.github.io" }
  }), { DB: brokenDb, ASSETS: assets });
  assert.equal(forumResponse.status, 200);
  const forum = await forumResponse.json();
  assert.deepEqual(forum, [{ content: "历史帖子", time: "历史时间" }]);
});

test("admin session verification returns 503, not an expired-session 403, when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://portal.example/admin/check", {
    headers: { "X-Admin-Token": "existing-session-token" }
  }), { DB: brokenDb, ASSETS: assets });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "管理员会话暂时无法验证，请稍后重试。");
  assert.equal(JSON.stringify(body).includes("private database diagnostic"), false);
});

test("statistics keep their static fallback when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://portal.example/stats/get"), {
    DB: brokenDb,
    ASSETS: assets
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.database_available, false);
  assert.equal(body.posts, 1);
  assert.equal(body.songs, 2);
});

test("music list preserves community uploads from the static snapshot when D1 is unavailable", async () => {
  const response = await worker.fetch(new Request("https://portal.example/music/list"), {
    DB: brokenDb,
    ASSETS: assets
  });
  assert.equal(response.status, 200);
  const tracks = await response.json();
  assert.deepEqual(tracks.map(track => track.name), ["社区曲目", "静态曲目"]);
});

test("Worker keeps expected route-level health degradation distinct from unexpected failures", async () => {
  const response = await worker.fetch(new Request("https://portal.example/health"), {
    DB: brokenDb,
    ASSETS: assets
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "degraded");
});
