// Continuous execution in Auto/Turbo: safe steps run back-to-back.
// Only Ask mode (or the person's own slow setting) adds a settle pause.
function stepDelayMs(reviewMode, slow = false) {
  if (slow) return 250;
  return reviewMode === "all" ? 55 : 0;
}
function openDelayMs(reviewMode) {
  return reviewMode === "all" ? 120 : 0;
}
module.exports = { stepDelayMs, openDelayMs };
