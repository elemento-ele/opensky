const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { workflow } = require("../app/workflows");
const { local } = require("../app/commands");
const { findLabel } = require("../app/controls/map");

function options(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wf-exact-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    guard: {
      signal: new AbortController().signal,
      read: async () => "1",
      map: async () => [],
      access: { run: async () => true },
    },
    run: async () => {},
  };
}

test("saved workflow steps are not silently clamped", async (t) => {
  const opts = options(t);
  // Live commands still clamp instead of failing.
  assert.equal(local("scroll down 4000").dy, 3000);
  assert.equal(local("record 99").seconds, 15);
  // A saved definition must mean exactly what was written.
  await assert.rejects(
    workflow('save workflow a ["scroll down 4000"]', opts),
    /Invalid scroll amount/,
  );
  await assert.rejects(
    workflow('save workflow b ["record 99"]', opts),
    /Invalid record length/,
  );
  assert.equal(
    await workflow('save workflow c ["scroll down 3000"]', opts),
    "Saved c",
  );
});

test("workflow labels match exactly, live labels keep whole-word fallback", () => {
  const items = [
    { name: "selected Preview", role: "tab" },
    { name: "gadha chor", role: "button" },
  ];
  assert.equal(findLabel(items, { label: "Preview", exact: true }), null);
  assert.equal(findLabel(items, { label: "gadha" }).name, "gadha chor");
  assert.equal(findLabel(items, { label: "gadha", exact: true }), null);
});
