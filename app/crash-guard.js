// Crash guards: the app must never close by itself. A stray throw in
// main, a rejected promise nobody caught, a renderer/GPU crash or a
// helper process dying used to take the whole app down (bar window
// closed -> app.quit()). Now: log it, show last error in the panel
// footer, reload the renderer, keep running. Only the person's own
// quit (tray/menu/bar quit) closes the app.
const fs = require("node:fs");
const path = require("node:path");

function errorText(error) {
  const text =
    error && error.stack ? error.stack : String(error ?? "unknown error");
  return text.slice(0, 2000);
}

// Append one crash line to a local log, best effort only: logging
// must never crash the app it protects. Log is capped by trimming
// to the last ~64KB when it grows past ~256KB (low-RAM/disk PC).
function appendCrashLog(file, line) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line + "\n");
    const { size } = fs.statSync(file);
    if (size > 256 * 1024) {
      const tail = fs.readFileSync(file, "utf8").slice(-64 * 1024);
      fs.writeFileSync(file, tail.slice(tail.indexOf("\n") + 1));
    }
  } catch {}
}

// Install main-process guards. Returns a handle with the crash
// count; handlers keep the process alive where safe. A burst of
// identical errors is rate-limited in the log, never fatal.
function installCrashGuards({
  processRef = process,
  logFile = null,
  onError = () => {},
  now = () => Date.now(),
} = {}) {
  const state = { count: 0, lastAt: 0, lastText: "" };
  const handle = (kind) => (error) => {
    state.count++;
    const text = errorText(error);
    const at = now();
    const firstLine = text.split("\n")[0].slice(0, 160);
    try {
      onError(firstLine, kind);
    } catch {}
    // Same error spamming (e.g. a broken timer) logs once a minute.
    if (text === state.lastText && at - state.lastAt < 60_000) return;
    state.lastText = text;
    state.lastAt = at;
    if (logFile)
      appendCrashLog(
        logFile,
        `[${new Date(at).toISOString()}] ${kind}: ${text}`,
      );
    else console.error(kind, text);
  };
  processRef.on("uncaughtException", handle("uncaughtException"));
  processRef.on("unhandledRejection", handle("unhandledRejection"));
  return state;
}

// Renderer recovery decision: reload after a crash/OOM/GPU kill,
// with backoff so a crash loop cannot spin the CPU. Clean exit is
// the person's own close, never reload. After the budget, stop
// reloading and report instead of closing the app.
class RendererRecovery {
  constructor({ max = 5, windowMs = 60_000, now = () => Date.now() } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.attempts = [];
  }
  // Returns delay ms before reload, or null to give up reloading.
  plan(reason) {
    if (reason === "clean-exit") return null;
    const at = this.now();
    this.attempts = this.attempts.filter((t) => at - t < this.windowMs);
    if (this.attempts.length >= this.max) return null;
    this.attempts.push(at);
    return Math.min(250 * 2 ** (this.attempts.length - 1), 4000);
  }
}

// Helper child (whisper/llama/controls) restart decision: restart
// with backoff, give up after the budget, never take the app down.
function helperRestartDelay(attempt) {
  if (attempt >= 5) return null;
  return Math.min(500 * 2 ** attempt, 8000);
}

module.exports = {
  appendCrashLog,
  errorText,
  installCrashGuards,
  RendererRecovery,
  helperRestartDelay,
};
