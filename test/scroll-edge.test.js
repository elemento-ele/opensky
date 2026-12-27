const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hoverStep,
  withHoverFirst,
  edgeState,
  edgeRoutes,
  scrollStatus,
} = require("../app/scroll-edge");
const {
  parseScrollCommand,
  scrollRoutes,
  ReadCollector,
} = require("../app/autonomous");

test("pointer moves over the list before wheel, order asserted", () => {
  const steps = withHoverFirst([
    { action: "scroll", x: 560, y: 500, dy: 600, pane: "messages" },
  ]);
  assert.equal(steps[0].action, "move");
  assert.equal(steps[0].hover, true);
  assert.equal(steps[0].settleMs, 120);
  assert.deepEqual([steps[0].x, steps[0].y], [560, 500]);
  assert.equal(steps[1].action, "scroll");
  // Discord wheel route already hovers the pane centre first.
  const wheel = scrollRoutes({ app: "discord", pane: "channels", dy: 600 })[0];
  assert.equal(wheel.steps[0].action, "move");
  assert.deepEqual([wheel.steps[0].x, wheel.steps[0].y], [190, 500]);
  assert.equal(wheel.steps[1].action, "scroll");
  assert.equal(hoverStep({ x: 905, y: 500 }, "members").pane, "members");
});

test("edge detection: scrollbar percent and content unchanged", () => {
  assert.equal(
    edgeState({ direction: "down", scrollPercent: 100 }).edge,
    true,
  );
  assert.equal(edgeState({ direction: "up", scrollPercent: 0 }).edge, true);
  assert.equal(
    edgeState({ direction: "down", scrollPercent: 62 }).edge,
    false,
  );
  assert.equal(
    edgeState({
      direction: "down",
      beforeHash: 7,
      afterHash: 7,
      unchangedAttempts: 2,
    }).edge,
    true,
  );
  assert.equal(
    edgeState({
      direction: "down",
      beforeHash: 7,
      afterHash: 7,
      beforeLast: "last msg",
      afterLast: "last msg",
      unchangedAttempts: 1,
    }).edge,
    true,
  );
});

test("not edge continues with next route", () => {
  const state = edgeState({
    direction: "down",
    beforeHash: 7,
    afterHash: 9,
    unchangedAttempts: 0,
  });
  assert.equal(state.edge, false);
  const routes = edgeRoutes({
    point: { x: 560, y: 500 },
    pane: "messages",
    edge: "bottom",
  });
  assert.deepEqual(
    routes.map((r) => r.route),
    ["wheel", "page-key", "home-end", "scrollbar-drag"],
  );
  assert.equal(routes[0].steps[0].action, "move"); // hover first
  assert.equal(routes[2].steps[0].text, "ctrl+end");
});

test("scroll to bottom/top parses with edge to confirm", () => {
  const bottom = parseScrollCommand("scroll discord messages to bottom");
  assert.equal(bottom.edge, "bottom");
  assert.equal(bottom.pane, "messages");
  const top = parseScrollCommand("scroll the channel list to top");
  assert.equal(top.edge, "top");
  assert.equal(parseScrollCommand("scroll discord messages down").edge, undefined);
});

test("read-all ends only at confirmed edge", () => {
  const read = new ReadCollector();
  read.add("a\nb");
  read.add("b");
  read.add("b");
  assert.equal(read.done, false); // stalled scroll is not the end
  read.confirmEdge("content unchanged after scroll");
  assert.equal(read.done, true);
  assert.equal(read.count, 2);
});

test("scroll status text", () => {
  assert.equal(scrollStatus("messages", "scrolling"), "Scrolling messages…");
  assert.equal(
    scrollStatus("messages", "scrolling", 42),
    "Scrolling messages… 42 items read",
  );
  assert.equal(scrollStatus("channels", "bottom"), "Reached bottom of channels");
  assert.equal(scrollStatus("channels", "top"), "Reached top of channels");
});
