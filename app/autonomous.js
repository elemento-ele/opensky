// Autonomous full-task behaviour: a short command means the whole job,
// not one literal step. "Read this" in Discord means scroll the message
// pane, collect every screen, dedupe, and summarise — never "I am not
// able to scroll in Discord". Pure logic, unit-tested; the executor and
// the model prompts both use it.

// Pane points on the 0–1000 grid. Discord layout: server rail far left,
// channel list, message list centre, member list right. Other apps use
// the centre pane unless a side list is named.
const PANES = {
  discord: {
    messages: { x: 560, y: 500 },
    message: { x: 560, y: 500 },
    chat: { x: 560, y: 500 },
    channels: { x: 190, y: 500 },
    channel: { x: 190, y: 500 },
    members: { x: 905, y: 500 },
    member: { x: 905, y: 500 },
    servers: { x: 42, y: 500 },
    server: { x: 42, y: 500 },
    threads: { x: 760, y: 500 },
    thread: { x: 760, y: 500 },
    search: { x: 700, y: 300 },
  },
  generic: {
    messages: { x: 500, y: 500 },
    message: { x: 500, y: 500 },
    chat: { x: 500, y: 500 },
    channels: { x: 200, y: 500 },
    channel: { x: 200, y: 500 },
    members: { x: 880, y: 500 },
    member: { x: 880, y: 500 },
    servers: { x: 80, y: 500 },
    server: { x: 80, y: 500 },
    threads: { x: 720, y: 500 },
    thread: { x: 720, y: 500 },
    search: { x: 500, y: 350 },
    list: { x: 300, y: 500 },
    sidebar: { x: 180, y: 500 },
    main: { x: 550, y: 500 },
    page: { x: 500, y: 500 },
  },
};

function panePoint(app, pane) {
  const table = PANES[String(app || "").toLowerCase()] || PANES.generic;
  const point = table[String(pane || "messages").toLowerCase()];
  return point ? { ...point } : { x: 500, y: 500 };
}

// Ordered scroll routes. Wheel at the pane first; if the screen does not
// move, keys; then arrows; then scrollbar drag; then accessibility
// scroll; zoom out last. A route failing means try the next, never
// "not able to scroll".
function scrollRoutes({ app, pane, dy = 600 } = {}) {
  const point = panePoint(app, pane);
  const down = dy >= 0;
  const amount = Math.min(3000, Math.max(120, Math.abs(dy) || 600));
  return [
    {
      route: "wheel",
      steps: [
        { action: "move", ...point, effect: "none" },
        {
          action: "scroll",
          ...point,
          dy: down ? amount : -amount,
          effect: "none",
        },
      ],
    },
    {
      route: "page-key",
      steps: [
        { action: "click", ...point, effect: "none" },
        { action: "press", text: down ? "pagedown" : "pageup", effect: "none" },
      ],
    },
    {
      route: "arrow-key",
      steps: [
        { action: "press", text: down ? "down" : "up", effect: "none" },
        { action: "press", text: down ? "down" : "up", effect: "none" },
        { action: "press", text: down ? "down" : "up", effect: "none" },
      ],
    },
    {
      route: "scrollbar-drag",
      steps: [
        {
          action: "drag",
          x: Math.min(990, point.x + 320),
          y: down ? 350 : 650,
          x2: Math.min(990, point.x + 320),
          y2: down ? 650 : 350,
          effect: "none",
        },
      ],
    },
    {
      route: "accessibility",
      steps: [
        {
          action: "press",
          text: down ? "ctrl+end" : "ctrl+home",
          effect: "none",
        },
      ],
    },
    {
      route: "zoom-out",
      steps: [
        { action: "press", text: "primary+-", effect: "none" },
        {
          action: "scroll",
          ...point,
          dy: down ? amount : -amount,
          effect: "none",
        },
      ],
    },
  ];
}

// Next route after failures, or null only when every route was tried.
function nextScrollRoute(options, tried = []) {
  return scrollRoutes(options).find((r) => !tried.includes(r.route)) || null;
}

const clean = (text) =>
  String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");

// Local scroll commands with a pane: "scroll discord messages down",
// "scroll the channel list", "scroll down in discord", "scroll to bottom".
function parseScrollCommand(input) {
  const text = clean(input);
  const paneNames =
    "messages?|chat|channels?|members?|servers?|threads?|search|list|sidebar|main|page";
  let m = new RegExp(
    `^scroll (?:the )?(?:(discord) )?(?:(${paneNames})(?: list| pane)? )?(up|down)?$`,
  ).exec(text);
  if (!m)
    m = new RegExp(
      `^scroll (up|down)(?: in (?:the )?(?:(discord) )?(${paneNames})(?: list| pane)?)?$`,
    ).exec(text) && [
      null,
      /discord/.test(text) ? "discord" : undefined,
      new RegExp(`(${paneNames})`).exec(text)?.[1],
      /^scroll (up|down)/.exec(text)[1],
    ];
  if (!m) return null;
  // Plain "scroll down" keeps pointer behaviour; pane point only when
  // a pane or app is named.
  if (!m[1] && !m[2]) return null;
  const app = m[1] || (/\bdiscord\b/.test(text) ? "discord" : undefined);
  const pane = (m[2] || "messages").replace(/s$/, (s) =>
    ["messages", "channels", "members", "servers", "threads"].includes(m[2])
      ? s
      : "",
  );
  const dy = m[3] === "up" ? -600 : 600;
  return {
    action: "scroll",
    ...panePoint(app, m[2] || "messages"),
    dy,
    pane: m[2] || "messages",
    app,
  };
}

// Expand a short command into the full goal. The model gets this plan
// with the request, so "read this" never stops at one screen.
function expandGoal(input) {
  const text = clean(input);
  const app = /\bdiscord\b/.test(text) ? "discord" : undefined;
  if (
    /\bread\b/.test(text) &&
    !/\bread (?:the )?(?:button|label|title)\b/.test(text)
  )
    return {
      kind: "read-all",
      app,
      pane: /channel/.test(text)
        ? "channels"
        : /member/.test(text)
          ? "members"
          : "messages",
      plan: [
        "hover the correct pane (Discord: message list centre)",
        "collect all visible text (accessibility/OCR first, screenshot when needed)",
        "scroll one screen at a time with wheel; if no movement, page key, arrows, scrollbar drag, accessibility scroll",
        "dedupe overlapping text, wait for infinite-scroll loading",
        "continue until end (two screens with no new text) or user stop",
        "summarise with important points, names, links and decisions",
      ],
    };
  if (/^scroll\b/.test(text))
    return {
      kind: "scroll",
      app,
      plan: [
        "hover the named pane first, then wheel scroll",
        "if screen does not move: page key, arrow keys, scrollbar drag, accessibility scroll, zoom out",
        "scroll until target text is visible, or top/bottom reached",
        "never say not able to scroll; report only a real blocker after all routes",
      ],
    };
  if (/\bdownload\b/.test(text))
    return {
      kind: "download",
      app,
      plan: [
        "click the download control",
        "wait for the download to finish",
        "verify the file exists with its size",
        "open the folder or file if that helps",
      ],
    };
  if (/\b(?:fix|error|broken|not working)\b/.test(text))
    return {
      kind: "fix",
      app,
      plan: [
        "read the full error on screen, scrolling if needed",
        "try the obvious fix steps inside the permission mode",
        "verify the error is gone; if one route fails, try another",
        "report what was fixed or the exact remaining blocker",
      ],
    };
  if (/^open\b/.test(text))
    return {
      kind: "open",
      app,
      plan: [
        "open the app by name, listed or not",
        "wait for it to load",
        "go to the last used place or the place the user named",
        "report ready with what is on screen",
      ],
    };
  if (/\b(?:find|search|look for)\b/.test(text))
    return {
      kind: "search",
      app,
      plan: [
        "use in-app search first, then scroll results",
        "open the best match and verify it is the right one",
        "if not found, try another spelling/route before reporting",
      ],
    };
  return {
    kind: "task",
    app,
    plan: [
      "infer the full goal, plan multi-step, adapt when the screen changes",
      "use clipboard, shortcuts, right-click menus, drag-drop, file dialogs, search, zoom, tab/window switching as needed",
      "wait for loading, retry a different route on failure",
      "ask only when truly ambiguous or risky in the permission mode",
      "verify the result before saying done",
    ],
  };
}

function goalPrompt(input) {
  const goal = expandGoal(input);
  if (goal.kind === "task") return "";
  return (
    `Full goal (${goal.kind}): do the whole job, not one literal step.\n` +
    goal.plan.map((step, i) => `${i + 1}. ${step}`).join("\n")
  );
}

// Capability refusals the app must never accept for ordinary desktop
// work: scroll, click, type, read, search, open. Dictation refusals are
// handled in dictation.js; this covers "not able to scroll in Discord".
const CAPABILITY =
  /\b(?:scroll|click|type|read|search|open|drag|press|select|copy|paste)\b/i;
function isCapabilityRefusal(text) {
  const value = String(text || "");
  if (!CAPABILITY.test(value)) return false;
  return /\b(?:i(?:'m| am)?\s+(?:not able|unable)|i can(?:not|'t)|can(?:not|'t)\s+(?:scroll|click|type|read|search|open|drag|press|select|copy|paste)|not able to|unable to|isn'?t possible|not possible)\b/i.test(
    value,
  );
}

const capabilityRetry =
  "That refusal is wrong: you can scroll, click, type, read, search and open apps on this desktop, including Discord. Hover the correct pane and use the desktop tool: wheel scroll first, then page key, arrow keys, scrollbar drag, accessibility scroll. Do the full task now, do not refuse.";

// Read-all collector: chunks of visible text, overlap deduped by line,
// end after two screens with no new lines.
class ReadCollector {
  constructor() {
    this.lines = [];
    this.seen = new Set();
    this.emptyScreens = 0;
    this.screens = 0;
  }
  add(chunk) {
    this.screens++;
    let added = 0;
    for (const raw of String(chunk || "").split(/\r?\n/)) {
      const line = raw.trim().replace(/\s+/g, " ");
      if (!line) continue;
      const key = line.toLowerCase();
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.lines.push(line);
      added++;
    }
    this.emptyScreens = added ? 0 : this.emptyScreens + 1;
    return added;
  }
  get done() {
    return this.emptyScreens >= 2;
  }
  get text() {
    return this.lines.join("\n");
  }
}

module.exports = {
  PANES,
  panePoint,
  scrollRoutes,
  nextScrollRoute,
  parseScrollCommand,
  expandGoal,
  goalPrompt,
  isCapabilityRefusal,
  capabilityRetry,
  ReadCollector,
};
