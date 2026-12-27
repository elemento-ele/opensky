const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini } = require("../app/gemini");
const Live = require("../app/realtime");
const { resolveWindowsApp } = require("../app/windows-apps");
const tokenUsage = require("../app/token-usage");
const { drawScreen } = require("../app/screen-sample");
const { Wave } = require("../app/wave");

class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    this.sent.push(JSON.parse(json));
  }
  message(event) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }
  close() {
    this.readyState = 3;
  }
}

test("Gemini background frames pace at 1s listening, 400ms in a turn", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let frames = 0;
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: "gemini-4-live",
      preferences: "",
      frame: async () =>
        "data:image/jpeg;base64," +
        Buffer.from("f" + ++frames).toString("base64"),
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: (e) => assert.fail(e),
      act: async () => "Executed",
    },
    Socket,
  );
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  ws.message({ setupComplete: {} });
  await ready;
  const videos = () => ws.sent.filter((s) => s.realtimeInput?.video).length;
  bot.audio(Buffer.alloc(640));
  await flush();
  assert.equal(videos(), 1);
  t.mock.timers.tick(990);
  await flush();
  assert.equal(videos(), 1, "no second listening frame before about 1s");
  t.mock.timers.tick(20);
  await flush();
  assert.equal(videos(), 2);
  // A turn switches the pace without waiting out the listening interval.
  bot.begin();
  t.mock.timers.tick(390);
  await flush();
  assert.equal(videos(), 2);
  t.mock.timers.tick(20);
  await flush();
  assert.equal(videos(), 3);
  // A requested frame is immediate, not paced.
  await bot.screen.update();
  assert.equal(videos(), 4);
});

const resolverEnv = {
  APPDATA: "C:\\Users\\Test\\AppData\\Roaming",
  ProgramData: "C:\\ProgramData",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
  USERPROFILE: "C:\\Users\\Test",
  SystemRoot: "C:\\Windows",
};
const startMenu =
  "C:\\Users\\Test\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs";

function countingOpts(tree, overrides = {}) {
  const counts = { dirs: [], registry: 0, store: 0 };
  const byLower = Object.fromEntries(
    Object.entries(tree).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    counts,
    opts: {
      env: resolverEnv,
      exists: () => true,
      listDir: (dir) => {
        counts.dirs.push(dir);
        return byLower[dir.toLowerCase()] || [];
      },
      readRegistry: async () => {
        counts.registry++;
        return [];
      },
      storeApps: async () => {
        counts.store++;
        return [];
      },
      ...overrides,
    },
  };
}

test("a score of 900 or more stops the walk and later sources", async () => {
  const { counts, opts } = countingOpts({
    [startMenu]: ["Termius Pro.lnk", { name: "More", isDirectory: true }],
    [startMenu + "\\More"]: ["Other.lnk"],
  });
  const resolved = await resolveWindowsApp("termius", opts);
  assert.ok(resolved.score >= 900, String(resolved.score));
  assert.equal(resolved.source, "start-menu");
  assert.deepEqual(counts.dirs, [startMenu]);
  assert.equal(counts.registry, 0);
  assert.equal(counts.store, 0);
});

test("resolver indexes and not-found answers are cached briefly", async () => {
  const { counts, opts } = countingOpts({
    [startMenu]: ["Termius.lnk"],
  });
  // A contains match walks every source once and fills the index cache.
  assert.equal((await resolveWindowsApp("mius", opts)).label, "Termius");
  const afterFirst = {
    dirs: counts.dirs.length,
    registry: counts.registry,
    store: counts.store,
  };
  assert.ok(afterFirst.dirs > 1 && afterFirst.registry === 1);
  assert.equal((await resolveWindowsApp("miu", opts)).label, "Termius");
  assert.deepEqual(
    {
      dirs: counts.dirs.length,
      registry: counts.registry,
      store: counts.store,
    },
    afterFirst,
    "second query scores from the cached index",
  );

  let now = 100000;
  const missing = countingOpts({}, { indexTtlMs: 0, now: () => now });
  await assert.rejects(
    resolveWindowsApp("nosuchapp", missing.opts),
    /not found/,
  );
  const searched = missing.counts.dirs.length;
  assert.ok(searched > 0);
  await assert.rejects(
    resolveWindowsApp("nosuchapp", missing.opts),
    /not found/,
  );
  assert.equal(missing.counts.dirs.length, searched, "negative cache hit");
  now += 16000;
  await assert.rejects(
    resolveWindowsApp("nosuchapp", missing.opts),
    /not found/,
  );
  assert.ok(missing.counts.dirs.length > searched, "negative cache expires");
});

test("usage events prune to ten minutes, day totals stay", () => {
  let state = tokenUsage.recordUsage(
    {},
    {
      provider: "p",
      keyId: "k",
      model: "m",
      usage: { total_tokens: 10 },
      at: new Date(0),
    },
  );
  state = tokenUsage.recordUsage(state, {
    provider: "p",
    keyId: "k",
    model: "m",
    usage: { total_tokens: 5 },
    at: new Date(11 * 60e3),
  });
  assert.equal(state.usageEvents.length, 1);
  assert.equal(tokenUsage.usedFor(state, "p", "k").total, 15);
  assert.equal(
    tokenUsage.tpmFor(state, {
      provider: "p",
      keyId: "k",
      model: "m",
      at: new Date(11 * 60e3),
    }).tpm,
    5,
  );
});

test("recordUsage coalesces its write and flushes on stop and quit", () => {
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  assert.match(
    main,
    /usageSaveTimer = setTimeout\(\(\) => flushUsageSave\(\), 1500\)/,
  );
  assert.match(main, /function stop\(message = ""\) \{\n  flushUsageSave\(\);/);
  assert.match(main, /function cleanup\(\) \{\n  flushUsageSave\(false\);/);
  const record = main.slice(
    main.indexOf("function recordUsage"),
    main.indexOf("// Gemini voice:"),
  );
  assert.ok(!record.includes("write("), "no config write per usage event");
  assert.ok(
    !record.includes("refreshSettings()"),
    "no refresh per usage event",
  );
  // Known and listed Windows apps fall back to the installed-app search.
  assert.match(
    main,
    /windowsApps\.includes\(name\)\)\n    return openAny\(\);/,
  );
  assert.match(
    main,
    /catch \(error\) \{\n    if \(process\.platform !== "win32"\) throw error;\n    return openAny\(\);/,
  );
});

test("detail crops scale to a 1024 edge, full frames do not upscale", () => {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
    toDataURL: () => "x",
  };
  drawScreen(canvas, {}, { x: 0, y: 0, width: 200, height: 150 }, true);
  assert.deepEqual([canvas.width, canvas.height], [1024, 768]);
  drawScreen(canvas, {}, { x: 0, y: 0, width: 2000, height: 1000 }, true);
  assert.deepEqual([canvas.width, canvas.height], [1024, 512]);
  drawScreen(canvas, {}, { x: 0, y: 0, width: 800, height: 600 });
  assert.deepEqual([canvas.width, canvas.height], [800, 600]);
  drawScreen(canvas, {}, { x: 0, y: 0, width: 2560, height: 1600 });
  assert.deepEqual([canvas.width, canvas.height], [1280, 800]);
});

test("wave draws at most 30fps, skips hidden and reduced motion", () => {
  const saved = {
    matchMedia: globalThis.matchMedia,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    document: globalThis.document,
    devicePixelRatio: globalThis.devicePixelRatio,
    getComputedStyle: globalThis.getComputedStyle,
  };
  let reduced = false;
  let queued;
  let draws = 0;
  const context = {
    setTransform() {},
    clearRect() {
      draws++;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
  };
  const canvas = {
    clientWidth: 100,
    clientHeight: 26,
    width: 0,
    height: 0,
    hidden: false,
    getContext: () => context,
  };
  globalThis.matchMedia = () => ({ matches: reduced });
  globalThis.requestAnimationFrame = (fn) => {
    queued = fn;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    queued = null;
  };
  globalThis.document = { hidden: false };
  globalThis.devicePixelRatio = 1;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#fff" });
  try {
    const wave = new Wave(canvas);
    wave.set(0.5);
    wave.start();
    for (const time of [0, 16, 32, 48, 64, 96]) queued(time);
    assert.equal(draws, 3, "0ms, 48ms and 96ms only");
    canvas.hidden = true;
    queued(200);
    assert.equal(draws, 3, "hidden canvas is not redrawn");
    canvas.hidden = false;
    queued(300);
    assert.equal(draws, 4);
    wave.stop();

    reduced = true;
    const still = new Wave(canvas);
    still.start();
    still.start();
    assert.equal(draws, 5, "reduced motion draws one still shape");
    still.stop();
    still.start();
    assert.equal(draws, 6);
    still.stop();
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("Realtime preview prefetches every 800ms while speaking", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let frames = 0;
  const client = new Live(
    "fake",
    {
      preferences: "",
      status() {},
      done() {},
      error: (e) => assert.fail(e),
      cancel() {},
      frame: async () => "frame-" + ++frames,
      act: async () => {},
    },
    Socket,
  );
  t.after(() => client.close());
  client.ws.open();
  await client.receive({ type: "input_audio_buffer.speech_started" });
  assert.equal(frames, 1);
  t.mock.timers.tick(799);
  await flush();
  assert.equal(frames, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(frames, 2);
});
