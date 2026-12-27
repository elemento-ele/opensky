// A bad timestamp from a provider reply or a restored state file must
// never crash token accounting: it falls back to now, and the usage is
// still recorded under a real day.
const test = require("node:test");
const assert = require("node:assert/strict");
const { dayKey, recordUsage, recordSwitch } = require("../app/token-usage");

test("dayKey falls back to today for an invalid date", () => {
  assert.equal(dayKey("not-a-date"), dayKey(new Date()));
  assert.equal(dayKey(new Date("junk")), dayKey(new Date()));
  assert.match(dayKey("2026-12-27T10:00:00"), /^2026-12-27$/);
});

test("recordUsage survives an invalid timestamp", () => {
  const state = recordUsage(null, {
    provider: "gemini",
    keyId: "k1",
    model: "m",
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    at: "not-a-date",
  });
  const days = Object.keys(state.days);
  assert.equal(days.length, 1);
  assert.match(days[0], /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(state.days[days[0]]["gemini:k1"].total, 15);
  assert.ok(Number.isFinite(Date.parse(state.usageEvents[0].at)));
});

test("recordSwitch survives an invalid timestamp", () => {
  const state = recordSwitch(null, {
    provider: "gemini",
    model: "m",
    from: "k1",
    to: "k2",
    at: "junk",
  });
  assert.ok(Number.isFinite(Date.parse(state.switches[0].at)));
  assert.ok(Number.isFinite(Date.parse(state.modelSince.at)));
});
