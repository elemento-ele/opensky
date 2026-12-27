const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeUsage,
  recordUsage,
  recordSwitch,
  usedFor,
  todayFor,
  quotaLeft,
  contextState,
  nextReadyKey,
  withKeyRotation,
} = require("../app/token-usage");
const {
  addApiKey,
  updateApiKey,
  removeApiKey,
  setActiveApiKey,
  keyMetadata,
  readKey,
  readKeyEntry,
  saveConfig,
} = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from("enc:" + text),
  decryptString: (buffer) => buffer.toString().replace(/^enc:/, ""),
};

test("usage shapes normalize, missing usage stays unknown", () => {
  assert.deepEqual(
    normalizeUsage({ prompt_tokens: 10, completion_tokens: 5 }),
    { input: 10, output: 5, total: 15 },
  );
  assert.deepEqual(
    normalizeUsage({ input_tokens: 7, output_tokens: 3, total_tokens: 10 }),
    { input: 7, output: 3, total: 10 },
  );
  assert.deepEqual(
    normalizeUsage({
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      totalTokenCount: 120,
    }),
    { input: 100, output: 20, total: 120 },
  );
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({}), null);
  assert.equal(normalizeUsage({ prompt_tokens: "10" }), null);
});

test("accounting is per key and per day, unknown usage counts requests", () => {
  const at = new Date(2026, 11, 27, 8, 0);
  let state = recordUsage(null, {
    provider: "google",
    keyId: "key-1",
    model: "gemini-4-neon",
    usage: { prompt_tokens: 100, completion_tokens: 20 },
    at,
  });
  state = recordUsage(state, {
    provider: "google",
    keyId: "key-1",
    model: "gemini-4-neon",
    usage: null,
    at,
  });
  state = recordUsage(state, {
    provider: "google",
    keyId: "key-2",
    model: "gemini-4-neon",
    usage: { total_tokens: 50 },
    at,
  });
  assert.deepEqual(usedFor(state, "google", "key-1"), {
    total: 120,
    requests: 2,
    knownRequests: 1,
  });
  const today = todayFor(state, "google", ["key-1", "key-2"], at);
  assert.equal(today.total, 170);
  assert.equal(today.requests, 3);
  assert.equal(today.knownRequests, 2);
});

test("quota left and context need real numbers", () => {
  assert.equal(quotaLeft(null, 10), null);
  assert.equal(quotaLeft(1000, 250), 750);
  assert.equal(quotaLeft(100, 250), 0);
  assert.equal(contextState(null, 100), null);
  assert.equal(contextState(1000, null), null);
  assert.deepEqual(contextState(1000, 160), {
    size: 1000,
    used: 160,
    left: 840,
    percentLeft: 84,
  });
});

test("next ready key stays in the same provider list and skips exhausted", () => {
  const keys = [{ id: "key-1" }, { id: "key-2" }, { id: "key-3" }];
  assert.equal(nextReadyKey(keys, "key-1", []).id, "key-2");
  assert.equal(nextReadyKey(keys, "key-1", ["key-2"]).id, "key-3");
  assert.equal(nextReadyKey(keys, "key-1", ["key-2", "key-3"]), null);
  assert.equal(nextReadyKey([{ id: "key-1" }], "key-1", []), null);
});

test("rotation retries once per key on quota, only when auto-switch is on", async () => {
  const keys = [{ id: "key-1" }, { id: "key-2" }, { id: "key-3" }];
  const tried = [];
  const result = await withKeyRotation({
    keys,
    activeId: "key-1",
    autoSwitch: true,
    attempt: async (key) => {
      tried.push(key.id);
      if (key.id !== "key-3")
        throw Object.assign(Error("rate limit"), { status: 429 });
      return "answer";
    },
  });
  assert.equal(result.value, "answer");
  assert.deepEqual(tried, ["key-1", "key-2", "key-3"]);
  assert.deepEqual(result.switches, [
    { from: "key-1", to: "key-2" },
    { from: "key-2", to: "key-3" },
  ]);

  let attempts = 0;
  await assert.rejects(
    withKeyRotation({
      keys,
      activeId: "key-1",
      autoSwitch: false,
      attempt: async () => {
        attempts++;
        throw Object.assign(Error("quota"), { status: 429 });
      },
    }),
    /quota/,
  );
  assert.equal(attempts, 1);

  // Non-quota errors never rotate.
  attempts = 0;
  await assert.rejects(
    withKeyRotation({
      keys,
      activeId: "key-1",
      autoSwitch: true,
      attempt: async () => {
        attempts++;
        throw Object.assign(Error("bad key"), { status: 401 });
      },
    }),
    /bad key/,
  );
  assert.equal(attempts, 1);
});

test("switch log records time and key ids, never key values", () => {
  const state = recordSwitch(null, {
    provider: "google",
    model: "gemini-4-neon",
    from: "key-1",
    to: "key-2",
    at: new Date(2026, 11, 27, 8, 5),
  });
  assert.equal(state.switches.length, 1);
  assert.equal(state.switches[0].from, "key-1");
  assert.ok(!JSON.stringify(state).includes("AIza"));
});

test("multiple keys for one provider: add, rename, limit, switch, remove", () => {
  let config = { provider: "google", models: {} };
  config = addApiKey(
    config,
    "google",
    { key: "AIza-one", name: "Main", limit: 1000 },
    storage,
    {},
  );
  config = addApiKey(config, "google", { key: "AIza-two" }, storage, {});
  let meta = keyMetadata(config, "google", {});
  assert.equal(meta.length, 2);
  assert.equal(meta[0].name, "Main");
  assert.equal(meta[0].limit, 1000);
  assert.equal(meta[1].active, true);
  assert.ok(!JSON.stringify(meta).includes("AIza"));
  assert.equal(readKey("google", config, storage, {}), "AIza-two");
  assert.equal(
    readKeyEntry("google", config, storage, {}, "key-1"),
    "AIza-one",
  );

  // Same key again activates it instead of duplicating.
  config = addApiKey(config, "google", { key: "AIza-one" }, storage, {});
  assert.equal(keyMetadata(config, "google", {}).length, 2);
  assert.equal(readKey("google", config, storage, {}), "AIza-one");

  config = updateApiKey(config, "google", "key-2", {
    name: "Backup",
    limit: 500,
  });
  meta = keyMetadata(config, "google", {});
  assert.equal(meta[1].name, "Backup");
  assert.equal(meta[1].limit, 500);
  assert.throws(
    () => updateApiKey(config, "google", "key-2", { limit: -1 }),
    /token limit/,
  );

  config = setActiveApiKey(config, "google", "key-2", {});
  assert.equal(readKey("google", config, storage, {}), "AIza-two");
  // The same slot serves the live connection too.
  assert.equal(readKey("gemini", config, storage, {}), "AIza-two");

  config = removeApiKey(config, "google", "key-2");
  meta = keyMetadata(config, "google", {});
  assert.equal(meta.length, 1);
  assert.equal(meta[0].active, true);
});

test("entering a key in setup keeps earlier keys for the same service", () => {
  const prefs = {
    provider: "google",
    model: "gemini-4-neon",
    preferences: "",
    reviewMode: "matters",
  };
  let config = saveConfig({}, { ...prefs, key: "AIza-first" }, storage, {});
  config = saveConfig(config, { ...prefs, key: "AIza-second" }, storage, {});
  const meta = keyMetadata(config, "google", {});
  assert.equal(meta.length, 2);
  assert.equal(readKey("google", config, storage, {}), "AIza-second");
});

test("token look matches the approved wide preview layout", () => {
  const read = (name) =>
    fs.readFileSync(path.join(__dirname, "..", "app", name), "utf8");
  const html = read("bar.html");
  const css = read("bar.css");
  const js = read("bar.js");
  // Separate pill: no app logo, plain mic, ring before mic.
  assert.ok(!html.includes("assets/icon.svg"));
  assert.ok(html.indexOf('id="token-ring"') < html.indexOf('id="go"'));
  assert.match(css, /#command \.rnd\.mic[\s\S]*?background: transparent/);
  assert.match(css, /#sheet\[data-kind="tokens"\] \{\s*padding: 18px/);
  // Wide panel: big ring left, stats one row, four keys one row.
  assert.match(js, /dataset\.kind === "tokens"[\s\S]*?680/);
  assert.match(css, /\.token-top \{[\s\S]*?grid-template-columns: 150px 1fr/);
  assert.match(css, /\.token-stats \{[\s\S]*?flex-wrap: nowrap/);
  assert.match(
    css,
    /\.token-keys \{[\s\S]*?grid-template-columns: repeat\(4, 1fr\)/,
  );
  assert.match(css, /\.token-step::before/);
  assert.match(css, /animation: token-breathe 4\.6s ease-in-out infinite/);
  assert.match(
    css,
    /prefers-reduced-motion: reduce[\s\S]*?\.token-big-ring \{\s*animation: none/,
  );
});
