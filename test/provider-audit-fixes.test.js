const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  addApiKey,
  removeApiKey,
  setActiveApiKey,
  keyMetadata,
  availableKey,
  routerModels,
} = require("../app/providers");
const { nextReadyKey, recordUsage } = require("../app/token-usage");
const { Gemini } = require("../app/gemini");
const { google, router } = require("../app/gemini-wire");
const { readMessage } = require("../app/chat-stream");
const { OpenRouter } = require("../app/openrouter");
const { gatewayModels } = require("../app/vercel");
const { deepseekModels } = require("../app/deepseek");
const {
  shouldSpeak,
  speakStream,
  PHRASE_CACHE_MAX,
} = require("../app/gemini-voice");
const { contextSizeFor, tpmLimitInfo } = require("../app/model-catalog");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from("enc:" + text),
  decryptString: (buffer) => buffer.toString().replace(/^enc:/, ""),
};
const add = (config, key) => addApiKey(config, "google", { key }, storage, {});

test("a removed key id is never reused, so usage is not inherited", () => {
  let config = add({}, "AIza-one");
  config = add(config, "AIza-two");
  const removedId = keyMetadata(config, "google", {}).at(-1).id;
  config = removeApiKey(config, "google", removedId);
  config = add(config, "AIza-three");
  const ids = keyMetadata(config, "google", {}).map((key) => key.id);
  assert.ok(!ids.includes(removedId), ids.join(","));
  // Removing every key does not reset the sequence either.
  for (const id of [...ids]) config = removeApiKey(config, "google", id);
  config = add(config, "AIza-four");
  const fresh = keyMetadata(config, "google", {})[0].id;
  assert.ok(![...ids, removedId].includes(fresh), fresh);
  // A key removed before the sequence existed, with usage still recorded
  // against its id, is not reused either.
  const legacy = add(
    { tokenUsage: { days: { "2026-12-27": { "geminiSecret:key-7": {} } } } },
    "AIza-legacy",
  );
  assert.equal(keyMetadata(legacy, "google", {})[0].id, "key-8");
});

test("removing a non-active key keeps the active key; unknown ids throw", () => {
  let config = add(add(add({}, "AIza-one"), "AIza-two"), "AIza-three");
  const [first, second] = keyMetadata(config, "google", {});
  config = setActiveApiKey(config, "google", second.id, {});
  config = removeApiKey(config, "google", first.id);
  assert.equal(
    keyMetadata(config, "google", {}).find((key) => key.active).id,
    second.id,
  );
  assert.throws(
    () => removeApiKey(config, "google", "key-nope"),
    /no longer saved/,
  );
  assert.throws(() => removeApiKey(config, "google", "env"), /no longer saved/);
  assert.equal(
    keyMetadata(config, "google", {}).find((key) => key.active).id,
    second.id,
  );
});

test("activating the env key or the already active key does not throw", () => {
  const env = { GEMINI_API_KEY: "AIza-env" };
  let config = add({}, "AIza-one");
  const savedId = keyMetadata(config, "google", {})[0].id;
  // Already active saved key: a no-op.
  assert.equal(setActiveApiKey(config, "google", savedId, {}), config);
  // Env key shown in the bar is already active: a no-op, never a throw.
  const envOnly = {};
  assert.equal(setActiveApiKey(envOnly, "google", "env", env), envOnly);
  // A saved key entered over the env key can hand back to the env key.
  config = addApiKey(config, "google", { key: "AIza-two" }, storage, env);
  assert.equal(keyMetadata(config, "google", env)[0].source, "saved");
  config = setActiveApiKey(config, "google", "env", env);
  assert.equal(keyMetadata(config, "google", env)[0].id, "env");
  assert.equal(keyMetadata(config, "google", env)[0].active, true);
});

test("availableKey sees keys saved only in the multi-key list", () => {
  assert.equal(
    availableKey(
      { apiKeys: { geminiSecret: [{ id: "key-9", secret: "x" }] } },
      {},
    ),
    "gemini",
  );
  assert.equal(
    availableKey(
      { apiKeys: { deepseekSecret: [{ id: "key-9", secret: "x" }] } },
      {},
    ),
    "deepseek",
  );
  assert.equal(availableKey({ apiKeys: { geminiSecret: [] } }, {}), undefined);
});

test("routerModels guards non-arrays and non-finite context", () => {
  assert.deepEqual(routerModels(undefined), []);
  assert.deepEqual(routerModels({ data: [] }), []);
  const [model] = routerModels([
    {
      id: "example/model",
      context_length: Infinity,
      architecture: { input_modalities: ["image"] },
      supported_parameters: ["tools"],
    },
  ]);
  assert.equal(model.context, undefined);
});

test("rotation skips keys with nothing left", () => {
  const keys = [
    { id: "key-1", left: 10 },
    { id: "key-2", left: 0 },
    { id: "key-3", left: null },
  ];
  assert.equal(nextReadyKey(keys, "key-1", []).id, "key-3");
});

test("TTS usage recording does not clobber modelSince", () => {
  let state = recordUsage(null, {
    provider: "geminiSecret",
    keyId: "key-1",
    model: "gemini-4-live",
    usage: { totalTokenCount: 10 },
    at: new Date(2026, 11, 27, 8, 0),
  });
  const since = state.modelSince;
  state = recordUsage(state, {
    provider: "geminiSecret",
    keyId: "key-1",
    model: "gemini-tts",
    usage: { totalTokenCount: 5 },
    at: new Date(2026, 11, 27, 8, 1),
    keepModelSince: true,
  });
  assert.deepEqual(state.modelSince, since);
});

function liveClient() {
  const client = Object.create(Gemini.prototype);
  client.keyId = "key-1";
  client.usage = [];
  client.onUsage = (usage, keyId) => client.usage.push([usage, keyId]);
  client.cancel = () => {};
  client.done = () => {};
  client.error = () => {};
  client.status = () => {};
  return client;
}

test("Gemini usage: OpenAI shape, partial fields, invalid values", () => {
  const client = liveClient();
  // Router/OpenAI cumulative shape is normalized to Gemini fields.
  client.reportUsage({
    input_tokens: 100,
    output_tokens: 20,
    total_tokens: 120,
  });
  client.reportUsage({
    input_tokens: 150,
    output_tokens: 30,
    total_tokens: 180,
  });
  assert.deepEqual(client.usage, [
    [
      { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
      "key-1",
    ],
    [
      { promptTokenCount: 50, candidatesTokenCount: 10, totalTokenCount: 60 },
      "key-1",
    ],
  ]);

  // Partial fields: a total that appears later must not recount input+output.
  const partial = liveClient();
  partial.reportUsage({ promptTokenCount: 100, candidatesTokenCount: 50 });
  partial.reportUsage({
    promptTokenCount: 100,
    candidatesTokenCount: 50,
    totalTokenCount: 150,
  });
  partial.reportUsage({ totalTokenCount: 200 });
  assert.equal(
    partial.usage.reduce(
      (sum, [usage]) =>
        sum +
        (usage.totalTokenCount ??
          (usage.promptTokenCount || 0) + (usage.candidatesTokenCount || 0)),
      0,
    ),
    200,
  );

  // NaN, Infinity, negatives and strings never count and never poison deltas.
  const bad = liveClient();
  bad.reportUsage({
    promptTokenCount: NaN,
    candidatesTokenCount: -5,
    totalTokenCount: Infinity,
  });
  bad.reportUsage({ promptTokenCount: "10", totalTokenCount: 40 });
  assert.deepEqual(bad.usage, [[{ totalTokenCount: 40 }, "key-1"]]);
});

test("Gemini usage flushes on barge, interrupt, fail and with no turn", async () => {
  for (const end of ["barge", "interrupt", "fail"]) {
    const client = liveClient();
    client.turn = {
      controller: new AbortController(),
      usage: { promptTokenCount: 10, totalTokenCount: 12 },
    };
    if (end === "fail") client.fail("boom");
    else client[end]();
    assert.deepEqual(
      client.usage,
      [[{ promptTokenCount: 10, totalTokenCount: 12 }, "key-1"]],
      end,
    );
  }
  const noTurn = liveClient();
  await noTurn.receive({ usage: { totalTokenCount: 7 } });
  assert.deepEqual(noTurn.usage, [[{ totalTokenCount: 7 }, "key-1"]]);
});

test("usageSeen survives a resume disconnect, resets without a handle", () => {
  const client = liveClient();
  client.reportUsage({ totalTokenCount: 100 });
  client.handle = "resume-handle";
  client.disconnect();
  client.reportUsage({ totalTokenCount: 130 });
  assert.deepEqual(client.usage.at(-1), [{ totalTokenCount: 30 }, "key-1"]);
  client.handle = null;
  client.disconnect();
  client.reportUsage({ totalTokenCount: 10 });
  assert.deepEqual(client.usage.at(-1), [{ totalTokenCount: 10 }, "key-1"]);
});

const headers = { "Content-Type": "text/event-stream" };
const event = (data) => "data: " + JSON.stringify(data) + "\n\n";
const delta = (part = {}, finish_reason = null) =>
  event({ choices: [{ index: 0, delta: part, finish_reason }] });

test("chat stream drains the trailing usage chunk of a text reply", async () => {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const message = await readMessage(
    new Response(
      delta({ content: "Done" }, "stop") +
        event({ choices: [], usage }) +
        "data: [DONE]\n\n",
      { headers },
    ),
  );
  assert.equal(message.content, "Done");
  assert.deepEqual(message.usage, usage);
});

test("whole-message usage rides along even when the reply is empty", async () => {
  const usage = { total_tokens: 9 };
  for (const payload of [
    { choices: [], usage },
    { choices: [{ finish_reason: "stop" }], usage },
    { usage },
  ]) {
    const message = await readMessage(Response.json(payload));
    assert.deepEqual(message.usage, usage);
  }
  assert.equal(await readMessage(Response.json({ choices: [] })), undefined);
});

test("in-stream quota errors carry their status and rotate the key", async () => {
  await assert.rejects(
    readMessage(
      new Response(
        event({ error: { code: 429, message: "private" }, choices: [] }),
        { headers },
      ),
    ),
    (error) => error.status === 429 && !error.message.includes("private"),
  );

  const requests = [];
  const usages = [];
  const answers = [];
  const client = new OpenRouter(
    "key-one",
    {
      model: "example",
      preferences: "",
      keyId: "key-1",
      arm() {},
      status() {},
      frame: async () => "screen",
      observe: async () => "",
      act: async () => {},
      done: (text) => answers.push(text),
      error: assert.fail,
      onUsage: (usage, keyId) => usages.push([usage, keyId]),
      rotateKey: async (status) => {
        assert.equal(status, 402);
        return { key: "key-two", keyId: "key-2" };
      },
    },
    async (_url, init) => {
      requests.push(init.headers.Authorization);
      return requests.length === 1
        ? new Response(
            event({ error: { code: "402", message: "private" }, choices: [] }),
            { headers },
          )
        : new Response(
            delta({ content: "Done" }, "stop") +
              event({ choices: [], usage: { total_tokens: 3 } }) +
              "data: [DONE]\n\n",
            { headers },
          );
    },
  );
  await client.ask("Say done");
  assert.deepEqual(requests, ["Bearer key-one", "Bearer key-two"]);
  assert.deepEqual(usages, [
    [null, "key-1"],
    [{ total_tokens: 3 }, "key-2"],
  ]);
  assert.deepEqual(answers, ["Done"]);
});

test("secrets are never spoken, plain mentions still are", () => {
  for (const text of [
    "Your key is AQ.AbCdEfGh12345678",
    "password hunter2",
    "password Xk9!mQ2z",
    "token vck_1234567890",
    "ghp_1234567890abcdefghij",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart",
    "-----BEGIN PRIVATE KEY-----",
  ])
    assert.equal(shouldSpeak(text), false, text);
  assert.equal(shouldSpeak("password wrong hai"), true);
  assert.equal(shouldSpeak("token khatam hai"), true);
});

const ttsResponse = (text) => ({
  ok: true,
  json: async () => ({
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from(text).toString("base64"),
              },
            },
          ],
        },
      },
    ],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 5,
      totalTokenCount: 15,
    },
  }),
});

test("speakStream aggregates usage and bounds chunk concurrency to 3", async () => {
  const words = [
    "Alpha",
    "Bravo",
    "Charlie",
    "Delta",
    "Echo",
    "Foxtrot",
    "Golf",
  ];
  let running = 0,
    peak = 0;
  const fetchImpl = async (_url, init) => {
    const text = JSON.parse(init.body).contents[0].parts[0].text;
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 15));
    running--;
    return ttsResponse(text);
  };
  const order = [];
  const result = await speakStream(
    words.map((word) => word + " audit chunk.").join(" "),
    { key: "k", model: "tts-audit", fetchImpl },
    (chunk) => order.push(Buffer.from(chunk.pcmBase64, "base64").toString()),
  );
  assert.equal(result.ok, true);
  assert.ok(peak <= 3, "peak " + peak);
  assert.deepEqual(
    order,
    words.map((word) => word + " audit chunk."),
  );
  assert.deepEqual(result.usage, {
    promptTokenCount: 70,
    candidatesTokenCount: 35,
    totalTokenCount: 105,
  });
});

test("phrase cache is keyed by model and voice and capped", async () => {
  let fetches = 0;
  const fetchImpl = async (_url, init) => {
    fetches++;
    return ttsResponse(JSON.parse(init.body).contents[0].parts[0].text);
  };
  const speak = (text, model, voice) =>
    speakStream(text, { key: "k", model, voice, fetchImpl }, () => {});
  await speak("Cache audit phrase.", "model-a", "Kore");
  await speak("Cache audit phrase.", "model-a", "Kore");
  assert.equal(fetches, 1);
  await speak("Cache audit phrase.", "model-b", "Kore");
  await speak("Cache audit phrase.", "model-a", "Puck");
  assert.equal(fetches, 3);

  assert.ok(PHRASE_CACHE_MAX > 0);
  for (let i = 0; i < PHRASE_CACHE_MAX + 2; i++)
    await speak("Evict audit " + i + ".", "model-a", "Kore");
  const before = fetches;
  await speak("Evict audit 0.", "model-a", "Kore");
  assert.equal(fetches, before + 1, "oldest phrase was evicted");
  await speak("Evict audit " + (PHRASE_CACHE_MAX + 1) + ".", "model-a", "Kore");
  assert.equal(fetches, before + 1, "newest phrase stayed cached");
});

test("model catalog is finite and provider-aware", () => {
  assert.equal(
    contextSizeFor("gemini-4-live", {
      contextSizes: { "gemini-4-live": Infinity },
    }),
    131072,
  );
  assert.equal(contextSizeFor("google/gemini-3.8-live", {}, "gemini"), null);
  assert.equal(
    contextSizeFor("google/gemini-3.8-live", {}, "routerlive"),
    131072,
  );
  // Vercel offers google/gemini-4-neon too (app/ai.js), so its context
  // size shows instead of "unknown".
  assert.equal(contextSizeFor("google/gemini-4-neon", {}, "vercel"), 1048576);
  assert.equal(contextSizeFor("google/gemini-4-neon", {}, "google"), null);
  assert.equal(tpmLimitInfo({}, {}, "gemini-4-live", "openrouter"), null);
  assert.deepEqual(tpmLimitInfo({}, {}, "gemini-4-live", "gemini"), {
    limit: 65000,
    source: "free tier",
  });
});

test("gateway and DeepSeek model lists guard non-array data", async () => {
  const bad = async () => ({ ok: true, json: async () => ({ data: {} }) });
  await assert.rejects(gatewayModels(bad), /unavailable/);
  await assert.rejects(deepseekModels("k", bad), /unavailable/);
});

test("gemini wire guards response.done, bad arguments and non-audio parts", () => {
  const wire = router("sk-or-x", "google/gemini-3.8-live", "");
  assert.equal(wire.read({ type: "response.done" }).error, true);
  const calls = wire.read({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "c1",
          name: "desktop",
          status: "completed",
          arguments: "{not json",
        },
      ],
    },
  }).calls;
  assert.equal(calls[0].args, null);

  const direct = google("key", "gemini-4-live", "");
  const event = direct.read({
    serverContent: {
      modelTurn: {
        parts: [
          { inlineData: { mimeType: "image/png", data: "AA==" } },
          { inlineData: { mimeType: "audio/pcm;rate=24000", data: "BB==" } },
          { inlineData: { data: "CC==" } },
        ],
      },
    },
  });
  assert.deepEqual(event.audio, [{ pcm: "BB==", rate: 24000 }]);
  assert.equal(direct.read(null).error, true);
});

test("voice stop is wired through cancel and guarded in the bar", () => {
  const read = (name) =>
    fs.readFileSync(path.join(__dirname, "..", "app", name), "utf8");
  const main = read("main.js");
  assert.match(main, /ui\("speak-stop"\)/);
  assert.match(main, /exhaustedKeys = new Map\(\)/);
  const bar = read("bar.js");
  assert.match(bar, /speechGeneration/);
});
