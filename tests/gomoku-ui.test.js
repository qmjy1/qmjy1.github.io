import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("all inline browser scripts parse", () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, "expected inline script blocks");
  for (const [index, match] of scripts.entries()) {
    assert.doesNotThrow(() => new Function(match[1]), `inline script ${index + 1} should parse`);
  }
});

test("Gomoku exposes online, offline two-player, and AI modes", () => {
  for (const id of ["gomoku-mode-online", "gomoku-mode-local", "gomoku-mode-ai"]) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }
  assert.match(html, /function setGomokuMode\(mode\)/);
  assert.match(html, /function localGomokuInput\(x,y\)/);
  assert.match(html, /function chooseGomokuAiMove\(board,level\)/);
});

test("Gomoku waits for an explicit mode choice and does not auto-join as a spectator", () => {
  assert.match(html, /let gomokuMode = ['"]none['"]/);
  assert.match(html, /gomoku-mode-placeholder/);
  assert.match(html, /请选择上方的五子棋模式开始游戏/);
  assert.doesNotMatch(html, /class=["']active["'] id=["']gomoku-mode-online["']/);
  assert.match(html, /if \(gomokuMode === 'online'\) \{ if \(!gomokuJoined\) joinGomoku\(\)/);
  assert.match(html, /function setGomokuMode\(mode\)/);
});

test("online Gomoku polling prevents overlapping requests and backs off during outages", () => {
  assert.match(html, /gomokuStateRequestInFlight/);
  assert.match(html, /gomokuHeartbeatInFlight/);
  assert.match(html, /Math\.min\(30000, 1000 \* Math\.pow\(2/);
  assert.match(html, /window\.addEventListener\('online'/);
});

test("online Gomoku reports backend interruptions and automatically keeps polling", () => {
  assert.match(html, /在线对弈服务连接中断，正在自动重试/);
  assert.match(html, /if \(!response\.ok \|\| !Array\.isArray\(state\.board\)\)/);
  assert.match(html, /fetch\('\/api\/state'\)/);
});

test("AI difficulty selector contains four levels", () => {
  for (const value of ["1", "2", "3", "4"]) {
    assert.match(html, new RegExp(`<option value=["']${value}["']`));
  }
});

test("admin session is preserved when the backend is temporarily unreachable", () => {
  assert.match(html, /现有登录会话已保留/);
  assert.match(html, /if \(check\.status !== 403\)/);
});

test("site settings expose desktop layout, appearance, persistence, and reset controls", () => {
  for (const id of ["settings-drawer", "setting-resolution", "setting-scale", "setting-glass-opacity", "setting-reduced-motion", "theme-toggle-btn"]) {
    assert.ok(html.includes(`id="${id}"`), `expected settings control ${id}`);
  }
  for (const fn of ["loadSettings", "applySettings", "resetSettings", "toggleDarkMode"]) {
    assert.match(html, new RegExp(`function ${fn}\\(`));
  }
  assert.match(html, /SITE_GLASS_SETTINGS_REFRESH_20261220/);
  assert.match(html, /qmjy-site-settings/);
  assert.match(html, /不会修改电脑显示器的系统分辨率/);
});
