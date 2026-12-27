const test = require("node:test");
const assert = require("node:assert/strict");
const {
  shouldAutoRecover,
  pauseCardAllowed,
  strategyFor,
  recoveryPrompt,
  failureNote,
  frameDiffRatio,
  isSettled,
  STRATEGIES,
  RECOVERY_BUDGET_MS,
} = require("../app/recovery");

const paths = [
  "Paused · The target changed. Ask again.",
  "The screen keeps changing",
  "Paused · Waiting for a new screen.",
  "No current screen. Paused.",
  "Display changed. Ask again.",
];

test("no blocking card in Auto/Turbo for screen-changing paths, Ask cards", () => {
  for (const message of paths) {
    assert.equal(pauseCardAllowed("matters", message), false, message);
    assert.equal(pauseCardAllowed("never", message), false, message);
    assert.equal(pauseCardAllowed("all", message), true, message);
    // Far past the old 5-retry cap, still recovering inside budget.
    assert.equal(shouldAutoRecover("matters", message, 20, 60_000), true);
    assert.equal(shouldAutoRecover("never", message, 59, 119_000), true);
    // Budget exhausted: stop recovering, but still no card (note only).
    assert.equal(
      shouldAutoRecover("matters", message, 20, RECOVERY_BUDGET_MS),
      false,
    );
    assert.equal(pauseCardAllowed("matters", message), false);
  }
  assert.equal(RECOVERY_BUDGET_MS >= 120_000, true);
  // Stop/takeover/hard stops unchanged.
  assert.equal(
    shouldAutoRecover("never", "Paused · You took control", 0, 0),
    false,
  );
  assert.equal(
    shouldAutoRecover("never", "Password required. Paused.", 0, 0),
    false,
  );
});

test("strategy rotation: every retry a different route", () => {
  const ids = STRATEGIES.map((_, i) => strategyFor(i).id);
  assert.deepEqual(ids, [
    "settle",
    "active-window",
    "accessibility-ocr",
    "keyboard",
    "search-scroll-zoom",
  ]);
  assert.equal(strategyFor(5).id, "settle");
  for (let i = 0; i < 5; i++) {
    const prompt = recoveryPrompt("read Discord", i);
    assert.match(prompt, new RegExp(strategyFor(i).id));
    assert.match(prompt, /read Discord/);
    assert.equal(strategyFor(i).status, "Screen moving, retrying…");
  }
  assert.match(failureNote("Paused · The target changed."), /Routes tried/);
  assert.doesNotMatch(failureNote("x"), /Need one hint|OK/);
});

test("animated screen settles; overlay excluded; real move does not", () => {
  const width = 100,
    height = 100;
  const a = new Uint8Array(width * height).fill(40);
  // Animated video corner: 8x8 block flips fully.
  const b = Uint8Array.from(a);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) b[y * width + x] = 240;
  assert.equal(isSettled(a, b, { width, height }), true);
  // Own bar overlay region changes completely: excluded from diff.
  const c = Uint8Array.from(a);
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 100; x++) c[y * width + x] = 255;
  assert.equal(isSettled(a, c, { width, height }), false);
  assert.equal(
    frameDiffRatio(a, c, {
      width,
      height,
      exclude: [{ x: 0, y: 0, w: 100, h: 20 }],
    }),
    0,
  );
  assert.equal(
    isSettled(a, c, {
      width,
      height,
      exclude: [{ x: 0, y: 0, w: 100, h: 20 }],
    }),
    true,
  );
  // Real move: half the screen changes.
  const d = Uint8Array.from(a);
  for (let i = 0; i < d.length / 2; i++) d[i] = 240;
  assert.equal(isSettled(a, d, { width, height }), false);
  // Blinking caret / clock: tiny change settles.
  const e = Uint8Array.from(a);
  e[5000] = 255;
  e[5001] = 255;
  assert.equal(isSettled(a, e, { width, height }), true);
});
