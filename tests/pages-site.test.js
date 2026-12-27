import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => readFile(path.join(root, file), "utf8");

test("Pages entry point loads the static adapter", async () => {
  const html = await read("public/index.html");
  const adapter = await read("public/github-pages.js");
  assert.match(html, /src=["']\.\/github-pages\.js\?v=/);
  assert.match(adapter, /https:\/\/qmjy-portal\.qmjy\.workers\.dev/);
  assert.match(adapter, /window\.checkPassword/);
  assert.match(adapter, /forum\/post/);
  assert.match(adapter, /upload_avatar/);
  assert.match(adapter, /qmjy-pages-avatar/);
  assert.match(adapter, /qmjy-pages-profile/);
  assert.match(adapter, /syncLegacyAvatar/);
  assert.match(adapter, /API_TIMEOUT_MS = 12000/);
  assert.match(adapter, /API_WRITE_TIMEOUT_MS = 30000/);
  assert.match(adapter, /requestBackend/);
  assert.match(adapter, /requestBackend\(target, target, \{ cache: "no-cache" \}, "GET"\)/);
  assert.match(adapter, /window\.setInterval/);
  assert.match(adapter, /healthCheckPromise/);
  assert.match(adapter, /refreshActivePageAfterRecovery/);
  assert.match(adapter, /Promise\.allSettled\(refresh\)/);
  assert.match(adapter, /数据库连接异常/);
  assert.match(adapter, /无法连接在线后端/);
  assert.match(html, /连接 AI 后端失败/);
  assert.match(html, /pageId === 'ai'\) pingUrl = '\/ai\/start'/);
  assert.match(html, /pageId === 'ai' \? \{ method: 'POST' \} : \{\}/);
  assert.doesNotMatch(html, /网络错误或后端未启动/);
  assert.doesNotThrow(() => new vm.Script(adapter), "Pages adapter must be valid JavaScript");
});

test("static profile and forum snapshots are valid JSON", async () => {
  const profile = JSON.parse(await read("public/data/profile.json"));
  const forum = JSON.parse(await read("public/data/forum.json"));
  assert.equal(typeof profile, "object");
  assert.ok(!Array.isArray(profile));
  assert.ok(Array.isArray(forum));
});

test("Worker excludes the single oversized audio asset without deleting the Pages copy", async () => {
  const ignore = await read("public/.assetsignore");
  const htmlAudio = "music/二次元/反乌托邦听完本期全版本你一定会发出天才的感叹-哔哩哔哩.m4a";
  assert.ok(ignore.split(/\r?\n/).includes(htmlAudio));
  await read("public/" + htmlAudio);
});

test("music manifests separate static and community tracks while keeping every audio file on Pages", async () => {
  const tracks = JSON.parse(await read("public/data/music.json"));
  const community = JSON.parse(await read("public/data/community-music.json"));
  const builder = await read("tools/build-music-manifest.mjs");
  assert.ok(Array.isArray(tracks));
  assert.ok(tracks.length > 0);
  assert.ok(Array.isArray(community));
  assert.ok(!tracks.some(track => String(track.file || "").startsWith("community/")));
  assert.ok(community.every(track => String(track.file || "").startsWith("community/")));
  assert.match(builder, /community-music\.json/);
  for (const track of [...tracks, ...community]) {
    assert.ok(typeof track.name === "string" && track.name.length > 0);
    assert.ok(typeof track.file === "string" && !track.file.startsWith("/") && !track.file.includes(".."));
    await read("public/music/" + track.file);
  }
});


test("Worker merges migrated forum rows with the static snapshot without duplicating them", async () => {
  const worker = await read("worker/index.js");
  assert.match(worker, /function mergeForumPosts\(databasePosts, snapshotPosts\)/);
  assert.match(worker, /return json\(mergeForumPosts\(results, snapshot\)\)/);
  assert.match(worker, /available\.set\(key, remaining - 1\)/);
});

test("Worker statistics use the same deduplicated forum count as the forum API", async () => {
  const worker = await read("worker/index.js");
  assert.match(worker, /const tracks = await readStaticJson\(env, "\/data\/music\.json", \[\]\);/);
  assert.match(worker, /posts = mergeForumPosts\(forumRows\.results, snapshot\)\.length/);
  assert.match(worker, /function mergeMusicTracks\(databaseTracks, communitySnapshot, staticTracks\)/);
  assert.match(worker, /songs = mergeMusicTracks\(musicRows\.results, communitySnapshot, tracks\)\.length/);
  assert.match(worker, /SELECT file FROM community_music/);
  assert.match(worker, /community-music\.json/);
  assert.match(worker, /database_available: databaseAvailable/);
  assert.doesNotMatch(worker, /databasePosts \+ snapshotPosts/);
});


test("legacy profile, music, and forum fallback renderers never inject stored content as HTML", async () => {
  const html = await read("public/index.html");
  const section = (startToken, endToken) => {
    const start = html.indexOf(startToken);
    const end = html.indexOf(endToken, start);
    assert.ok(start >= 0 && end > start, "renderer boundaries must exist: " + startToken);
    return html.slice(start, end);
  };
  const profile = section("async function loadProfile()", "async function saveProfile()");
  const music = section("async function loadMusicList()", "async function requestMusicUpload()");
  const forum = section("async function loadPosts()", "async function sendChat()");
  for (const [name, renderer] of [["profile", profile], ["music", music], ["forum", forum]]) {
    assert.doesNotMatch(renderer, /innerHTML/, name + " renderer must not use innerHTML");
    assert.match(renderer, /textContent/, name + " renderer must use textContent");
  }
  assert.ok(profile.includes("https?:"), "profile links must restrict URLs to HTTP(S)");
  assert.doesNotMatch(profile, /javascript:/i);
});

test("legacy upload and forum handlers use the public API contract and report failures", async () => {
  const html = await read("public/index.html");
  const start = html.indexOf("function requestMusicUpload()");
  const end = html.indexOf("async function sendChat()", start);
  assert.ok(start >= 0 && end > start, "legacy upload and forum handlers must exist");
  const handlers = html.slice(start, end);
  assert.match(handlers, /body: file/);
  assert.match(handlers, /URLSearchParams/);
  assert.doesNotMatch(handlers, /checkPassword/);
  assert.match(handlers, /if \(!response\.ok\)/);
  assert.match(handlers, /帖子已发布到论坛/);
});

test("playlist renders user-uploaded track names as text, not HTML", async () => {
  const html = await read("public/index.html");
  const start = html.indexOf("function renderPlaylist()");
  const end = html.indexOf("function playMusicByIndex", start);
  assert.ok(start >= 0 && end > start, "playlist renderer must exist");
  const renderer = html.slice(start, end);
  assert.match(renderer, /title\.textContent/);
  assert.doesNotMatch(renderer, /innerHTML/);
});

test("music catalog builder includes common Android and Apple browser audio containers", async () => {
  const builder = await read("tools/build-music-manifest.mjs");
  for (const ext of [".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".aiff", ".caf", ".3gp", ".amr", ".weba"]) {
    assert.ok(builder.includes(JSON.stringify(ext)), "missing music extension " + ext);
  }
  const adapter = await read("public/github-pages.js");
  assert.match(adapter, /canPlayType\(mime\)/);
  assert.match(adapter, /下载原文件/);
});


test("music upload UI sends files to the public persistent upload API", async () => {
  const adapter = await read("public/github-pages.js");
  assert.match(adapter, /window\.fetch\("\/music\/upload\?/);
  assert.match(adapter, /body: file/);
  assert.match(adapter, /musicCache = null/);
  const worker = await read("worker/index.js");
  assert.match(worker, /INSERT INTO community_music/);
  assert.doesNotMatch(worker.slice(worker.indexOf('if (method === "POST" && path === "\/music\/upload")'), worker.indexOf('if (method === "POST" && path === "\/ai\/owner-login")')), /requireAdmin/);
});
