const test = require("node:test");
const assert = require("node:assert/strict");
const { stepDelayMs, openDelayMs } = require("../app/continuous");
const { asksPermission } = require("../app/permission-mode");

test("safe steps in Auto/Turbo have no artificial delay between them", async () => {
  const steps = [
    { action: "click", x: 100, y: 100, effect: "none" },
    { action: "type", text: "hello", effect: "none" },
    { action: "scroll", dy: 300, effect: "none" },
    { action: "press", text: "tab", effect: "none" },
  ];
  for (const mode of ["matters", "never"]) {
    const started = performance.now();
    const ran = [];
    for (const step of steps) {
      assert.equal(
        asksPermission(mode, { step, item: null, kind: "unknown" }),
        false,
        mode + " must not pause for " + step.action,
      );
      const wait = stepDelayMs(mode);
      if (wait) await new Promise((r) => setTimeout(r, wait));
      ran.push(step.action);
    }
    assert.deepEqual(ran, ["click", "type", "scroll", "press"]);
    assert.ok(performance.now() - started < 50, "no artificial pause");
  }
});

test("pause only on risky step in Auto, hard stop in Turbo", () => {
  const send = { action: "click", x: 1, y: 1, effect: "send" };
  const pay = { action: "click", x: 1, y: 1, effect: "pay" };
  assert.equal(asksPermission("matters", { step: send, kind: "send" }), true);
  assert.equal(asksPermission("never", { step: send, kind: "send" }), false);
  assert.equal(asksPermission("never", { step: pay, kind: "pay" }), true);
  assert.equal(stepDelayMs("all"), 55);
  assert.equal(stepDelayMs("matters", true), 250);
  assert.ok(openDelayMs("matters") < openDelayMs("all"));
});
