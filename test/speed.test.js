const test = require("node:test");
const assert = require("node:assert/strict");
const {
  pointerDelayMs,
  settlePollMs,
  frameEdge,
  routeTask,
  TaskTimer,
} = require("../app/speed");
const { stepDelayMs, openDelayMs } = require("../app/continuous");
const { local } = require("../app/commands");

test("Auto/Turbo response-to-action has no artificial delay", () => {
  assert.equal(pointerDelayMs("auto"), 0);
  assert.equal(pointerDelayMs("turbo"), 0);
  assert.equal(stepDelayMs("auto"), 0);
  assert.equal(openDelayMs("auto"), 0);
  assert.ok(pointerDelayMs("all") > 0);
  assert.ok(settlePollMs <= 40);
  assert.ok(frameEdge <= 1280);
});
test("routing: simple lite, hard strong", () => {
  assert.equal(routeTask("open discord"), "lite");
  assert.equal(routeTask("scroll down"), "lite");
  assert.equal(routeTask("read all and summarise this channel"), "strong");
  assert.equal(routeTask("fix this error"), "strong");
});
test("local volume/media/tab commands need no model", () => {
  assert.deepEqual(local("volume up", "en", "win32"), {
    action: "press",
    text: "volume_up",
  });
  assert.deepEqual(local("mute", "en", "win32"), {
    action: "press",
    text: "volume_mute",
  });
  assert.deepEqual(local("next song", "en", "win32"), {
    action: "press",
    text: "media_next",
  });
  assert.deepEqual(local("close tab", "en", "win32"), {
    action: "press",
    text: "primary+w",
  });
});
test("task timer measures first action and total", () => {
  let now = 1000;
  const timer = new TaskTimer(() => now);
  timer.start();
  now = 1400;
  timer.action();
  now = 2600;
  assert.deepEqual(timer.finish(), { totalMs: 1600, firstActionMs: 400 });
});
