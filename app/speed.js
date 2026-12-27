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
    const totalMs = Math.round(doneAt - this.startedAt);
    const firstActionMs =
      this.firstActionAt == null
        ? null
        : Math.round(this.firstActionAt - this.startedAt);
    this.last = {
      totalMs,
      firstActionMs,
      // Honest split: waiting for the model vs doing the work.
      modelWaitMs: firstActionMs,
      actionMs: firstActionMs == null ? totalMs : totalMs - firstActionMs,
    };
    this.startedAt = null;
    this.firstActionAt = null;
    return this.last;
  }
}
// Long single-line text pastes in one step instead of 15ms per character
// on Windows. Newlines stay on keys: a pasted line break can run a
// terminal command, so that route is never taken silently.
const pasteMinChars = 30;
function typingRoute(text = "") {
  const t = String(text);
  return t.length >= pasteMinChars && !/[\r\n]/.test(t) ? "paste" : "keys";
}
function typingMs(text = "", route = typingRoute(text)) {
  return route === "paste" ? 310 : [...String(text)].length * 15;
}
// Pick lite vs strong from the models actually available. Never invents
// a model: returns null when the wanted tier is not in the list.
function routeModel(text, models = []) {
  const ids = models
    .map((m) => (typeof m === "string" ? m : m?.id))
    .filter(Boolean);
  if (!ids.length) return null;
  const lite = ids.find((id) =>
    /(^|[-_ ])(lite|mini|nano|small)([-_ ]|$)/i.test(id),
  );
  const strong = ids.find(
    (id) => !/(^|[-_ ])(lite|mini|nano|small)([-_ ]|$)/i.test(id),
  );
  return routeTask(text) === "lite"
    ? (lite ?? strong ?? null)
    : (strong ?? lite ?? null);
}
// Tiny LRU for decoded frame regions: guard compares the same frame
// many times per click, decoding the full JPEG each time.
class FrameCache {
  constructor(max = 6) {
    this.max = max;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }
  get(key, make) {
    if (this.map.has(key)) {
      this.hits++;
      const value = this.map.get(key);
      this.map.delete(key);
      this.map.set(key, value);
      return value;
    }
    this.misses++;
    const value = make();
    this.map.set(key, value);
    while (this.map.size > this.max)
      this.map.delete(this.map.keys().next().value);
    return value;
  }
}
// Live frames: fast while working, slow when idle, unchanged skipped by caller.
function liveFrameMs(busy) {
  return busy ? 150 : 600;
}
// Whole-task plans done locally in one go: zero model rounds for the
// steps, one verify look at the end only when the plan says so.
function planTask(text = "") {
  const t = String(text)
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "");
  let m = /^join (?:the )?(.+?) (?:vc|voice(?: channel)?)$/.exec(t);
  if (m)
    return {
      name: "join-vc",
      verify: true,
      steps: [
        { action: "open", text: "discord" },
        { action: "wait", seconds: 1 },
        { action: "press", text: "primary+k" },
        { action: "type", text: m[1] },
      ],
    };
  // Discord first: the web pattern below also matches
  // "search cats in discord" and would send it to Google. Every
  // phrasing that names Discord as the place searches Discord:
  // "google cats in discord", "search cats inside discord",
  // "search in discord for cats", "search discord for cats".
  const discordPlan = (rawQuery) => ({
    // "for" is filler: "search for cats in discord" -> "cats".
    name: "discord-search",
    verify: true,
    steps: [
      { action: "open", text: "discord" },
      { action: "wait", seconds: 1 },
      { action: "press", text: "primary+k" },
      { action: "type", text: rawQuery.replace(/^for\s+/, "") },
    ],
  });
  m =
    /^(?:search|google) (.+?) (?:in|on|inside) discord$/.exec(t) ||
    /^search (?:in|on|inside) discord (?:for )?(.+)$/.exec(t) ||
    /^search discord for (.+)$/.exec(t);
  if (m) return discordPlan(m[1]);
  // YouTube search, English + Hinglish.
  m =
    /^(?:search|find) (.+?) (?:on|in) youtube$/.exec(t) ||
    /^youtube (?:par|pe|mein|me) (.+?) (?:search|chalao|lagao)(?: karo)?$/.exec(
      t,
    ) ||
    /^(?:search|find) (?:on|in) youtube (?:for )?(.+)$/.exec(t);
  if (m)
    return {
      name: "youtube-search",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        {
          action: "type",
          text: "youtube.com/results?search_query=" + encodeURIComponent(m[1]),
        },
        { action: "press", text: "enter" },
      ],
    };
  m = /^(?:search|google) (.+?)(?: on google)?$/.exec(t);
  // "search the weather" is a plain web search; only a place phrase
  // ("search in youtube ...") stays with the model, never Google.
  if (m && m[1] !== "discord" && !/^(?:in|inside)\b/.test(m[1]))
    return {
      name: "web-search",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        {
          action: "type",
          text:
            "google.com/search?q=" +
            encodeURIComponent(m[1].replace(/^for\s+/, "")),
        },
        { action: "press", text: "enter" },
      ],
    };
  m = /^(?:play|lagao|chalao) (.+?)(?: song| gana)?$/.exec(t);
  if (m)
    return {
      name: "play-song",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        {
          action: "type",
          text:
            "youtube.com/results?search_query=" +
            encodeURIComponent(m[1] + " song"),
        },
        { action: "press", text: "enter" },
      ],
    };
  // Files: downloads/documents folder, English + Hinglish.
  m =
    /^(?:open|kholo) (downloads|documents|desktop)(?: folder)?$/.exec(t) ||
    /^(downloads|documents|desktop)(?: folder)? (?:kholo|open karo)$/.exec(t);
  if (m)
    return {
      name: "open-folder",
      verify: false,
      steps: [{ action: "open", text: m[1] }],
    };
  // Hinglish verb-last open: "discord kholo", "chrome kholo".
  m = /^([a-z0-9][a-z0-9 -]*?) (?:kholo|khol do|open karo)$/.exec(t);
  if (m && !/\b(search|scroll|click)\b/.test(m[1]))
    return {
      name: "open-app",
      verify: false,
      steps: [{ action: "open", text: m[1].trim() }],
    };
  // Browsing fast: known sites + direct paths, one local batch,
  // address bar straight to the page, zero model rounds.
  const sites = {
    youtube: "youtube.com",
    gmail: "mail.google.com",
    github: "github.com",
    "whatsapp web": "web.whatsapp.com",
    instagram: "instagram.com",
    twitter: "x.com",
    x: "x.com",
    chatgpt: "chatgpt.com",
    google: "google.com",
  };
  m = /^(?:open|kholo|go to) (.+?)(?: kholo)?$/.exec(t);
  if (m && sites[m[1].trim()])
    return {
      name: "open-site",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        { action: "type", text: sites[m[1].trim()] },
        { action: "press", text: "enter" },
      ],
    };
  m = /^(?:open|go to) ([a-z0-9-]+\.(?:com|in|io|net|org)(?:\/[^\s]*)?)$/.exec(
    t,
  );
  if (m)
    return {
      name: "open-site",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        { action: "type", text: m[1] },
        { action: "press", text: "enter" },
      ],
    };
  m = /^open ([a-z0-9-]+\.(?:com|in|io|net|org))$/.exec(t);
  if (m)
    return {
      name: "open-site",
      verify: false,
      steps: [
        { action: "open", text: "browser" },
        { action: "press", text: "primary+l" },
        { action: "type", text: m[1] },
        { action: "press", text: "enter" },
      ],
    };
  return null;
}
// Learned button/channel locations: click from memory, verify once.
class LocationCache {
  constructor(max = 64) {
    this.max = max;
    this.map = new Map();
  }
  learn(label, point) {
    if (!label || !point) return;
    this.map.delete(label.toLowerCase());
    this.map.set(label.toLowerCase(), point);
    while (this.map.size > this.max)
      this.map.delete(this.map.keys().next().value);
  }
  recall(label) {
    return this.map.get(String(label).toLowerCase()) || null;
  }
}
module.exports = {
  planTask,
  LocationCache,
  typingRoute,
  typingMs,
  pasteMinChars,
  routeModel,
  FrameCache,
  liveFrameMs,
  pointerDelayMs,
  settlePollMs,
  frameEdge,
  frameQuality,
  routeTask,
  TaskTimer,
};
