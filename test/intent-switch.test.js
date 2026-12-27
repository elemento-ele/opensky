const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  parseSwitch,
  friendlyRestate,
  SwitchGuard,
  understandIntent,
  intentPrompt,
} = require("../app/intent");

test("chod kar ye kar switches to new goal only", () => {
  const s = parseSwitch("isko chod kar discord kholo", "open chrome");
  assert.equal(s.isSwitch, true);
  assert.equal(s.newText, "discord kholo");
  assert.match(s.restate, /chod diya/);
  assert.match(s.restate, /discord kholo/);
  const intent = understandIntent("isko chod kar discord kholo");
  assert.equal(intent.action, "open");
  assert.equal(intent.switch.isSwitch, true);
});

test("negation and instead phrases switch, never opposite", () => {
  for (const [text, next] of [
    ["leave this, join general vc instead", "join general vc"],
    ["stop, do scroll down instead", "scroll down"],
    ["ruk, pehle discord kholo", "discord kholo"],
    ["nahi wo nahi, ye wala dabao", "ye wala dabao"],
    ["don't open chrome, open discord", "open discord"],
    ["chrome mat kholo, discord kholo", "discord kholo"],
    ["isko chhod ke ye kar, volume tez karo", "volume tez karo"],
  ]) {
    const s = parseSwitch(text, "open chrome");
    assert.equal(s.isSwitch, true, text);
    assert.equal(s.newText.toLowerCase(), next, text);
  }
  // Plain tasks are not switches.
  assert.equal(parseSwitch("open discord").isSwitch, false);
  assert.equal(parseSwitch("type nahi gadha").isSwitch, false);
});

test("friendly restate in user language mix, no robotic refusal", () => {
  assert.match(
    friendlyRestate("isko chod kar ye kar", "discord kholo"),
    /^Ok, ye chod diya\. Ab ye karta hu: discord kholo$/,
  );
  assert.match(
    friendlyRestate("leave this, do that", "scroll down"),
    /^Ok, leaving that\. Now doing this: scroll down$/,
  );
  const prompt = intentPrompt("isko chod kar discord kholo");
  assert.match(prompt, /STOP the old task/);
  assert.match(prompt, /friendly/i);
  assert.match(prompt, /never do the opposite/i);
});

test("old target blocked after switch until re-asked", () => {
  const guard = new SwitchGuard();
  guard.block("open chrome");
  assert.equal(guard.blocks("Chrome"), true);
  assert.equal(guard.blocks("open chrome"), true);
  assert.equal(guard.blocks("Discord"), false);
  // User explicitly re-asks: allowed again.
  guard.reask("open chrome please");
  assert.equal(guard.blocks("Chrome"), false);
});

test("main cancels queued work on switch before new goal", () => {
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  assert.match(main, /parseSwitch\(input, lastGoal\)/);
  assert.match(main, /switchGuard\.block/);
  // cancel() bumps epoch, killing queued steps of the old task.
  const at = main.indexOf("parseSwitch(input, lastGoal)");
  assert.match(main.slice(at, at + 900), /cancel\(\)/);
  assert.match(main.slice(at, at + 900), /clearRecoveryTimer\(\)/);
});

test("common task plans: youtube, files, hinglish open", () => {
  const { planTask } = require("../app/speed");
  assert.equal(
    planTask("youtube par arijit search karo").name,
    "youtube-search",
  );
  assert.equal(planTask("search cats on youtube").name, "youtube-search");
  assert.equal(planTask("downloads kholo").name, "open-folder");
  assert.equal(planTask("open documents folder").name, "open-folder");
  assert.equal(planTask("discord kholo").name, "open-app");
  assert.equal(planTask("join general vc").name, "join-vc");
});

test("realtime voice is friendly and switch-aware", () => {
  const realtime = fs.readFileSync(
    path.join(__dirname, "../app/realtime.js"),
    "utf8",
  );
  assert.match(realtime, /Warm, friendly/);
  assert.match(realtime, /isko chod kar ye kar/);
  assert.match(realtime, /never the opposite/);
  assert.match(realtime, /ONE friendly short question/);
});
