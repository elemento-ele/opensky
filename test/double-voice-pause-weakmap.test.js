const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createVoiceGuard } = require("../app/voice-guard");
const { shouldAutoRecover, pauseCardAllowed } = require("../app/recovery");
const windowsApps = require("../app/windows-apps");

test("single voice: live audio suppresses TTS echo of same reply", () => {
  const guard = createVoiceGuard();
  assert.equal(guard.liveChunk(1000).first, true);
  assert.equal(guard.liveChunk(1100).first, false);
  // TTS for the reply Live already spoke must not play.
  assert.equal(guard.ttsAllowed("Ho gaya dost", { now: 1200 }), false);
  assert.equal(guard.ttsAllowed("Ho gaya dost", { now: 20000 }), false);
});

test("single voice: same TTS reply spoken once, new reply cancels old", () => {
  const guard = createVoiceGuard();
  const first = guard.ttsAllowed("Ok dost", { now: 1000 });
  assert.ok(first);
  assert.equal(guard.ttsAllowed("Ok dost", { now: 2000 }), false);
  const second = guard.ttsAllowed("Discord khol diya", { now: 3000 });
  assert.ok(second);
  assert.notEqual(second, first);
  // Old queued TTS generation is stale after a new reply / barge-in.
  assert.equal(guard.isCurrent(first), false);
  assert.equal(guard.isCurrent(second), true);
  guard.stop();
  assert.equal(guard.isCurrent(second), false);
});

test("pause: unknown errors recover in Auto, never a blocking card", () => {
  const err = "Invalid value used as weak map key";
  assert.equal(shouldAutoRecover("auto", err, 0, 0), true);
  assert.equal(shouldAutoRecover("turbo", err, 0, 0), true);
  assert.equal(pauseCardAllowed("auto", err), false);
  assert.equal(pauseCardAllowed("turbo", "Paused · Something odd"), false);
  // Ask keeps its card; takeover still pauses.
  assert.equal(pauseCardAllowed("ask", err), true);
  assert.equal(
    shouldAutoRecover("auto", "Paused · You took control", 0, 0),
    false,
  );
});

test("weakmap: primitive owners do not crash the app cache", async () => {
  assert.doesNotThrow(() =>
    windowsApps._cacheFor(["powershell", null, 42, undefined]),
  );
  assert.doesNotThrow(() => windowsApps._cacheFor("nope"));
  // A string readRegistry (bad caller) must not throw WeakMap error.
  const resolved = await windowsApps
    .resolveWindowsApp("termius", {
      platform: "win32",
      env: {},
      readRegistry: "not-a-function",
      storeApps: "not-a-function",
      execFile: "powershell.exe",
      listDir: async () => [],
      exists: async () => false,
      indexTtlMs: 1000,
    })
    .catch((e) => e);
  assert.doesNotMatch(String(resolved?.message || resolved), /weak map/i);
});

test("main wires single-voice guard and bar switches voice path", () => {
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  const bar = fs.readFileSync(path.join(__dirname, "../app/bar.js"), "utf8");
  assert.match(main, /createVoiceGuard/);
  assert.match(main, /voice:\s*"live"/);
  assert.match(main, /voice:\s*"tts"/);
  assert.match(bar, /speechVoice/);
});
