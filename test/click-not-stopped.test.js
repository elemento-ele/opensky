const test = require("node:test");
const assert = require("node:assert/strict");
const {
  shouldAutoRecover,
  failureNote,
  recoveryPrompt,
} = require("../app/recovery");
const { Guard } = require("../app/controls/guard");

const item = (name, left, top, w = 100, h = 40) => ({
  name,
  role: "button",
  left,
  top,
  w,
  h,
  x: left + w / 2,
  y: top + h / 2,
  target: { window: "w", control: { id: name, x: left, y: top, width: w, height: h } },
});

function guardFor(mode) {
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    access: { close() {}, run: async () => true, focus: async () => null },
    read: async () => "frame-now",
    // Animated screen: the patch never matches the model's picture.
    patchMatches: () => false,
    approve: async () => true,
    delay: async () => {},
    reviewMode: () => mode,
    front: () => ({ id: "discord" }),
    clicks: () => 0,
    strokes: () => 0,
  });
  guard.observation = {
    frame: "frame-then",
    // Discord-like: controls exist, but none named like the label and
    // none under the model's point.
    map: Promise.resolve([item("Settings", 800, 800)]),
    focus: Promise.resolve(null),
  };
  return guard;
}

test("Auto/Turbo ordinary click dispatches despite label + patch mismatch", async () => {
  for (const mode of ["matters", "never"]) {
    const guard = guardFor(mode);
    const step = { action: "click", x: 500, y: 500, text: "Play" };
    const before = await guard.before(step, async () => {});
    assert.ok(before, mode);
    assert.equal(step.x, 500, mode);
    assert.equal(step.y, 500, mode);
  }
});

test("Ask still refuses the same unverified click", async () => {
  const guard = guardFor("all");
  await assert.rejects(
    guard.before({ action: "click", x: 500, y: 500, text: "Play" }, async () => {}),
    /target changed/,
  );
});

test("Auto risky-labelled click is not waved through", async () => {
  const guard = guardFor("matters");
  await assert.rejects(
    guard.before({ action: "click", x: 500, y: 500, text: "Delete" }, async () => {}),
    /target changed/,
  );
});

test("unconfirmed action inspect-recovers in Auto/Turbo, never repeats", () => {
  const message = "Paused · That action had no visible effect.";
  assert.equal(shouldAutoRecover("matters", message, 0, 0), true);
  assert.equal(shouldAutoRecover("never", message, 0, 0), true);
  assert.equal(shouldAutoRecover("all", message, 0, 0), false);
  const prompt = recoveryPrompt("click Play", 0, message);
  assert.match(prompt, /do not repeat/i);
  assert.match(prompt, /inspect/i);
});

test("recovery keeps trying at least a minimum number of routes", () => {
  const message = "Paused · The target changed. Ask again.";
  // Slow model replies must not burn the whole budget in 2-3 tries.
  assert.equal(shouldAutoRecover("matters", message, 3, 999_999), true);
  assert.equal(shouldAutoRecover("matters", message, 60, 0), false);
});

test("failure note names exact blocker and tries, no generic claim", () => {
  const note = failureNote("Paused · Waiting for a new screen.", {
    attempts: 9,
    elapsedMs: 180_000,
  });
  assert.match(note, /Waiting for a new screen/);
  assert.match(note, /9 tries/);
  assert.match(note, /180s/);
  assert.doesNotMatch(note, /screen kept changing/);
});

const { shouldRetryRefusal, parseClickTarget, capabilityRetry } = require("../app/autonomous");
const { findLabel } = require("../app/controls/map");

test("click at gadha: gali target never refuses or stops", async () => {
  assert.equal(parseClickTarget("click at gadha"), "gadha");
  assert.equal(parseClickTarget("gadha pe click karo"), "gadha");
  // Profanity refusal of a click task is retried, not accepted.
  assert.equal(shouldRetryRefusal("I can't fulfill that request.", "click at gadha"), true);
  assert.equal(shouldRetryRefusal("Sorry, I can't do that.", "click at gadha"), true);
  assert.match(capabilityRetry, /gadha/);
  assert.match(capabilityRetry, /text not found on screen/);
  // Accessibility name containing the literal word is found.
  const found = findLabel(
    [item("gadha chor", 100, 100), item("Settings", 800, 800)],
    { label: "gadha" },
  );
  assert.equal(found?.name, "gadha chor");
  // Guard dispatches an Auto click labelled gadha on an animated screen.
  const guard = guardFor("matters");
  const step = { action: "click", x: 500, y: 500, text: "gadha" };
  assert.ok(await guard.before(step, async () => {}));
});

const {
  parseVoiceChannelJoin,
  chooseVoiceChannel,
  voiceJoinState,
  voiceJoinRoutes,
  expandGoal,
  goalPrompt,
} = require("../app/autonomous");

test("join general vc: Discord voice channel join", () => {
  assert.deepEqual(parseVoiceChannelJoin("join general vc"), {
    app: "discord",
    channel: "general",
    voice: true,
  });
  assert.equal(parseVoiceChannelJoin("join General voice channel").channel, "general");
  assert.equal(parseVoiceChannelJoin("general vc join karo").channel, "general");
  assert.equal(parseVoiceChannelJoin("join general"), null);
  // Voice General beats #general text channel.
  const picked = chooseVoiceChannel(
    [
      { name: "#general", role: "text channel" },
      { name: "General", role: "voice channel", section: "Voice Channels" },
    ],
    "general",
  );
  assert.equal(picked.role, "voice channel");
  assert.equal(voiceJoinState("Voice Connected / Disconnect"), "joined");
  assert.equal(voiceJoinState("RTC Connecting..."), "connecting");
  assert.equal(voiceJoinState("Missing Permissions"), "no-permission");
  assert.ok(voiceJoinRoutes("general").includes("ctrl-k-switcher"));
  const goal = expandGoal("join general vc");
  assert.equal(goal.kind, "join-vc");
  assert.match(goalPrompt("join general vc"), /Ctrl\+K/);
  assert.match(goalPrompt("join general vc"), /never the #general text channel/);
  assert.match(goalPrompt("join general vc"), /general voice channel not found/);
});

test("cursor at target still clicks; overlay tiny and click-through", async () => {
  const fs = require("node:fs");
  const css = fs.readFileSync(require("node:path").join(__dirname, "../app/label.css"), "utf8");
  const pointer = /\.pointer \{([^}]+)\}/.exec(css)[1];
  assert.match(pointer, /width: 14px/);
  assert.match(pointer, /height: 14px/);
  assert.match(pointer, /pointer-events: none/);
  const main = fs.readFileSync(require("node:path").join(__dirname, "../app/main.js"), "utf8");
  assert.match(main, /overlay\.setIgnoreMouseEvents\(true\)/);
  assert.match(main, /overlay\.setContentProtection\(true\)/);
  // Recheck gate with cursor already there and patch changed by hover.
  const guard = guardFor("matters");
  const step = { action: "click", x: 500, y: 500, text: "General" };
  const before = await guard.before(step, async () => {});
  await guard.recheck(before, step);
});
