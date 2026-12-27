// Mail verification + autonomous top flows: full plan, newest code
// only, code never logged/learned, no done without success screen,
// never repeat a failed click.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseMailVerify,
  mailProviderFor,
  pickNewestCode,
  redactCodes,
  expandFlow,
  AttemptGuard,
  canClaimDone,
  focusMatches,
} = require("../app/flows");
const { expandGoal, goalPrompt } = require("../app/autonomous");
const { understandIntent } = require("../app/intent");
const { learn } = require("../app/learn");

test("mail verify intent Hinglish + English", () => {
  for (const text of [
    "mail verification karo",
    "email verify karo",
    "verify my email",
    "code aaya hai daal do",
    "otp daalo",
    "verification code enter karo",
    "gmail par code aaya hoga check karo",
  ]) {
    assert.ok(parseMailVerify(text), text);
    assert.equal(understandIntent(text).action, "mail-verify", text);
  }
  assert.equal(parseMailVerify("open gmail"), null);
  assert.equal(
    parseMailVerify("verify upakar@gmail.com mail").email,
    "upakar@gmail.com",
  );
});

test("mail provider from domain", () => {
  assert.equal(mailProviderFor("a@gmail.com").name, "Gmail");
  assert.equal(mailProviderFor("a@outlook.com").name, "Outlook");
  assert.equal(mailProviderFor("a@hotmail.com").name, "Outlook");
  assert.equal(mailProviderFor("a@yahoo.in").name, "Yahoo Mail");
  assert.equal(mailProviderFor("a@proton.me").name, "Proton Mail");
  assert.equal(mailProviderFor("a@company.example"), null);
});

test("mail verify plan order: tab open, newest mail, code once, verify, confirm", () => {
  const goal = expandGoal("mail verification karo");
  assert.equal(goal.kind, "mail-verify");
  const plan = goal.plan.join("\n");
  const at = (s) => plan.toLowerCase().indexOf(s);
  assert.ok(at("keep the signup tab open") < at("new tab"));
  assert.ok(at("newest") < at("enter the code exactly once"));
  assert.ok(at("enter the code exactly once") < at("click verify"));
  assert.ok(at("click verify") < at("confirm"));
  assert.match(plan, /spam|promotions/i);
  assert.match(plan, /resend once/);
  assert.match(plan, /never guess|never enter an old code/);
  assert.match(plan, /never speak, log or learn the code/);
  assert.match(goalPrompt("otp daalo"), /Full goal \(mail-verify\)/);
});

test("newest code only, old/expired rejected, never guessed", () => {
  const now = 1_000_000_000;
  const picked = pickNewestCode(
    [
      { code: "111111", at: now - 60_000 },
      { code: "222222", at: now - 5_000 },
      { code: "333333", at: now - 3_600_000 },
    ],
    { now },
  );
  assert.equal(picked.code, "222222");
  assert.equal(
    pickNewestCode([{ code: "111111", at: now - 3_600_000 }], { now }),
    null,
  );
  assert.equal(pickNewestCode([{ code: "abc", at: now }], { now }), null);
  assert.equal(pickNewestCode([], { now }), null);
});

test("code never logged or learned", () => {
  assert.equal(redactCodes("code 123456 entered"), "code [code] entered");
  assert.equal(
    learn([], { kind: "phrase", key: "mail code", value: "otp 123456" })
      .learned,
    false,
  );
  assert.equal(
    learn([], { kind: "phrase", key: "x", value: "verification code 654321" })
      .learned,
    false,
  );
});

test("top flows have full autonomous plans", () => {
  const cases = [
    ["signup karke mail verify karo", "signup-mail-verify"],
    ["login karo discord me", "login"],
    ["file download karke kholo", "download-open"],
    ["discord par general me message bhejo hello", "discord-message"],
    ["chrome me form bharo", "chrome-form"],
    ["youtube par arijit song chalao", "youtube-play"],
    ["meri resume file dhund ke kholo", "file-find-open"],
    ["app install karo", "install-wizard"],
  ];
  for (const [text, kind] of cases) {
    const flow = expandFlow(text);
    assert.equal(flow?.kind, kind, text);
    assert.ok(flow.plan.length >= 4, text);
    assert.match(flow.plan.join(" "), /verify|confirm/i, text);
  }
  const install = expandFlow("app install karo").plan.join(" ");
  assert.match(install, /next.*next.*finish|finish/i);
  assert.match(install, /ask.*(admin|password|pay|permission)|risky/i);
});

test("stupid-mistake guards: failed click never repeats, focus, done proof", () => {
  const guard = new AttemptGuard();
  assert.equal(guard.mayTry("Verify", 500, 500), true);
  guard.failed("Verify", 500, 500);
  assert.equal(guard.mayTry("Verify", 502, 498), false);
  assert.equal(guard.mayTry("Verify", 700, 500), true);
  assert.equal(focusMatches("Discord", "Discord"), true);
  assert.equal(focusMatches("Discord", "Google Chrome"), false);
  assert.equal(
    canClaimDone("mail-verify", "Email verified successfully"),
    true,
  );
  assert.equal(canClaimDone("mail-verify", "Enter the code we sent"), false);
  assert.equal(canClaimDone("join-vc", "Voice Connected"), true);
  assert.equal(canClaimDone("join-vc", "Connecting..."), false);
  assert.equal(canClaimDone("install-wizard", "Setup has finished"), true);
  assert.equal(canClaimDone("download-open", "Downloading 40%"), false);
});
