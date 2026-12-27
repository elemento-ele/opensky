const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  shouldAutoRecover,
  pauseCardAllowed,
  isRecoverablePause,
  failureNote,
} = require("../app/recovery");
const {
  Guard,
  needsReview,
  verifyClick,
  snapClick,
} = require("../app/controls/guard");
const { cost } = require("../app/controls/cost");
const { local, validate } = require("../app/commands");
const { parseScrollCommand, expandGoal } = require("../app/autonomous");
const { linux } = require("../app/linux");
const { gnome } = require("../app/gnome");
const { EventEmitter } = require("node:events");

const item = (name, left, top, w = 100, h = 40) => ({
  name,
  role: "button",
  left,
  top,
  w,
  h,
  x: left + w / 2,
  y: top + h / 2,
  target: { window: "w", control: { id: name } },
});

// 2. Recovery must never repeat an unconfirmed action.
test("recovery never repeats unconfirmed actions, no Paused card in Auto", () => {
  for (const message of [
    "Paused · Couldn’t confirm this button. No second click was sent.",
    "Paused · Could not confirm this button.",
    "No second click was sent.",
    "Paused a repeated action. Ask to continue.",
    "Paused · That action had no visible effect.",
  ]) {
    assert.equal(isRecoverablePause(message), false, message);
    // Inspect-recovery: carry on by a different route, never repeat
    // the unconfirmed step (prompt forbids it, guard blocks it).
    assert.equal(shouldAutoRecover("matters", message, 0, 0), true, message);
    assert.equal(shouldAutoRecover("never", message, 0, 0), true, message);
    assert.equal(shouldAutoRecover("all", message, 0, 0), false, message);
    // Auto/Turbo still get no blocking Paused card: a note instead.
    assert.equal(pauseCardAllowed("matters", message), false, message);
    assert.equal(pauseCardAllowed("never", message), false, message);
    assert.equal(pauseCardAllowed("all", message), true, message);
  }
  assert.match(
    failureNote("Paused · That action had no visible effect."),
    /not repeated/,
  );
  // Ordinary target-changed still recovers.
  assert.equal(
    shouldAutoRecover(
      "matters",
      "Paused · The target changed. Ask again.",
      0,
      0,
    ),
    true,
  );
});

// 2b. lookAgain must not claim nothing was sent when the current step ran.
test("lookAgain unsent is false when the current step was sent", async () => {
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    access: { close() {}, run: async () => true },
    read: async () => "frame",
    patchMatches: () => true,
    approve: async () => true,
    delay: async () => {},
    reviewMode: () => "matters",
  });
  guard.capture = { unsent: true };
  const current = { action: "click", x: 500, y: 500, effect: "none" };
  const said = await guard.lookAgain(
    Error("Display changed. Ask again."),
    [],
    current,
    true,
  );
  assert.equal(guard.capture.unsent, false);
  assert.doesNotMatch(said, /nothing more was sent|was not sent/);
  assert.match(said, /do not repeat/i);
});

// 3. Drag review / permission.
test("drag needs review; Ask asks, Auto/Turbo only when risky", async () => {
  assert.equal(needsReview({ action: "drag", effect: "delete" }), true);
  assert.equal(needsReview({ action: "drag", effect: "none" }), true);
  const drag = {
    action: "drag",
    x: 100,
    y: 100,
    x2: 300,
    y2: 100,
    effect: "none",
  };
  for (const [mode, effect, asked] of [
    ["all", "none", true],
    ["matters", "none", false],
    ["never", "none", false],
    ["matters", "move", true],
    ["never", "move", false],
    ["never", "delete", true],
  ]) {
    const proposals = [];
    const guard = new Guard({
      bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
      access: { close() {}, run: async () => true },
      read: async () => "frame",
      patchMatches: () => true,
      approve: async (p) => (proposals.push(p), true),
      delay: async () => {},
      reviewMode: () => mode,
      front: () => ({ id: "app", name: "App" }),
    });
    guard.observation = { frame: "frame", map: [] };
    await guard.before({ ...drag, effect }, async () => {});
    assert.equal(proposals.length > 0, asked, `${mode}/${effect}`);
  }
});

test("guard.before patch-checks a drag start and destination", async () => {
  const checked = [];
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    access: { close() {}, run: async () => true },
    read: async () => "now",
    patchMatches: (old, now, step) => {
      checked.push([step.action, step.x, step.y]);
      return old === "frame" && now === "now" ? step.x !== 300 : true;
    },
    approve: async () => true,
    delay: async () => {},
    reviewMode: () => "never",
    front: () => ({ id: "app", name: "App" }),
  });
  guard.observation = { frame: "frame", map: [] };
  await assert.rejects(
    guard.before(
      { action: "drag", x: 100, y: 100, x2: 300, y2: 100, effect: "none" },
      async () => {},
    ),
    /target changed/,
  );
  assert.ok(
    checked.some(([, x]) => x === 300),
    JSON.stringify(checked),
  );
});

test("linux drag releases the button when a move fails", async () => {
  const calls = [];
  const exec = async (file, args) => {
    calls.push(args.join(" "));
    if (args.includes("mousemove") && calls.length > 1)
      throw Error("move failed");
    return Buffer.from("");
  };
  const driver = linux({}, exec, async () => {});
  await assert.rejects(
    driver.drag({ x: 1, y: 2 }, { x: 50, y: 60 }),
    /move failed/,
  );
  assert.equal(calls.at(-1), "mouseup 1");
});

test("GNOME drag holds, moves and releases; releases on failure", async () => {
  const make = (failMove) => {
    const sent = [];
    const spawn = () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), {
        write(line) {
          const message = JSON.parse(line);
          sent.push(message);
          queueMicrotask(() => {
            if (message.op === "start")
              child.say({
                id: message.id,
                monitor: { x: 0, y: 0, width: 800, height: 600 },
              });
            else if (failMove && message.op === "move" && message.x > 100)
              child.say({ id: message.id, error: "move failed" });
            else child.say({ id: message.id });
          });
        },
        end() {
          setImmediate(() => child.emit("close"));
        },
      });
      child.kill = () => setImmediate(() => child.emit("close"));
      child.say = (message) =>
        child.stdout.emit("data", Buffer.from(JSON.stringify(message) + "\n"));
      queueMicrotask(() => child.say({ event: "ready" }));
      return child;
    };
    return { driver: gnome({ spawn }), sent };
  };
  const ok = make(false);
  await ok.driver.open();
  await ok.driver.drag({ x: 10, y: 10 }, { x: 200, y: 10 });
  const ops = ok.sent.map((m) => m.op + (m.state != null ? ":" + m.state : ""));
  assert.ok(ops.indexOf("button:1") < ops.indexOf("button:0"), ops.join(","));
  assert.ok(ops.filter((o) => o === "move").length >= 2);
  const bad = make(true);
  await bad.driver.open();
  await assert.rejects(
    bad.driver.drag({ x: 10, y: 10 }, { x: 200, y: 10 }),
    /move failed/,
  );
  assert.equal(bad.sent.at(-1).op, "button");
  assert.equal(bad.sent.at(-1).state, 0);
});

// 5. Local volume/media shortcuts validate; local ranges clamp.
test("volume/media local steps validate and need no review", () => {
  for (const phrase of [
    "volume up",
    "volume down",
    "mute",
    "next song",
    "play",
  ]) {
    const step = local(phrase, "en", "linux");
    assert.equal(validate([{ ...step }])[0].text, step.text, phrase);
    assert.equal(needsReview(step), false, phrase);
    assert.equal(cost({ ...step, effect: "none" }, {}), null, phrase);
  }
  assert.equal(local("scroll down 99999", "en", "linux").dy, 3000);
  assert.equal(local("scroll up 99999", "en", "linux").dy, -3000);
  assert.equal(validate([local("scroll down 99999", "en", "linux")]).length, 1);
  assert.equal(local("record 999 seconds", "en", "linux").seconds, 15);
  assert.equal(local("record 0 seconds", "en", "linux").seconds, 1);
  assert.equal(validate([local("record 999", "en", "linux")]).length, 1);
});

// 6. verifyClick word boundaries; snapClick ambiguous overlap.
test("verifyClick does not substring-correct generic or partial labels", () => {
  const other = item("Other", 0, 0);
  const payment = item("Payment", 200, 0);
  const pay = item("Pay", 400, 0);
  // "the" is inside "Other" but is not that control.
  const the = verifyClick({ action: "click", x: 600, y: 20, text: "the" }, [
    other,
  ]);
  assert.notEqual(the.corrected, true);
  assert.deepEqual([the.step.x, the.step.y], [600, 20]);
  // "Pay" must not correct onto "Payment"; the exact Pay control wins.
  const exact = verifyClick({ action: "click", x: 0, y: 200, text: "Pay" }, [
    payment,
    pay,
  ]);
  assert.deepEqual([exact.step.x, exact.step.y], [450, 20]);
  const onlyPayment = verifyClick(
    { action: "click", x: 0, y: 200, text: "Pay" },
    [payment],
  );
  assert.notEqual(onlyPayment.corrected, true);
  // Whole-word partial still works: "Save" -> "Save As" alone.
  const saveAs = item("Save As", 0, 100);
  assert.equal(
    verifyClick({ action: "click", x: 600, y: 300, text: "Save" }, [saveAs])
      .corrected,
    true,
  );
});

test("snapClick does not snap under overlapping controls", () => {
  const a = item("A", 100, 100, 100, 40);
  const b = item("B", 120, 100, 100, 40);
  const snapped = snapClick({ action: "click", x: 150, y: 120 }, [a, b]);
  assert.equal(snapped.snapped, false);
  assert.equal(snapped.item, null);
  assert.deepEqual([snapped.step.x, snapped.step.y], [150, 120]);
});

// 7. Documented scroll forms and negation guard.
test("parseScrollCommand documented forms", () => {
  assert.equal(parseScrollCommand("scroll discord messages down").x, 560);
  assert.equal(parseScrollCommand("scroll the channel list").x, 200);
  assert.ok(parseScrollCommand("scroll the channel list").dy > 0);
  const inDiscord = parseScrollCommand("scroll down in discord");
  assert.equal(inDiscord.x, 560);
  assert.ok(inDiscord.dy > 0);
  assert.ok(parseScrollCommand("scroll to bottom").dy > 0);
  assert.ok(parseScrollCommand("scroll to top").dy < 0);
  assert.equal(parseScrollCommand("scroll discord messages").x, 560);
  assert.equal(parseScrollCommand("scroll messages in discord down").x, 560);
  assert.equal(parseScrollCommand("scroll down the channel list").x, 200);
  assert.equal(parseScrollCommand("scroll down"), null);
  assert.equal(parseScrollCommand("don't scroll discord messages down"), null);
});

test("expandGoal negation guard", () => {
  assert.equal(expandGoal("don't read this").kind, "task");
  assert.equal(expandGoal("do not download that file").kind, "task");
  assert.equal(expandGoal("don't fix this error").kind, "task");
  assert.equal(expandGoal("open discord but do not download").kind, "open");
  assert.equal(expandGoal("read this but don't download").kind, "read-all");
  assert.equal(expandGoal("download that file").kind, "download");
  assert.equal(expandGoal("this is not working").kind, "fix");
});

// 8. Cost classification.
test("cost: right_click named Delete/Pay and quit/close keys are hard", () => {
  assert.equal(
    cost(
      { action: "right_click", x: 1, y: 1, effect: "none" },
      { item: item("Delete", 0, 0) },
    ),
    "delete",
  );
  assert.equal(
    cost(
      { action: "right_click", x: 1, y: 1, effect: "none" },
      { item: item("Pay", 0, 0) },
    ),
    "pay",
  );
  for (const text of ["primary+q", "ctrl+q", "primary+w", "ctrl+w"])
    assert.equal(
      cost({ action: "press", text, effect: "none" }, {}),
      "delete",
      text,
    );
});

// 1 + 4. Main-process wiring that cannot be imported (Electron): the
// executor recomputes the point after guard.before, recovery timers are
// epoch-bound and cleared, and a manual re-ask resets the budget.
test("main wiring: recompute after guard, recovery epoch/handle, manual reset", () => {
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  const before = main.indexOf("await guard.before(s, check");
  const recompute = main.indexOf("p = recomputePoint()", before);
  assert.ok(
    before > 0 && recompute > before,
    "point recomputed after guard.before",
  );
  assert.match(main, /function scheduleRecovery\(/);
  assert.match(main, /clearTimeout\(recoveryTimer\)/);
  assert.match(main, /token === epoch && lastGoal === text/);
  assert.match(main, /rememberRequest\(text, \{ internal = false \} = \{\}\)/);
  assert.match(
    main,
    /guard\.lookAgain\(\s*error,\s*ran,\s*steps\[progress\.index\],\s*progress\.sent,?\s*\)/,
  );
  const recovery = fs.readFileSync(
    path.join(__dirname, "../app/recovery.js"),
    "utf8",
  );
  assert.match(recovery, /shouldResetRecovery/);
  const { shouldResetRecovery } = require("../app/recovery");
  assert.equal(
    shouldResetRecovery({ clean: "x", lastGoal: "x", internal: false }),
    true,
  );
  assert.equal(
    shouldResetRecovery({ clean: "x", lastGoal: "x", internal: true }),
    false,
  );
  assert.equal(
    shouldResetRecovery({ clean: "y", lastGoal: "x", internal: true }),
    true,
  );
  assert.equal(
    shouldResetRecovery({ clean: "", lastGoal: "x", internal: false }),
    false,
  );
});
