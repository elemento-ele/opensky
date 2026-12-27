const test = require("node:test");
const assert = require("node:assert/strict");
const learn = require("../app/learn");
const { DEFAULT_VOICE, VOICES } = require("../app/gemini-voice");
const { planTask } = require("../app/speed");

test("ask once, learn, recall next time without asking", () => {
  assert.match(learn.friendlyQuestion("wo wala kar do"), /Yaad kar lunga/);
  const taught = learn.learnFromAnswer([], "wo wala kar do", "discord kholo");
  assert.equal(taught.learned, true);
  assert.equal(taught.apply, "discord kholo");
  assert.equal(
    learn.recall(taught.lessons, "phrase", "Wo wala kar do").value,
    "discord kholo",
  );
});
test("tiny storage: caps hold, no screenshots, no secrets", () => {
  let lessons = [];
  for (let i = 0; i < 400; i++)
    lessons = learn.learn(lessons, {
      kind: "phrase",
      key: "phrase " + i,
      value: "open app " + i,
    }).lessons;
  assert.ok(learn.count(lessons) <= learn.MAX_LESSONS);
  assert.ok(learn.bytes(lessons) <= learn.MAX_BYTES);
  assert.equal(
    learn.learn([], {
      kind: "phrase",
      key: "x",
      value: "data:image/png;base64,AAAA",
    }).learned,
    false,
  );
  assert.equal(
    learn.learn([], { kind: "point", key: "shot.png", x: 1, y: 2 }).learned,
    false,
  );
  assert.equal(
    learn.learn([], {
      kind: "phrase",
      key: "my key",
      value: "password is hunter2",
    }).learned,
    false,
  );
  assert.equal(
    learn.learn([], { kind: "phrase", key: "k", value: "sk-abcdefgh1234" })
      .learned,
    false,
  );
  const point = learn.learn([], {
    kind: "button",
    key: "General",
    app: "Discord",
    x: 120,
    y: 340,
  });
  assert.equal(point.learned, true);
  assert.equal(
    learn.recall(point.lessons, "button", "general", "discord").x,
    120,
  );
  assert.equal(JSON.stringify(point.lessons).includes("base64"), false);
});
test("boy voice default, changeable list", () => {
  assert.equal(DEFAULT_VOICE, "Puck");
  assert.ok(VOICES.includes("Charon") && VOICES.includes("Fenrir"));
});
test("browsing fast direct plans, discord app not web", () => {
  assert.equal(planTask("open youtube").steps[2].text, "youtube.com");
  assert.equal(
    planTask("go to github.com/elemento-ele").steps[2].text,
    "github.com/elemento-ele",
  );
  assert.equal(planTask("open whatsapp web").steps[2].text, "web.whatsapp.com");
  assert.notEqual(
    planTask("discord kholo")?.steps?.[2]?.text,
    "discord.com/app",
  );
});
