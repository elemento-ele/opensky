// Scroll confirmation: pointer over the list first, then wheel, then
// prove the edge was reached before saying done. Pure logic, unit
// tested; the executor in main.js drives it with real captures.

// Hover step that must run before any wheel scroll: the pointer sits
// visibly over the target list/pane centre and settles, so the wheel
// lands in that list, not whatever was under the old pointer place.
function hoverStep(point, pane) {
  return {
    action: "move",
    x: point.x,
    y: point.y,
    pane: pane || "list",
    hover: true,
    settleMs: 120,
    effect: "none",
  };
}

// Guarantee order: a move/hover over the scroll point immediately
// before every wheel scroll step in a plan.
function withHoverFirst(steps) {
  const out = [];
  for (const step of steps || []) {
    if (step?.action === "scroll" && step.x != null && step.y != null) {
      const prev = out[out.length - 1];
      if (!(prev?.action === "move" && prev.x === step.x && prev.y === step.y))
        out.push(hoverStep(step, step.pane));
    }
    out.push(step);
  }
  return out;
}

// Edge proof from whatever signals are available. Any one strong
// signal confirms; weak/no signal means keep scrolling another route.
// - scrollPercent: accessibility scrollbar position 0..100
// - beforeHash/afterHash: content/frame hash around a scroll attempt
// - first/last item text stable across an attempt
// - newItems: read-all collector added lines on the last screen
function edgeState({
  direction = "down",
  scrollPercent,
  beforeHash,
  afterHash,
  beforeFirst,
  afterFirst,
  beforeLast,
  afterLast,
  newItems,
  unchangedAttempts = 0,
} = {}) {
  const bottom = direction !== "up" && direction !== "top";
  if (Number.isFinite(scrollPercent)) {
    if (bottom && scrollPercent >= 99)
      return { edge: true, reason: "scrollbar at bottom" };
    if (!bottom && scrollPercent <= 1)
      return { edge: true, reason: "scrollbar at top" };
  }
  const unchanged =
    beforeHash != null && afterHash != null && beforeHash === afterHash;
  const stableItem = bottom
    ? beforeLast != null && beforeLast === afterLast
    : beforeFirst != null && beforeFirst === afterFirst;
  if (unchanged && unchangedAttempts >= 2)
    return { edge: true, reason: "content unchanged after scroll" };
  if (unchanged && stableItem)
    return { edge: true, reason: "last item stable, content unchanged" };
  if (newItems === 0 && unchangedAttempts >= 2)
    return { edge: true, reason: "no new items after scroll" };
  return { edge: false, reason: "not at edge yet" };
}

// Routes to try, in order, until the edge is confirmed. Wheel with
// hover first; then page key; then Home/End; scrollbar drag last.
function edgeRoutes({ point, pane, edge }) {
  const bottom = edge !== "top";
  const dy = bottom ? 3000 : -3000;
  return [
    {
      route: "wheel",
      steps: withHoverFirst([
        { action: "scroll", ...point, dy, pane, effect: "none" },
      ]),
    },
    {
      route: "page-key",
      steps: [
        { action: "click", ...point, pane, effect: "none" },
        { action: "press", text: bottom ? "pagedown" : "pageup", effect: "none" },
      ],
    },
    {
      route: "home-end",
      steps: [
        { action: "press", text: bottom ? "ctrl+end" : "ctrl+home", effect: "none" },
      ],
    },
    {
      route: "scrollbar-drag",
      steps: [
        {
          action: "drag",
          x: Math.min(990, point.x + 320),
          y: bottom ? 200 : 800,
          x2: Math.min(990, point.x + 320),
          y2: bottom ? 800 : 200,
          pane,
          effect: "none",
        },
      ],
    },
  ];
}

function scrollStatus(pane, phase, count) {
  const name = pane || "list";
  if (phase === "bottom") return `Reached bottom of ${name}`;
  if (phase === "top") return `Reached top of ${name}`;
  if (phase === "unconfirmed")
    return `Scrolled ${name}, edge not confirmed`;
  const base = `Scrolling ${name}…`;
  return count != null ? `${base} ${count} items read` : base;
}

module.exports = { hoverStep, withHoverFirst, edgeState, edgeRoutes, scrollStatus };
