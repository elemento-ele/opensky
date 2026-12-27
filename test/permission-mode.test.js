const test = require("node:test");
const assert = require("node:assert/strict");
const { modeName, asksPermission } = require("../app/permission-mode");
const { cost, needsHand } = require("../app/controls/cost");
const { Guard, verifyClick } = require("../app/controls/guard");

const click = { action: "click", x: 500, y: 500 };

test("reviewMode values name Ask, Auto and Turbo", () => {
  assert.equal(modeName("all"), "ask");
  assert.equal(modeName("matters"), "auto");
  assert.equal(modeName("never"), "turbo");
  assert.equal(modeName("ask"), "ask");
  assert.equal(modeName("auto"), "auto");
  assert.equal(modeName("turbo"), "turbo");
  // Unknown asks, as before.
  assert.equal(modeName("bogus"), "ask");
  assert.equal(modeName(undefined), "ask");
});

test("the kind matrix for Ask, Auto and Turbo", () => {
  // kind, Ask, Auto, Turbo
  for (const [kind, ask, auto, turbo] of [
    [null, true, false, false],
    ["unknown", true, false, false],
    ["pay", true, true, true],
    ["delete", true, true, true],
    ["send", true, true, false],
    ["move", true, true, false],
    ["agree", true, true, true],
    ["record", true, true, false],
    ["run", true, true, true],
    ["password", true, true, true],
  ]) {
    assert.equal(asksPermission("all", { step: click, kind }), ask, kind);
    assert.equal(asksPermission("matters", { step: click, kind }), auto, kind);
    assert.equal(asksPermission("never", { step: click, kind }), turbo, kind);
  }
});

test("Auto and Turbo let normal steps go without asking", () => {
  for (const step of [
    { action: "click", x: 5, y: 5 },
    { action: "type", text: "hello" },
    { action: "scroll", dy: 3 },
    { action: "open", text: "Notes" },
    { action: "press", text: "tab" },
  ])
    for (const mode of ["matters", "never"])
      assert.equal(
        asksPermission(mode, { step, kind: null }),
        false,
        mode + " " + step.action,
      );
  // An unnamed click is "unknown", not risky. This is the Auto fix.
  assert.equal(
    asksPermission("matters", { step: click, kind: "unknown" }),
    false,
  );
  // Recording still asks in Auto, not in Turbo.
  const record = { action: "record", seconds: 5 };
  assert.equal(asksPermission("matters", { step: record }), true);
  assert.equal(asksPermission("never", { step: record }), false);
});

test("a numbered selection follows the same rules", () => {
  const numbered = { number: 2, name: "Search" };
  assert.equal(
    asksPermission("all", {
      step: click,
      item: numbered,
      kind: null,
      numbered: true,
    }),
    true,
  );
  assert.equal(
    asksPermission("matters", {
      step: click,
      item: numbered,
      kind: null,
      numbered: true,
    }),
    false,
  );
  assert.equal(
    asksPermission("matters", {
      step: click,
      item: numbered,
      kind: "send",
      numbered: true,
    }),
    true,
  );
  assert.equal(
    asksPermission("never", {
      step: click,
      item: numbered,
      kind: "send",
      numbered: true,
    }),
    false,
  );
  assert.equal(
    asksPermission("never", {
      step: click,
      item: numbered,
      kind: "delete",
      numbered: true,
    }),
    true,
  );
});

test("credentials are a hard stop in every mode", () => {
  for (const name of ["Password", "Passcode", "OTP", "Verification code"])
    for (const mode of ["all", "matters", "never"])
      assert.equal(
        asksPermission(mode, { step: click, item: { name }, kind: null }),
        true,
        mode + " " + name,
      );
  assert.equal(
    asksPermission("never", {
      step: { ...click, text: "Password" },
      kind: "unknown",
    }),
    true,
  );
  // Typed text is never read as a credential label.
  assert.equal(
    asksPermission("never", {
      step: { action: "type", text: "password" },
      kind: null,
    }),
    false,
  );
  // "Footpath" holds no OTP.
  assert.equal(
    asksPermission("never", {
      step: click,
      item: { name: "Footpath" },
      kind: null,
    }),
    false,
  );
});

test("cost names a credential password, and it needs a hand", () => {
  const item = (name) => ({ name, role: "button" });
  assert.equal(
    cost({ ...click, effect: "none" }, { item: item("Password") }),
    "password",
  );
  assert.equal(cost(click, { item: item("Verification code") }), "password");
  // Above send, below delete. Both readings stop in Turbo either way.
  assert.equal(cost(click, { item: item("Send password") }), "password");
  assert.equal(cost(click, { item: item("Delete password") }), "delete");
  assert.equal(
    cost({ action: "type", text: "x" }, { item: item("Password") }),
    "password",
  );
  // A list entry named for a password is content, not a credential box.
  assert.equal(
    cost(
      { ...click, effect: "none" },
      { item: { name: "Password.txt", role: "listitem" } },
    ),
    null,
  );
  assert(needsHand(click, "password"));
  assert(needsHand({ action: "type", text: "x" }, "password"));
});

test("Guard.asks uses the permission mode", () => {
  const guardFor = (mode) =>
    new Guard({ access: { close() {} }, reviewMode: () => mode });
  assert.equal(guardFor("all").asks(click, null, "unknown"), true);
  assert.equal(guardFor("matters").asks(click, null, "unknown"), false);
  assert.equal(guardFor("matters").asks(click, null, "send"), true);
  assert.equal(guardFor("never").asks(click, null, "send"), false);
  assert.equal(guardFor("never").asks(click, null, "agree"), true);
  assert.equal(
    guardFor("matters").asks(click, { number: 1, name: "Search" }, null),
    false,
  );
});

const box = (name, left, top) => ({
  name,
  role: "button",
  left,
  top,
  w: 100,
  h: 40,
  x: left + 50,
  y: top + 20,
  target: { window: "w", control: { id: name } },
});
const search = box("Search", 0, 0);
const send = box("Send", 200, 0);

test("verifyClick accepts a click already on its label", () => {
  const step = { action: "click", x: 250, y: 20, text: "Send" };
  const result = verifyClick(step, [search, send]);
  assert.equal(result.ok, true);
  assert.equal(result.step, step);
  assert.equal(result.corrected, undefined);
  // Case and spacing do not matter, and "Send button" means Send.
  assert.equal(
    verifyClick({ ...step, text: "  send   button " }, [search, send]).ok,
    true,
  );
});

test("verifyClick corrects a click to the one matching control", () => {
  const step = { action: "click", x: 50, y: 20, text: "Send" };
  const result = verifyClick(step, [search, send]);
  assert.equal(result.ok, true);
  assert.equal(result.corrected, true);
  assert.deepEqual([result.step.x, result.step.y], [250, 20]);
  assert.equal(result.item, send);
  // The step handed in is not changed by the check itself.
  assert.deepEqual([step.x, step.y], [50, 20]);
});

test("verifyClick snaps a missing label to the control under the point", () => {
  const step = { action: "click", x: 50, y: 20, text: "Publish" };
  const snapped = verifyClick(step, [search, send]);
  assert.equal(snapped.ok, true);
  assert.equal(snapped.item, search);
  assert.equal(snapped.unverified, true);
  // Several partial matches and none under the click: no guessing.
  const saveAs = box("Save As", 0, 100);
  const saveCopy = box("Save a Copy", 200, 100);
  assert.equal(
    verifyClick({ ...step, text: "Save" }, [saveAs, saveCopy]).reason,
    "label-ambiguous",
  );
  // An exact match wins over partial ones.
  const save = box("Save", 400, 100);
  const exact = verifyClick({ ...step, text: "Save" }, [saveAs, save]);
  assert.equal(exact.ok, true);
  assert.deepEqual([exact.step.x, exact.step.y], [450, 120]);
});

test("verifyClick leaves clicks without a label-like text alone", () => {
  for (const [step, items] of [
    [{ action: "click", x: 50, y: 20 }, [search]],
    [{ action: "click", x: 50, y: 20, text: "Send" }, []],
    [{ action: "click", x: 50, y: 20, text: "Send" }, null],
    [{ action: "click", x: 50, y: 20, text: "x".repeat(61) }, [search]],
    [{ action: "click", x: 50, y: 20, text: "Send\nnow" }, [search]],
    [{ action: "type", text: "Send" }, [search]],
  ]) {
    const result = verifyClick(step, items);
    assert.equal(result.ok, true, JSON.stringify(step));
    assert.equal(result.unverified, true, JSON.stringify(step));
  }
});

function guardWith(items, asked) {
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    access: { close() {}, run: async () => true },
    read: async () => "frame",
    patchMatches: () => true,
    approve: async (proposal) => (asked.push(proposal), true),
    delay: async () => {},
    reviewMode: () => "matters",
    front: () => ({ id: "com.google.Chrome", name: "Google Chrome" }),
  });
  guard.observation = { frame: "frame", map: items };
  return guard;
}

test("Guard.before corrects the click, then asks about the real target", async () => {
  const asked = [];
  const guard = guardWith([search, send], asked);
  const step = { action: "click", x: 50, y: 20, text: "Send" };
  await guard.before(step, async () => {});
  assert.deepEqual([step.x, step.y], [250, 20]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].item, send);
  assert.equal(asked[0].kind, "send");
});

test("Guard.before snaps a missing-label click to the clear nearest control", async () => {
  const asked = [];
  const guard = guardWith([search], asked);
  const step = { action: "click", x: 50, y: 20, text: "Publish" };
  await guard.before(step, async () => {});
  assert.deepEqual([step.x, step.y], [search.x, search.y]);
  assert.equal(asked.length, 0);
});
