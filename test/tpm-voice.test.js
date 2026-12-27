const test = require("node:test");
const assert = require("node:assert/strict");
const { recordUsage, tpmFor, tpmLimitFor } = require("../app/token-usage");
const { shouldSpeak, speakText } = require("../app/gemini-voice");

const at = (iso) => new Date(iso);
const base = {
  provider: "google",
  keyId: "key-1",
  model: "gemini-2.5-flash",
};

test("recordUsage appends a usage event only when the total is known", () => {
  let state = recordUsage(null, {
    ...base,
    usage: { promptTokenCount: 100, candidatesTokenCount: 20 },
    at: at("2026-12-27T10:00:00.000Z"),
  });
  assert.deepEqual(state.usageEvents, [
    {
      at: "2026-12-27T10:00:00.000Z",
      provider: "google",
      keyId: "key-1",
      model: "gemini-2.5-flash",
      total: 120,
    },
  ]);

  // Unknown usage, and input with no output or total, add no event.
  state = recordUsage(state, {
    ...base,
    usage: null,
    at: at("2026-12-27T10:00:10.000Z"),
  });
  state = recordUsage(state, {
    ...base,
    usage: { promptTokenCount: 50 },
    at: at("2026-12-27T10:00:20.000Z"),
  });
  assert.equal(state.usageEvents.length, 1);
});

test("tpmFor sums the rolling last 60 seconds for the exact combo only", () => {
  let state = null;
  const add = (over, total, iso) => {
    state = recordUsage(state, {
      ...base,
      ...over,
      usage: { totalTokenCount: total },
      at: at(iso),
    });
  };
  add({}, 100, "2026-12-27T10:00:00.000Z"); // exactly at - 60s: outside
  add({}, 200, "2026-12-27T10:00:01.000Z"); // inside
  add({}, 300, "2026-12-27T10:01:00.000Z"); // exactly at: inside
  add({}, 400, "2026-12-27T10:01:01.000Z"); // after at: outside
  add({ keyId: "key-2" }, 1000, "2026-12-27T10:00:30.000Z");
  add({ model: "gemini-2.5-pro" }, 2000, "2026-12-27T10:00:30.000Z");
  add({ provider: "openai" }, 4000, "2026-12-27T10:00:30.000Z");

  assert.deepEqual(
    tpmFor(state, { ...base, at: at("2026-12-27T10:01:00.000Z") }),
    { tpm: 500, known: true, events: 2 },
  );
  // Known before, nothing in this later window: a real 0, not unknown.
  assert.deepEqual(
    tpmFor(state, { ...base, at: at("2026-12-27T10:05:00.000Z") }),
    { tpm: 0, known: true, events: 0 },
  );
});

test("tpmFor is unknown (null) with no known event for that combo", () => {
  assert.deepEqual(tpmFor(null, { ...base, at: at("2026-12-27T10:01:00Z") }), {
    tpm: null,
    known: false,
    events: 0,
  });
  const state = recordUsage(null, {
    ...base,
    keyId: "key-2",
    usage: { totalTokenCount: 10 },
    at: at("2026-12-27T10:00:00.000Z"),
  });
  // Another key being known does not make this key known.
  assert.deepEqual(
    tpmFor(state, { ...base, at: at("2026-12-27T10:00:30.000Z") }),
    { tpm: null, known: false, events: 0 },
  );
  // Requests with unknown usage never make TPM known.
  const unknown = recordUsage(null, {
    ...base,
    usage: null,
    at: at("2026-12-27T10:00:00.000Z"),
  });
  assert.equal(
    tpmFor(unknown, { ...base, at: at("2026-12-27T10:00:30.000Z") }).tpm,
    null,
  );
});

test("usage events prune after one day and cap at 5000", () => {
  let state = recordUsage(null, {
    ...base,
    usage: { totalTokenCount: 10 },
    at: at("2026-12-26T10:00:00.000Z"),
  });
  state = recordUsage(state, {
    ...base,
    usage: { totalTokenCount: 20 },
    at: at("2026-12-27T10:00:01.000Z"),
  });
  assert.deepEqual(
    state.usageEvents.map((event) => event.total),
    [20],
  );

  const many = {
    usageEvents: Array.from({ length: 5000 }, (_, i) => ({
      at: "2026-12-27T10:00:00.000Z",
      provider: "google",
      keyId: "key-1",
      model: "gemini-2.5-flash",
      total: i,
    })),
  };
  const capped = recordUsage(many, {
    ...base,
    usage: { totalTokenCount: 9999 },
    at: at("2026-12-27T10:00:30.000Z"),
  });
  assert.equal(capped.usageEvents.length, 5000);
  assert.equal(capped.usageEvents[0].total, 1);
  assert.equal(capped.usageEvents.at(-1).total, 9999);
});

test("tpmLimitFor prefers the key limit, then the model limit", () => {
  const config = { tpmLimits: { "gemini-2.5-flash": 250000 } };
  assert.equal(
    tpmLimitFor({ tpmLimit: 1000 }, config, "gemini-2.5-flash"),
    1000,
  );
  assert.equal(tpmLimitFor({}, config, "gemini-2.5-flash"), 250000);
  assert.equal(tpmLimitFor(null, config, "other-model"), null);
  assert.equal(tpmLimitFor({ tpmLimit: 0 }, null, "gemini-2.5-flash"), null);
  assert.equal(
    tpmLimitFor({ tpmLimit: -5 }, config, "gemini-2.5-flash"),
    250000,
  );
  assert.equal(tpmLimitFor({ tpmLimit: "1000" }, { tpmLimits: {} }, "m"), null);
  assert.equal(tpmLimitFor(null, null, "m"), null);
});

test("shouldSpeak allows gali and plain replies, blocks secrets", () => {
  assert.equal(shouldSpeak("Abe saale, kaam ho gaya, ab so ja."), true);
  assert.equal(shouldSpeak("Password wrong hai, token khatam ho gaya."), true);
  assert.equal(shouldSpeak("Done. Server is up."), true);
  assert.equal(shouldSpeak(""), false);
  assert.equal(shouldSpeak("   "), false);
  assert.equal(shouldSpeak(null), false);
  assert.equal(shouldSpeak("x".repeat(500)), true);
  assert.equal(shouldSpeak("x".repeat(501)), false);

  assert.equal(shouldSpeak("key is sk-abc123456789"), false);
  assert.equal(shouldSpeak("use AIzaSyD1234567890abcd"), false);
  assert.equal(shouldSpeak("password: hunter2"), false);
  assert.equal(shouldSpeak("your otp is 123456"), false);
  assert.equal(shouldSpeak("token=abc123secret"), false);
});

test("shouldSpeak is off only when enabled is exactly false", () => {
  assert.equal(shouldSpeak("Done.", { enabled: false }), false);
  assert.equal(shouldSpeak("Done.", { enabled: true }), true);
  assert.equal(shouldSpeak("Done.", {}), true);
  assert.equal(shouldSpeak("Done."), true);
});

test("speakText posts to Gemini TTS and parses audio and usage", async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/L16;codec=pcm;rate=24000",
                    data: "AAEC",
                  },
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 5, totalTokenCount: 25 },
      }),
    };
  };

  const result = await speakText("Kaam ho gaya.", {
    key: "test-key",
    fetchImpl,
  });
  assert.deepEqual(result, {
    ok: true,
    pcmBase64: "AAEC",
    mimeType: "audio/L16;codec=pcm;rate=24000",
    usage: { promptTokenCount: 5, totalTokenCount: 25 },
  });
  assert.equal(
    seen.url,
    "https://generativelanguage.googleapis.com/v1beta/models/" +
      "gemini-2.5-flash-preview-tts:generateContent",
  );
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["x-goog-api-key"], "test-key");
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.contents, [{ parts: [{ text: "Kaam ho gaya." }] }]);
  assert.deepEqual(body.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(
    body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig
      .voiceName,
    "Kore",
  );
});

test("speakText honours a custom model and voice", async () => {
  let seen = null;
  const result = await speakText("Hi.", {
    key: "test-key",
    model: "gemini-2.5-pro-preview-tts",
    voice: "Puck",
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            { content: { parts: [{ inlineData: { data: "AA==" } }] } },
          ],
        }),
      };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mimeType, null);
  assert.equal(result.usage, null);
  assert.ok(seen.url.includes("/models/gemini-2.5-pro-preview-tts:"));
  assert.equal(
    JSON.parse(seen.init.body).generationConfig.speechConfig.voiceConfig
      .prebuiltVoiceConfig.voiceName,
    "Puck",
  );
});

test("speakText never throws: no key, HTTP failure, network failure", async () => {
  assert.deepEqual(await speakText("Hi.", {}), {
    ok: false,
    error: "Gemini API key missing",
  });
  assert.equal((await speakText("Hi.", { key: "" })).ok, false);
  // Secrets are refused before any request is made.
  let called = false;
  const refused = await speakText("password: hunter2", {
    key: "test-key",
    fetchImpl: async () => {
      called = true;
    },
  });
  assert.equal(refused.ok, false);
  assert.equal(called, false);

  const http = await speakText("Hi.", {
    key: "test-key",
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: "quota exceeded" } }),
    }),
  });
  assert.equal(http.ok, false);
  assert.match(http.error, /429/);
  assert.match(http.error, /quota exceeded/);
  assert.ok(!http.error.includes("test-key"));

  const network = await speakText("Hi.", {
    key: "test-key",
    fetchImpl: async () => {
      throw Error("socket hang up");
    },
  });
  assert.deepEqual(network, { ok: false, error: "socket hang up" });

  const noAudio = await speakText("Hi.", {
    key: "test-key",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [] } }] }),
    }),
  });
  assert.equal(noAudio.ok, false);
});
