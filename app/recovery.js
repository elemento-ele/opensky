// Auto/Turbo recovery: a moved target or a changing screen is a reason
// to look again with a different strategy, never to stop with a card.
// Miko's screenshot: the old 5-retry budget ran out in seconds on an
// animated screen and showed a blocking "Need one hint" OK card. Now
// recovery is time-based (at least 2 minutes of routes), each retry
// uses a different strategy, and exhaustion ends with a non-blocking
// note in the bar. Ask mode keeps its card. Stop/takeover and hard-stop
// risky approvals are untouched (NEVER list).
const { modeName } = require("./permission-mode");

const RECOVERABLE =
  /paused|target changed|screen (keeps )?changing|waiting for a new screen|click the window|display changed|pointer moved off target|no current screen|duplicate|taking a while|ask to continue|stale/i;
// An action that may already have been sent must never be repeated by
// recovery: it could pay, send or delete twice. These end the request
// (a non-blocking note in Auto/Turbo), they do not retry.
const UNCONFIRMED =
  /couldn[’']?t confirm|could not confirm|did not confirm|no second click|repeated|no visible effect/i;
const NEVER =
  /you took control|you took over|cancelled|another action is pending|password|credential/i;
// Time-based budget: keep trying different routes for at least this
// long before giving up. Attempt cap is only a runaway guard.
const RECOVERY_BUDGET_MS = 120_000;
const MAX_RECOVERIES = 60;

// Each retry must do something different, not repeat the same click.
const STRATEGIES = [
  {
    id: "settle",
    status: "Screen moving, retrying…",
    prompt:
      "Wait for the screen to settle, freeze the target from the last stable frame, then continue. Ignore video, animation, blinking cursors and clocks; they do not mean the target moved.",
  },
  {
    id: "active-window",
    status: "Screen moving, retrying…",
    prompt:
      "Shrink attention to the active window or pane only. Ignore everything outside it, including animated wallpaper and other windows, then continue.",
  },
  {
    id: "accessibility-ocr",
    status: "Screen moving, retrying…",
    prompt:
      "Use accessibility control names and OCR text instead of screenshot pixels to find the target, then continue.",
  },
  {
    id: "keyboard",
    status: "Screen moving, retrying…",
    prompt:
      "Use keyboard navigation instead of clicking: Tab, arrows, Enter, Escape, or the app shortcut for this goal, then continue.",
  },
  {
    id: "search-scroll-zoom",
    status: "Screen moving, retrying…",
    prompt:
      "Use in-app search, scroll to the target, or zoom out/in so the target is stable and visible, then continue.",
  },
];
const strategyFor = (attempt = 0) =>
  STRATEGIES[Math.abs(attempt) % STRATEGIES.length];

function isUnconfirmedPause(message) {
  return UNCONFIRMED.test(String(message?.message || message || ""));
}
function isRecoverablePause(message) {
  const text = String(message?.message || message || "");
  return RECOVERABLE.test(text) && !NEVER.test(text) && !UNCONFIRMED.test(text);
}
// A manual re-ask resets the recovery budget, even for the same goal.
// An internal recovery retry of that goal must not: it is the budget
// being spent. A different goal always starts a fresh budget.
function shouldResetRecovery({ clean, lastGoal, internal } = {}) {
  if (!clean) return false;
  return !internal || clean !== lastGoal;
}
function shouldAutoRecover(reviewMode, message, attempts = 0, elapsedMs = 0) {
  return (
    modeName(reviewMode) !== "ask" &&
    attempts < MAX_RECOVERIES &&
    elapsedMs < RECOVERY_BUDGET_MS &&
    isRecoverablePause(message)
  );
}
// Blocking cards (Paused / Need one hint / OK) may only show in Ask
// mode, or for takeover. In Auto/Turbo a recoverable problem recovers
// or ends as a non-blocking bar note — never a card.
function pauseCardAllowed(reviewMode, message) {
  if (modeName(reviewMode) === "ask") return true;
  // Unconfirmed actions do not recover, but Auto/Turbo still get no
  // blocking Paused card for them: a non-blocking note instead.
  return !isRecoverablePause(message) && !isUnconfirmedPause(message);
}
const stuckQuestion =
  "The screen keeps changing and I could not finish after several tries. What should I click or read next?";
// Non-blocking end note after every strategy is exhausted.
const failureNote = (message) =>
  isUnconfirmedPause(message)
    ? "Could not confirm the last action, so it was not repeated. " +
      "Check the screen before asking again. Last blocker: " +
      String(message?.message || message)
        .replace(/^Paused · /, "")
        .slice(0, 160)
    : "Could not finish: the screen kept changing and every route was tried (" +
      STRATEGIES.map((s) => s.id).join(", ") +
      "). Last blocker: " +
      String(message?.message || message || "screen kept changing")
        .replace(/^Paused · /, "")
        .slice(0, 160);
function recoveryPrompt(goal, attempt = 0) {
  const strategy = strategyFor(attempt);
  return (
    "Carry on with this request. Recovery strategy " +
    strategy.id +
    ": " +
    strategy.prompt +
    " Request: " +
    goal
  );
}

// Frame diff that ignores our own overlay and small animated regions.
// a/b are grayscale byte arrays (one byte per pixel), row-major.
// exclude: [{x,y,w,h}] rects in pixels (own bar/panel overlay).
// Returns the fraction of counted pixels that changed beyond `level`.
// A video corner or blinking caret stays under the settle threshold;
// a real target move changes a large share of the counted area.
function frameDiffRatio(
  a,
  b,
  { width, height, exclude = [], level = 28 } = {},
) {
  if (!a || !b || a.length !== b.length || !width || !height) return 1;
  const excluded = (x, y) =>
    exclude.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  let changed = 0,
    counted = 0;
  for (let i = 0; i < a.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (excluded(x, y)) continue;
    counted++;
    if (Math.abs(a[i] - b[i]) > level) changed++;
  }
  return counted ? changed / counted : 0;
}
// Settled = under 2% of counted pixels changed. Animated wallpaper,
// video corners, clocks and carets live under this; a moved window or
// new page does not.
const SETTLE_RATIO = 0.02;
const isSettled = (a, b, options) =>
  frameDiffRatio(a, b, options) < SETTLE_RATIO;

module.exports = {
  isRecoverablePause,
  isUnconfirmedPause,
  shouldResetRecovery,
  shouldAutoRecover,
  pauseCardAllowed,
  stuckQuestion,
  failureNote,
  recoveryPrompt,
  strategyFor,
  STRATEGIES,
  frameDiffRatio,
  isSettled,
  SETTLE_RATIO,
  MAX_RECOVERIES,
  RECOVERY_BUDGET_MS,
};
