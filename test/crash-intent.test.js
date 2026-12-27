const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const {
  installCrashGuards,
  RendererRecovery,
  helperRestartDelay,
  appendCrashLog,
} = require("../app/crash-guard");
const {
  normalizeIntent,
  understandIntent,
  intentPrompt,
  pickExactMatch,
  recoveryForEffect,
  CorrectionMemory,
} = require("../app/intent");
const { planTask, typingRoute } = require("../app/speed");

test("crash guard keeps process alive on throw and rejection", () => {
  const fake = new EventEmitter();
  const seen = [];
  const state = installCrashGuards({
    processRef: fake,
    onError: (text, kind) => seen.push(kind + ":" + text),
  });
  fake.emit("uncaughtException", new Error("boom"));
  fake.emit("unhandledRejection", new Error("nope"));
  assert.equal(state.count, 2);
  assert.match(seen[0], /uncaughtException:Error: boom/);
  assert.match(seen[1], /unhandledRejection/);
});

test("crash log appends and never throws on bad path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-crash-"));
  const file = path.join(dir, "crash.log");
  appendCrashLog(file, "one");
  appendCrashLog(file, "two");
  assert.equal(fs.readFileSync(file, "utf8"), "one\ntwo\n");
  appendCrashLog(path.join(file, "crash.log"), "x"); // must not throw
});

test("renderer crash reloads with backoff, clean exit does not", () => {
  let now = 1000;
  const recovery = new RendererRecovery({ now: () => now });
  assert.equal(recovery.plan("clean-exit"), null);
  assert.equal(recovery.plan("crashed"), 250);
  assert.equal(recovery.plan("oom"), 500);
  recovery.plan("crashed");
  recovery.plan("crashed");
  recovery.plan("crashed");
  assert.equal(recovery.plan("crashed"), null); // budget spent
  now += 61_000;
  assert.equal(recovery.plan("crashed"), 250); // window passed
  assert.equal(helperRestartDelay(0), 500);
  assert.equal(helperRestartDelay(5), null);
});

test("Hinglish intent cases map to clear goals", () => {
  assert.equal(normalizeIntent("discord kholo"), "discord open");
  assert.equal(normalizeIntent("scroll karo neeche"), "scroll down");
  assert.equal(normalizeIntent("band karo"), "close");
  assert.equal(normalizeIntent("ye wala dabao"), "this one click");
  // Dictation exact words untouched, gali included.
  assert.equal(normalizeIntent("type gadha chor"), "type gadha chor");

  const vc = understandIntent("join general vc");
  assert.equal(vc.action, "join-voice");
  assert.equal(vc.target, "general");
  assert.equal(vc.app, "Discord");
  assert.equal(vc.exactMatchOnly, true);
  assert.match(vc.expected, /voice channel "general"/);

  const click = understandIntent("click at gadha");
  assert.equal(click.action, "click");
  assert.equal(click.target, "gadha");

  const scroll = understandIntent("scroll karo upar");
  assert.equal(scroll.action, "scroll");
  assert.equal(scroll.askFirst, false);
});

test("low confidence asks one short question, clear task does not", () => {
  const vague = understandIntent("wo wala kar do");
  assert.equal(vague.askFirst, true);
  assert.match(vague.question, /One quick check/);
  assert.match(intentPrompt("wo wala kar do"), /ask one short question/);
  assert.equal(understandIntent("open discord").askFirst, false);
  assert.match(intentPrompt("join general vc"), /Exact name match only/);
  assert.match(intentPrompt("join general vc"), /verify the effect/);
});

test("exact match beats similar name", () => {
  const channels = [
    { label: "general" },
    { label: "General" },
    { label: "general-chat" },
  ];
  // Exact case-insensitive first hit wins over partial names.
  assert.equal(pickExactMatch(channels, "general").label, "general");
  assert.equal(
    pickExactMatch([{ label: "gadha chor" }, { label: "chor" }], "gadha").label,
    "gadha chor",
  );
  assert.equal(pickExactMatch(channels, "missing"), null);
});

test("wrong effect recovers and correction is learned", () => {
  assert.deepEqual(recoveryForEffect({ expected: "vc", observed: "vc" }), {
    action: "done",
  });
  const wrong = recoveryForEffect({ expected: "vc", observed: "text" });
  assert.equal(wrong.action, "undo-and-retry");
  const memory = new CorrectionMemory();
  memory.correct("general text", "General VC");
  assert.equal(memory.apply("join general text"), "join General VC");
});

test("speed: play song and open site are local plans, paste sooner", () => {
  assert.equal(planTask("play arijit song").name, "play-song");
  assert.equal(planTask("open youtube.com").name, "open-site");
  assert.equal(planTask("join general vc").name, "join-vc");
  assert.equal(typingRoute("x".repeat(35)), "paste");
  assert.equal(typingRoute("short"), "keys");
});
