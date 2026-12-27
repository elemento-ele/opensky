// Auto/Turbo recovery: a moved target is a reason to look again, not to
// stop and ask. Every "Paused" path is recoverable in Auto/Turbo except
// the person taking control, cancelling, or another action pending.
// Round 2 missed: voice requests with no request.text, the needsFocus
// branch running before recovery, and Gemini/chat "Paused. Ask to
// continue." / repeated / taking-a-while messages not matching.
const { modeName } = require("./permission-mode");

const RECOVERABLE =
  /paused|target changed|waiting for a new screen|click the window|display changed|pointer moved off target|no visible effect|no current screen|confirm this button|duplicate|taking a while|ask to continue|repeated action/i;
const NEVER =
  /you took control|you took over|cancelled|another action is pending|password|credential/i;
const MAX_RECOVERIES = 5;

function isRecoverablePause(message) {
  const text = String(message?.message || message || "");
  return RECOVERABLE.test(text) && !NEVER.test(text);
}
function shouldAutoRecover(reviewMode, message, attempts = 0) {
  return (
    modeName(reviewMode) !== "ask" &&
    attempts < MAX_RECOVERIES &&
    isRecoverablePause(message)
  );
}
// The generic Paused card may only show in Ask mode, or for takeover.
// In Auto/Turbo a recoverable pause must recover or, when retries are
// exhausted, ask one clear question instead.
function pauseCardAllowed(reviewMode, message) {
  if (modeName(reviewMode) === "ask") return true;
  return !isRecoverablePause(message);
}
const stuckQuestion =
  "The screen keeps changing and I could not finish after several tries. What should I click or read next?";
module.exports = {
  isRecoverablePause,
  shouldAutoRecover,
  pauseCardAllowed,
  stuckQuestion,
  MAX_RECOVERIES,
};
