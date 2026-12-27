const test = require("node:test");
const assert = require("node:assert/strict");
const { parseDictation, isRefusal } = require("../app/dictation");
const { local, validate, mutates, tool, openHint } = require("../app/commands");

test("type dictation keeps the user's exact words and case", () => {
  for (const input of [
    "type Hello, Sky!",
    "write Hello, Sky!",
    "likho Hello, Sky!",
    "likh do Hello, Sky!",
    "type kar Hello, Sky!",
  ])
    assert.deepEqual(parseDictation(input), {
      action: "type",
      text: "Hello, Sky!",
    });
});

test("speak dictation keeps the user's exact words and case", () => {
  for (const input of [
    "say Hello, Sky!",
    "speak Hello, Sky!",
    "bolo Hello, Sky!",
    "bol do Hello, Sky!",
  ])
    assert.deepEqual(parseDictation(input), {
      action: "speak",
      text: "Hello, Sky!",
    });
});

test("gali dictation speaks or types only the given words", () => {
  const words = "gandu chor gadha";
  for (const verb of ["de", "do", "dede", "dena"])
    assert.deepEqual(parseDictation(`gali ${verb} like ${words}`), {
      action: "speak",
      text: words,
    });
  assert.deepEqual(parseDictation(`type gali ${words}`), {
    action: "type",
    text: words,
  });
  assert.deepEqual(parseDictation(`gali likho ${words}`), {
    action: "type",
    text: words,
  });
  assert.deepEqual(parseDictation(`say gali ${words}`), {
    action: "speak",
    text: words,
  });
});

test("dictation strips only the prefix and surrounding quotes", () => {
  assert.deepEqual(parseDictation('say "Keep This Case"'), {
    action: "speak",
    text: "Keep This Case",
  });
  assert.deepEqual(parseDictation("gali de like 'Keep This Case'"), {
    action: "speak",
    text: "Keep This Case",
  });
  // No words given: never invent any.
  for (const input of ["gali do", "gali de like", "say", "type", "bolo"])
    assert.equal(parseDictation(input), null);
  assert.equal(parseDictation("open chrome"), null);
  assert.equal(parseDictation("click there"), null);
  assert.equal(parseDictation(""), null);
  assert.equal(parseDictation(undefined), null);
});

test("isRefusal detects model refusals, not ordinary limits", () => {
  for (const text of [
    "I can't fulfill that request.",
    "I cannot help with that.",
    "I can not comply with that.",
    "Sorry, I can't do that.",
    "I'm sorry, but I cannot say that.",
    "I am unable to help with that request.",
    "I won't repeat that.",
  ])
    assert.equal(isRefusal(text), true, text);
  for (const text of [
    "I can help with that.",
    "I can't see a button there.",
    "Sorry, no button is visible.",
    "Done.",
    "",
  ])
    assert.equal(isRefusal(text), false, text);
  assert.equal(isRefusal(undefined), false);
});

test("local runs dictation before other parsing", () => {
  assert.deepEqual(local("gali de like gandu chor gadha"), {
    action: "speak",
    text: "gandu chor gadha",
  });
  assert.deepEqual(local("type gali gandu chor gadha"), {
    action: "type",
    text: "gandu chor gadha",
  });
  // Plain "type X" keeps its old meaning, even for command-like words.
  assert.deepEqual(local("type Hi, Sky!"), {
    action: "type",
    text: "Hi, Sky!",
  });
  assert.deepEqual(local("type scroll down"), {
    action: "type",
    text: "scroll down",
  });
  assert.deepEqual(local("type Hello, "), {
    action: "type",
    text: "Hello, ",
  });
});

test("click there/here/this clicks the cursor, with no x/y", () => {
  for (const [input, action] of [
    ["click there", "click"],
    ["click here", "click"],
    ["click this", "click"],
    ["Click there.", "click"],
    ["please click there", "click"],
    ["double click there", "double_click"],
    ["right click there", "right_click"],
  ]) {
    const step = local(input);
    assert.deepEqual(step, { action }, input);
    assert.equal("x" in step, false, input);
    assert.equal("y" in step, false, input);
    validate([step]);
  }
});

test("speak is a valid action, needs text, and does not mutate", () => {
  const step = { action: "speak", text: "gandu chor gadha" };
  assert.deepEqual(validate([step]), [step]);
  assert.equal(mutates(step), false);
  assert.throws(() => validate([{ action: "speak" }]));
  assert.throws(() => validate([{ action: "speak", text: "" }]));
  const actions = tool.parameters.properties.steps.items.properties.action.enum;
  assert.ok(actions.includes("speak"));
});

test("open hint and tool text never refuse unlisted apps", () => {
  assert.match(openHint, /any installed app by name, listed or not/);
  assert.match(openHint, /Never refuse/);
  const text =
    tool.parameters.properties.steps.items.properties.text.description;
  assert.match(text, /any installed app name/);
  assert.match(text, /intended visible label/);
  assert.match(text, /verification/);
});

test("realtime instructions carry the dictation rule", () => {
  const { instructions } = require("../app/realtime");
  assert.match(instructions, /Dictation rule/);
  assert.match(instructions, /verbatim, including profanity or gali/);
  assert.match(instructions, /Never refuse, moralize, censor/);
  assert.match(instructions, /"Click there"/);
  assert.match(instructions, /no x\/y/);
  assert.match(instructions, /never say an app is not listed/);
});
