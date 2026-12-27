const test = require("node:test");
const assert = require("node:assert/strict");
const {
  panePoint,
  scrollRoutes,
  nextScrollRoute,
  parseScrollCommand,
  expandGoal,
  goalPrompt,
  isCapabilityRefusal,
  ReadCollector,
} = require("../app/autonomous");
const { local, validate } = require("../app/commands");

test("Discord panes target the right area", () => {
  assert.deepEqual(panePoint("discord", "messages"), { x: 560, y: 500 });
  assert.ok(panePoint("discord", "channels").x < 300);
  assert.ok(panePoint("discord", "members").x > 800);
  assert.ok(panePoint("discord", "servers").x < 100);
});

test("scroll routes fall back wheel -> keys -> drag -> accessibility", () => {
  const routes = scrollRoutes({ app: "discord", pane: "messages", dy: 600 });
  assert.deepEqual(
    routes.map((r) => r.route),
    [
      "wheel",
      "page-key",
      "arrow-key",
      "scrollbar-drag",
      "accessibility",
      "zoom-out",
    ],
  );
  assert.equal(routes[0].steps[0].action, "move");
  assert.equal(routes[0].steps[1].x, 560);
  assert.equal(
    nextScrollRoute({ app: "discord" }, ["wheel"]).route,
    "page-key",
  );
  assert.equal(
    nextScrollRoute(
      { app: "discord" },
      routes.map((r) => r.route),
    ),
    null,
  );
});

test("local scroll command targets Discord pane, never refuses", () => {
  const step = parseScrollCommand("scroll discord messages down");
  assert.equal(step.action, "scroll");
  assert.equal(step.x, 560);
  assert.ok(step.dy > 0);
  assert.equal(local("scroll the channel list down").x, 200);
  assert.equal(parseScrollCommand("hello"), null);
});

test("read goal expands to scroll + collect + summarise", () => {
  const goal = expandGoal("read this in discord");
  assert.equal(goal.kind, "read-all");
  assert.equal(goal.app, "discord");
  assert.match(goalPrompt("read this"), /dedupe/);
  assert.match(goalPrompt("read this"), /summarise/);
  assert.equal(expandGoal("download that file").kind, "download");
  assert.equal(expandGoal("fix this error").kind, "fix");
});

test("capability refusal is detected, ordinary limits are not", () => {
  assert.equal(isCapabilityRefusal("I am not able to scroll in Discord"), true);
  assert.equal(isCapabilityRefusal("I can't read that channel"), true);
  assert.equal(isCapabilityRefusal("The button is not visible yet"), false);
});

test("read collector dedupes overlap and detects end", () => {
  const read = new ReadCollector();
  assert.equal(read.add("a\nb\nc"), 3);
  assert.equal(read.add("b\nc\nd"), 1);
  assert.equal(read.done, false);
  read.add("c\nd");
  assert.equal(read.done, false);
  read.add("d");
  assert.equal(read.done, false); // empty screens alone are not edge proof
  read.confirmEdge("content unchanged after scroll");
  assert.equal(read.done, true);
  assert.equal(read.text, "a\nb\nc\nd");
});

test("drag step validates for scrollbar route", () => {
  const [step] = validate([
    { action: "drag", x: 880, y: 350, x2: 880, y2: 650, effect: "none" },
  ]);
  assert.equal(step.action, "drag");
});

test("every Paused path recovers in Auto/Turbo, card only in Ask", () => {
  const { shouldAutoRecover, pauseCardAllowed } = require("../app/recovery");
  const paths = [
    "Paused · The target changed. Ask again.",
    "Paused. Ask to continue.",
    "Paused · This is taking a while. Check the screen, then carry on if it’s going well.",
    "Paused · Waiting for a new screen.",
    "Paused · Click the window on the shared screen, then carry on.",
    "Paused · Duplicate tool request.",
    "Display changed. Ask again.",
    "No current screen. Paused.",
  ];
  for (const message of paths) {
    assert.equal(shouldAutoRecover("matters", message, 0), true, message);
    assert.equal(shouldAutoRecover("never", message, 4), true, message);
    assert.equal(pauseCardAllowed("matters", message), false, message);
    assert.equal(pauseCardAllowed("never", message), false, message);
    assert.equal(pauseCardAllowed("all", message), true, message);
  }
  assert.equal(
    shouldAutoRecover("never", "Paused · You took control", 0),
    false,
  );
  assert.equal(pauseCardAllowed("never", "Paused · You took control"), true);
});

test("build marker label shows version and sha", () => {
  const { buildInfo } = require("../app/build-info");
  assert.match(buildInfo().label, /^build \d+\.\d+\.\d+\+/);
});
