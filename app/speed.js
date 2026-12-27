// Speed round: no artificial wait between model response and action.
// Auto/Turbo execute immediately; only Ask mode or the person's own
// slow setting keeps a visible pointer glide.
function pointerDelayMs(reviewMode, slow = false) {
  if (slow) return 720;
  return reviewMode === "all" ? 120 : 0;
}
// Settle checks poll fast instead of sleeping a fixed 100ms per round.
const settlePollMs = 40;
// Screenshot sent to the model: smaller edge + quality, ~30% fewer bytes
// than 1440/78, zoom detail stays high quality separately.
const frameEdge = 1280;
const frameQuality = 72;
// Simple work goes to the lite/local route, hard work to the strong model.
const simplePattern =
  /^(open|close|scroll|click|press|type|search|find|go to|switch|volume|mute|play|pause|next|previous|new tab|close tab|screenshot|label|copy|paste|select all|zoom|refresh|back|forward)\b/i;
const hardPattern =
  /\b(read all|read everything|summar|fix|debug|write|create|build|compare|research|plan|explain|translate|download and|install|fill|book|buy|order|message|reply|email)\b/i;
function routeTask(text = "") {
  const t = String(text).trim();
  if (!t) return "strong";
  if (hardPattern.test(t) || t.length > 140) return "strong";
  if (simplePattern.test(t)) return "lite";
  return "strong";
}
// Honest measured task timing: speech/text end -> first action -> done.
class TaskTimer {
  constructor(now = () => performance.now()) {
    this.now = now;
    this.reset();
  }
  reset() {
    this.startedAt = null;
    this.firstActionAt = null;
    this.last = null;
  }
  start() {
    this.startedAt = this.now();
    this.firstActionAt = null;
  }
  action() {
    if (this.startedAt == null) this.start();
    if (this.startedAt != null && this.firstActionAt == null)
      this.firstActionAt = this.now();
  }
  finish() {
    if (this.startedAt == null) return this.last;
    const doneAt = this.now();
    this.last = {
      totalMs: Math.round(doneAt - this.startedAt),
      firstActionMs:
        this.firstActionAt == null
          ? null
          : Math.round(this.firstActionAt - this.startedAt),
    };
    this.startedAt = null;
    this.firstActionAt = null;
    return this.last;
  }
}
module.exports = {
  pointerDelayMs,
  settlePollMs,
  frameEdge,
  frameQuality,
  routeTask,
  TaskTimer,
};
