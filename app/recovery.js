// Auto/Turbo recovery: a moved target is a reason to look again, not to
// stop and ask. Only takeover, hard stops and real ambiguity pause.
const { modeName } = require("./permission-mode");

const RECOVERABLE =
  /target changed|waiting for a new screen|click the window on the shared screen|display changed|pointer moved off target|that action had no visible effect|no current screen|couldn.t confirm this button/i;
const NEVER =
  /you took control|you took over|cancelled|another action is pending/i;

function isRecoverablePause(message) {
  const text = String(message?.message || message || "");
  return RECOVERABLE.test(text) && !NEVER.test(text);
}
function shouldAutoRecover(reviewMode, message, attempts = 0) {
  return (
    modeName(reviewMode) !== "ask" &&
    attempts < 3 &&
    isRecoverablePause(message)
  );
}
module.exports = { isRecoverablePause, shouldAutoRecover };
