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
  assert.deepEqual(timer.finish(), {
    totalMs: 1600,
    firstActionMs: 400,
    modelWaitMs: 400,
    actionMs: 1200,
  });
});

const {
  typingRoute,
  typingMs,
  routeModel,
  FrameCache,
  planTask,
  LocationCache,
  liveFrameMs,
} = require("../app/speed");
const { instructions } = require("../app/realtime");

test("long text pastes, short and multiline type", () => {
  const long = "x".repeat(200);
  assert.equal(typingRoute(long), "paste");
  assert.equal(typingRoute("hello"), "keys");
  assert.equal(typingRoute(long + "\nrm"), "keys");
  assert.ok(typingMs(long) < typingMs(long, "keys") / 5);
});
test("model routing wired to available models only", () => {
  const models = ["gemini-flash", "gemini-flash-lite"];
  assert.equal(routeModel("open discord", models), "gemini-flash-lite");
  assert.equal(routeModel("fix this error", models), "gemini-flash");
  assert.equal(routeModel("open discord", []), null);
});
test("frame cache decodes once per frame region", () => {
  const cache = new FrameCache(2);
  let decodes = 0;
  for (let i = 0; i < 8; i++) cache.get("frame-a", () => ++decodes);
  assert.equal(decodes, 1);
  assert.equal(cache.hits, 7);
});
test("common tasks plan locally, zero model rounds for steps", () => {
  const vc = planTask("join general vc");
  assert.equal(vc.steps.length, 4);
  assert.equal(vc.verify, true);
  assert.equal(planTask("search minecraft server").verify, false);
  // "in/on discord" searches Discord, never Google.
  for (const phrase of ["search cats in discord", "search cats on discord"]) {
    const plan = planTask(phrase);
    assert.equal(plan.name, "discord-search", phrase);
    assert.equal(plan.steps[0].text, "discord");
    assert.equal(plan.steps.at(-1).text, "cats");
  }
  assert.equal(planTask("search cats on google").name, "web-search");
  // Other Discord phrasings search Discord too, never Google.
  for (const phrase of [
    "google cats in discord",
    "search cats inside discord",
    "search in discord for cats",
    "search discord for cats",
  ]) {
    const plan = planTask(phrase);
    assert.equal(plan.name, "discord-search", phrase);
    assert.equal(plan.steps.at(-1).text, "cats", phrase);
  }
  // "the" does not block the fast web plan; a place phrase still
  // stays with the model instead of landing on Google.
  assert.equal(planTask("search the weather").name, "web-search");
  assert.equal(planTask("google the news").name, "web-search");
  assert.equal(planTask("search in youtube for cats").name, "youtube-search");
  assert.equal(planTask("search discord bots").name, "web-search");
  // "for" is filler, not part of the query, in Discord or on Google.
  for (const phrase of [
    "search for cats in discord",
    "search for cats inside discord",
  ]) {
    const plan = planTask(phrase);
    assert.equal(plan.name, "discord-search", phrase);
    assert.equal(plan.steps.at(-1).text, "cats", phrase);
  }
  for (const phrase of ["search for cats", "search for cats on google"])
    assert.equal(
      planTask(phrase).steps.at(-2).text,
      "google.com/search?q=cats",
      phrase,
    );
  assert.equal(planTask("write a poem about rain"), null);
  const { local } = require("../app/commands");
  assert.equal(local("join general vc", "en", "win32").action, "plan");
});
test("learned locations recall, prompt trimmed, live frames adaptive", () => {
  const cache = new LocationCache(2);
  cache.learn("General VC", { x: 190, y: 420 });
  assert.deepEqual(cache.recall("general vc"), { x: 190, y: 420 });
  assert.ok(instructions.length < 3400, instructions.length);
  assert.ok(liveFrameMs(true) < liveFrameMs(false));
});
test("timer splits model wait and work", () => {
  let now = 0;
  const timer = new TaskTimer(() => now);
  timer.start();
  now = 2000;
  timer.action();
  now = 2600;
  const last = timer.finish();
  assert.equal(last.modelWaitMs, 2000);
  assert.equal(last.actionMs, 600);
});
