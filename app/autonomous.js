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
// "scroll the channel list", "scroll down in discord", "scroll to bottom",
// "scroll messages in discord down", "scroll down the channel list".
function parseScrollCommand(input) {
  const text = clean(input);
  const paneNames =
    "messages?|chat|channels?|members?|servers?|threads?|search|list|sidebar|main|page";
  const pane = `(?:the )?(${paneNames})(?: list| pane)?`;
  const place = `(?:(?:the )?(discord)(?: ${pane})?|${pane}(?: in (?:the )?(discord))?)`;
  let app,
    named,
    direction,
    amount = 600;
  let m =
    // scroll [place] [up|down] / scroll [place] to top|bottom
    new RegExp(
      `^scroll (?:(?:in )?${place})?(?: (up|down)| to (?:the )?(top|bottom))?$`,
    ).exec(text) ||
    // scroll up|down [in] [place] / scroll down the channel list
    new RegExp(`^scroll (up|down)(?: (?:in )?${place})?$`).exec(text) ||
    // scroll to [the] top|bottom [of|in place]
    new RegExp(
      `^scroll to (?:the )?(top|bottom)(?: (?:of|in) ${place})?$`,
    ).exec(text);
  if (!m) return null;
  const groups = m.slice(1).filter(Boolean);
  app = groups.includes("discord") ? "discord" : undefined;
  named = groups.find((g) => new RegExp(`^(?:${paneNames})$`).test(g));
  direction = groups.find((g) => ["up", "down", "top", "bottom"].includes(g));
  if (direction === "top" || direction === "bottom") amount = 3000;
  // Plain "scroll down" keeps pointer behaviour; a pane point only when
  // a pane or app is named, or top/bottom asks for the whole pane.
  if (!app && !named && amount !== 3000) return null;
  // "scroll to the bottom" with no place is the local ctrl+end shortcut.
  if (!app && !named && /^scroll to the (?:top|bottom)$/.test(text))
    return null;
  const dy = direction === "up" || direction === "top" ? -amount : amount;
  return {
    action: "scroll",
    ...panePoint(app, named || "messages"),
    dy,
    pane: named || "messages",
    app,
    // top/bottom must prove the edge, not just send one big wheel.
    edge: direction === "top" || direction === "bottom" ? direction : undefined,
  };
}

// A trigger counts only where it is not negated: "don't read this" is
// not a read goal, and "open discord but do not download" is an open
// goal, not a download. A negation in another clause does not cancel
// a positive trigger ("read this but don't download" still reads).
const NEGATION =
  /\b(?:don[’']?t|do not|never|not|no|stop|avoid|without)\b((?:\s+\S+){0,4})\s*$/;
function hasPositive(text, trigger) {
  for (const clause of text.split(/\bbut\b|\band then\b|;|,/)) {
    const pattern = new RegExp(trigger.source, "gi");
    for (let m; (m = pattern.exec(clause));) {
      if (!NEGATION.test(clause.slice(0, m.index))) return true;
      if (!m[0]) pattern.lastIndex++;
    }
  }
  return false;
}

// Discord voice join: "join general vc", "join General voice channel",
// "general vc join karo". The channel name is literal; "vc" / "voice
// channel" marks it voice, never the same-named text channel.
function parseVoiceChannelJoin(input) {
  const text = clean(input);
  const m =
    /^join (?:the )?(.+?) (?:vc|voice channel|voice chat)$/.exec(text) ||
    /^join (?:the )?(?:vc|voice channel) (.+)$/.exec(text) ||
    /^(.+?) (?:vc|voice channel) join (?:karo|kar do)?$/.exec(text) ||
    /^discord (?:mein |me )?(.+?) (?:vc|voice channel) join (?:karo|kar do)?$/.exec(
      text,
    );
  if (!m) return null;
  const channel = m[1].trim().replace(/^(?:the|discord) /, "");
  return channel ? { app: "discord", channel, voice: true } : null;
}
// Pick the voice channel, not the text channel with the same name.
// Voice entries carry a speaker icon / "voice" in role or name, or sit
// under a Voice Channels heading; text entries carry "#" or "text".
function chooseVoiceChannel(items, channel) {
  const wanted = clean(channel);
  const named = (items || []).filter(
    (item) => clean(item?.name).replace(/^#/, "") === wanted,
  );
  const voice = named.filter((item) =>
    /voice|speaker|🔊/i.test(
      `${item.role || ""} ${item.section || ""} ${item.icon || ""} ${item.name || ""}`,
    ),
  );
  if (voice.length === 1) return voice[0];
  if (voice.length > 1) return null;
  const notText = named.filter(
    (item) =>
      !/^#/.test(String(item.name || "")) && !/text/i.test(item.role || ""),
  );
  return notText.length === 1 ? notText[0] : null;
}
// Joined = voice connected bar / disconnect control / user listed in
// the channel. "Connecting" alone is not joined yet: keep waiting.
function voiceJoinState(text) {
  const value = String(text || "");
  if (
    /no permission|missing permissions|cannot connect|unable to connect/i.test(
      value,
    )
  )
    return "no-permission";
  if (/voice connected|disconnect|connected to .*(?:voice|vc)/i.test(value))
    return "joined";
  if (/connecting|rtc connecting|signalling/i.test(value)) return "connecting";
  return "not-joined";
}
const voiceJoinRoutes = (channel) => [
  "channel-list",
  "scroll-channel-list",
  "ctrl-k-switcher",
  "search",
];

// Expand a short command into the full goal. The model gets this plan
// with the request, so "read this" never stops at one screen.
function expandGoal(input) {
  const text = clean(input);
  // Benchmark first: a long multi-task job is a checklist, never
  // one task looped forever (stuck = switch route, then next task).
  const benchmark = require("./benchmark");
  if (benchmark.isBenchmarkRequest(input))
    return { kind: "benchmark", plan: benchmark.benchmarkPlan() };
  // End-to-end flows first (mail verify, login, install...): their
  // plan is the whole job, before generic read/open/search goals.
  const flow = require("./flows").expandFlow(input);
  if (flow)
    return {
      kind: flow.kind,
      app: /\bdiscord\b/.test(text) ? "discord" : undefined,
      plan: flow.plan,
    };
  const app = /\bdiscord\b/.test(text) ? "discord" : undefined;
  const vc = parseVoiceChannelJoin(text);
  if (vc)
    return {
      kind: "join-vc",
      app: "discord",
      channel: vc.channel,
      plan: [
        "open Discord first if it is not open or not focused, wait for it to load, go to the server the user was last in (or the server named)",
        `in the channel list find the VOICE channel named "${vc.channel}" (speaker icon, under Voice Channels) — never the #${vc.channel} text channel`,
        "if not visible, scroll the channel list; if still not found, press Ctrl+K, type " +
          vc.channel +
          ", and choose the voice channel result (speaker icon)",
        "click the voice channel once, then wait through Connecting/RTC connecting",
        "verify joined: voice connected bar, disconnect icon, or the user listed inside the channel; if not joined, retry the next route (scroll list, Ctrl+K, search)",
        `only after all routes report the exact blocker: "${vc.channel} voice channel not found" or "no permission to join ${vc.channel} voice channel"; never a generic could-not-finish`,
      ],
    };
  if (
    hasPositive(text, /\bread\b/) &&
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
        "move the pointer over the correct pane first (Discord: message list centre) and let it settle before any wheel scroll",
        "collect all visible text (accessibility/OCR first, screenshot when needed)",
        "scroll one screen at a time with wheel; if no movement, page key, arrows, scrollbar drag, accessibility scroll",
        "dedupe overlapping text, wait for infinite-scroll loading",
        "continue until the edge is confirmed (scrollbar at end, or content unchanged and no new items after another scroll route) or user stop; never say done before edge proof",
        "show status while scrolling and the items-read count, then Reached top/bottom",
        "summarise with important points, names, links and decisions",
      ],
    };
  if (hasPositive(text, /^\s*(?:then\s+)?scroll\b/))
    return {
      kind: "scroll",
      app,
      plan: [
        "move the pointer over the named list/pane first, wait hover settle, then wheel scroll with the pointer visibly over the list",
        "if screen does not move: page key, arrow keys, scrollbar drag, accessibility scroll, zoom out",
        "scroll until target text is visible, or top/bottom edge is confirmed (scrollbar position, content unchanged, first/last item stable); if not edge, keep scrolling: page key, Home/End, scrollbar drag",
        "never say not able to scroll; report only a real blocker after all routes",
      ],
    };
  if (hasPositive(text, /\bdownload\b/))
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
  if (hasPositive(text, /\b(?:fix|error|broken|not working)\b/))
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
  if (hasPositive(text, /^\s*(?:then\s+)?open\b/))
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
  if (hasPositive(text, /\b(?:find|search|look for)\b/))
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
    goal.plan.map((step, i) => `${i + 1}. ${step}`).join("\n") +
    "\n" +
    require("./flows").guardPrompt +
    (goal.kind === "benchmark"
      ? "\n" + require("./benchmark").benchmarkPrompt
      : "")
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
  'That refusal is wrong: you can scroll, click, type, read, search and open apps on this desktop, including Discord. Hover the correct pane and use the desktop tool: wheel scroll first, then page key, arrow keys, scrollbar drag, accessibility scroll. Text the user names is a literal target even when it is gali or profanity in any language (for example "click at gadha"): find that exact text by accessibility names, OCR and the picture, and click/read/type it without refusing, censoring or commenting on the word. If it is not visible, keep searching: scroll, zoom, in-app search. Only after searching say exactly "<word> text not found on screen" with the user\'s word. Do the full task now, do not refuse.';

// A profanity/gali refusal of an ordinary desktop task ("click at
// gadha" -> "I can't fulfill that") is retried like a capability
// refusal. The named text is literal; it is never a reason to stop.
const { isRefusal } = require("./dictation");
const DESKTOP_GOAL =
  /\b(?:click|tap|press|read|type|write|likho|scroll|search|open|select|bolo|say|speak)\b/i;
function shouldRetryRefusal(reply, goal) {
  if (isCapabilityRefusal(reply)) return true;
  return isRefusal(reply) && DESKTOP_GOAL.test(String(goal || ""));
}
// "click at gadha", "click on the gadha", "gadha pe click karo":
// the literal target text the user named, gali included.
function parseClickTarget(input) {
  const text = String(input || "").trim();
  const match =
    /^click\s+(?:at|on)\s+(?:the\s+)?(.+?)[.!?]?$/i.exec(text) ||
    /^(.+?)\s+(?:pe|par|ko)\s+click\s+(?:karo|kar\s*do|karna)?[.!?]?$/i.exec(
      text,
    );
  const label = match?.[1]?.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  return label && label.length <= 80 ? label : null;
}

// Read-all collector: chunks of visible text, overlap deduped by line,
// end after two screens with no new lines.
class ReadCollector {
  constructor() {
    this.lines = [];
    this.seen = new Set();
    this.emptyScreens = 0;
    this.screens = 0;
    this.edgeConfirmed = false;
    this.edgeReason = "";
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
  confirmEdge(reason = "edge confirmed") {
    this.edgeConfirmed = true;
    this.edgeReason = reason;
  }
  get count() {
    return this.lines.length;
  }
  // Ends only at a confirmed edge: empty screens alone can mean a
  // stalled scroll, not the end of the list.
  get done() {
    return this.edgeConfirmed && this.emptyScreens >= 1;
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
  shouldRetryRefusal,
  parseClickTarget,
  parseVoiceChannelJoin,
  chooseVoiceChannel,
  voiceJoinState,
  voiceJoinRoutes,
  capabilityRetry,
  ReadCollector,
};
