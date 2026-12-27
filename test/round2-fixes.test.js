const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldAutoRecover, isRecoverablePause } = require("../app/recovery");
const { snapClick, verifyClick } = require("../app/controls/guard");
const { gridPoint } = require("../app/pointer");
const { google, router } = require("../app/gemini-wire");
const { speechChunks, speakStream } = require("../app/gemini-voice");
const {
  catalogFor,
  contextSizeFor,
  tpmLimitInfo,
} = require("../app/model-catalog");
const { contextState } = require("../app/token-usage");

test("Auto/Turbo recover target-changed, Ask and takeover do not", () => {
  const msg = "Paused · The target changed. Ask again.";
  assert.equal(shouldAutoRecover("matters", msg, 0), true);
  assert.equal(shouldAutoRecover("never", msg, 2), true);
  assert.equal(shouldAutoRecover("matters", msg, 5, 1000), true); // time-based budget, not 5 tries
  // minimum routes: slow replies do not burn budget in few tries
  assert.equal(shouldAutoRecover("matters", msg, 5, 120000), true);
  assert.equal(shouldAutoRecover("matters", msg, 8, 120000), false);
  assert.equal(shouldAutoRecover("all", msg, 0), false);
  assert.equal(
    shouldAutoRecover("never", "Paused · You took control", 0),
    false,
  );
  assert.equal(isRecoverablePause("Display changed. Ask again."), true);
});

const item = (name, left, top, w = 80, h = 40) => ({
  name,
  role: "button",
  left,
  top,
  w,
  h,
  x: Math.round(left + w / 2),
  y: Math.round(top + h / 2),
  target: { window: "w", control: { id: name } },
});

test("click snaps to control under point and to clear nearest miss", () => {
  const items = [item("Save", 100, 100), item("Cancel", 300, 100)];
  const under = snapClick({ action: "click", x: 120, y: 110 }, items);
  assert.deepEqual([under.step.x, under.step.y], [120, 110]);
  const near = snapClick({ action: "click", x: 195, y: 125 }, items);
  assert.equal(near.item.name, "Save");
  const far = snapClick({ action: "click", x: 600, y: 600 }, items);
  assert.equal(far.item, null);
  assert.equal(
    verifyClick({ action: "click", x: 0, y: 0, text: "Cancel" }, items).step.x,
    340,
  );
});

test("gridPoint maps 0-1000 to physical pixels at DPI scales and offsets", () => {
  // 1920x1080 logical at 100/125/150% => physical bounds, second monitor offset.
  for (const [scale, width, height] of [
    [1, 1920, 1080],
    [1.25, 2400, 1350],
    [1.5, 2880, 1620],
  ]) {
    const bounds = { x: -width, y: 0, width, height };
    assert.deepEqual(gridPoint(bounds, { x: 0, y: 0 }), { x: -width, y: 0 });
    assert.deepEqual(gridPoint(bounds, { x: 500, y: 500 }), {
      x: -width / 2,
      y: height / 2,
    });
    assert.deepEqual(gridPoint(bounds, { x: 1000, y: 1000 }), {
      x: -1,
      y: height - 1,
    });
    void scale;
  }
});

test("Gemini Live wire streams native audio chunks", () => {
  const wire = google("key", "gemini-4-live", "");
  const event = wire.read({
    serverContent: {
      modelTurn: {
        parts: [
          { inlineData: { mimeType: "audio/pcm;rate=24000", data: "AA==" } },
          { text: "Done" },
        ],
      },
      outputTranscription: { text: "Done" },
    },
  });
  assert.deepEqual(event.audio, [{ pcm: "AA==", rate: 24000 }]);
  const r = router("sk-or-x", "google/gemini-3.8-live", "");
  assert.deepEqual(
    r.read({ type: "response.output_audio.delta", delta: "BB==" }).audio,
    [{ pcm: "BB==", rate: 24000 }],
  );
});

test("TTS streams sentence chunks in order, first chunk first", async () => {
  assert.deepEqual(speechChunks("Done. Working on it now!"), [
    "Done.",
    "Working on it now!",
  ]);
  const order = [];
  const fetchImpl = async (_url, init) => {
    const text = JSON.parse(init.body).contents[0].parts[0].text;
    if (text.startsWith("Second")) await new Promise((r) => setTimeout(r, 30));
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { inlineData: { data: Buffer.from(text).toString("base64") } },
              ],
            },
          },
        ],
      }),
    };
  };
  const result = await speakStream(
    "First chunk here. Second chunk follows.",
    { key: "k", fetchImpl },
    (chunk) => order.push(Buffer.from(chunk.pcmBase64, "base64").toString()),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(order, ["First chunk here.", "Second chunk follows."]);
  assert.equal(typeof result.firstAudioMs, "number");
});

test("catalog: context, TPM free/paid label, user override wins", () => {
  assert.equal(catalogFor("gemini-4-live").context, 131072);
  assert.equal(contextSizeFor("gemini-4-neon", {}), 1048576);
  assert.deepEqual(tpmLimitInfo({}, {}, "gemini-4-live"), {
    limit: 65000,
    source: "free tier",
  });
  assert.deepEqual(tpmLimitInfo({}, { geminiTier: "paid" }, "gemini-4-live"), {
    limit: 250000,
    source: "paid tier",
  });
  assert.deepEqual(
    tpmLimitInfo({ tpmLimit: 1234 }, { geminiTier: "paid" }, "gemini-4-live"),
    { limit: 1234, source: "yours" },
  );
  assert.equal(tpmLimitInfo({}, {}, "unknown-model"), null);
  const ctx = contextState(131072, 31072);
  assert.equal(ctx.left, 100000);
  assert.equal(ctx.percentLeft, 76);
});
