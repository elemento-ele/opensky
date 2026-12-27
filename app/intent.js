// Intent understanding: Hindi/Hinglish/roman Hindi + broken English
// mapped to a clear goal BEFORE any action. Miko examples: "join
// general vc", "click at gadha", "scroll karo", "kholo", "band karo",
// "upar/neeche", "ye wala", "wahi". The model also gets the restated
// goal + plan check (target app, target element, expected result);
// low confidence asks one short question instead of a wrong action.

// Word-level Hinglish -> English for command verbs/directions only.
// Names and gali dictation text stay exactly as the person said.
const wordMap = new Map(
  Object.entries({
    kholo: "open",
    khol: "open",
    band: "close",
    karo: "",
    kar: "",
    kardo: "",
    do: "",
    upar: "up",
    neeche: "down",
    niche: "down",
    ye: "this",
    yeh: "this",
    wala: "one",
    wahi: "that same",
    wahan: "there",
    yahan: "here",
    idhar: "here",
    udhar: "there",
    dabao: "click",
    dabana: "click",
    likho: "type",
    bolo: "say",
    suno: "listen",
    dekho: "look",
    padho: "read",
    bhejo: "send",
    jao: "go",
    aao: "come",
    ruko: "stop",
    chalao: "play",
    lagao: "play",
    dhundo: "search",
    khojo: "search",
    batao: "tell",
    jaldi: "fast",
    phir: "again",
    fir: "again",
    dubara: "again",
    pehle: "first",
    baad: "after",
    sab: "all",
    pura: "full",
    poora: "full",
    awaz: "volume",
    awaaz: "volume",
    tez: "up",
    kam: "down",
    zyada: "more",
    thoda: "a little",
    vc: "voice channel",
  }),
);

function normalizeIntent(text = "") {
  const raw = String(text).trim();
  // Dictation: exact words are the goal, never translate inside.
  if (/^(type|say|likho|bolo)\b/i.test(raw)) return raw;
  return raw
    .split(/\s+/)
    .map((word) => {
      const clean = word.toLowerCase().replace(/[.!?]+$/, "");
      return wordMap.has(clean) ? wordMap.get(clean) : word;
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\bclose close\b/gi, "close")
    .trim();
}

// Restate goal + plan check. Confidence: clear verb + target = high;
// pointing words (this/that/there) with no named target = medium
// (cursor/visible element decides); vague alone = low, ask first.
function understandIntent(text = "", internal = false) {
  const raw = String(text).trim();
  const sw = internal ? null : parseSwitch(raw);
  if (sw?.isSwitch && sw.newText) {
    const inner = understandIntent(sw.newText, true);
    return {
      ...inner,
      raw,
      switch: sw,
      confidence: Math.max(inner.confidence, 0.9),
      askFirst: inner.confidence < 0.6 && inner.action === "task",
    };
  }
  let normalized = normalizeIntent(raw);
  // Hinglish verb-last: "discord kholo" -> "open discord".
  const verbLast = /^(.+?)\s+(open|close|click|play|search|read)$/i.exec(
    normalized,
  );
  if (verbLast && !/^(open|close|click|play|search|read)\b/i.test(normalized))
    normalized = `${verbLast[2].toLowerCase()} ${verbLast[1]}`;
  const lower = normalized.toLowerCase();
  let action = "task";
  if (require("./flows").parseMailVerify(raw)) action = "mail-verify";
  else if (/\bjoin\b.*\bvoice channel\b/.test(lower)) action = "join-voice";
  else if (/^open\b/.test(lower)) action = "open";
  else if (/^close\b/.test(lower)) action = "close";
  else if (/\bscroll\b/.test(lower)) action = "scroll";
  else if (/\bclick\b/.test(lower)) action = "click";
  else if (/^(type|say)\b/.test(lower)) action = "dictate";
  else if (/\bread\b/.test(lower)) action = "read";
  else if (/\bsearch\b/.test(lower)) action = "search";
  else if (/\bplay\b/.test(lower)) action = "play";
  else if (/\bstop\b/.test(lower)) action = "stop";

  const target =
    lower
      .replace(
        /^(open|close|click|join|scroll|read|search|play|type|say)\s+(at\s+|on\s+|the\s+)?/,
        "",
      )
      .replace(/\s+(voice channel|up|down)$/, "")
      .trim() || null;
  const pointing = /\b(this|that|there|here|same one)\b/.test(lower);
  let confidence = 0.9;
  if (action === "task") confidence = 0.45;
  else if (pointing && !target) confidence = 0.65;
  else if (!target && action !== "scroll" && action !== "stop")
    confidence = 0.55;
  const app = /discord/.test(lower)
    ? "Discord"
    : /chrome|browser/.test(lower)
      ? "browser"
      : action === "join-voice"
        ? "Discord"
        : null;
  return {
    raw,
    normalized,
    action,
    target,
    app,
    confidence,
    // Exact match wins: "general" voice channel, never #general text.
    switch: sw?.isSwitch ? sw : null,
    exactMatchOnly: action === "join-voice" || action === "click",
    askFirst: confidence < 0.6,
    question:
      confidence < 0.6
        ? `One quick check: ${normalized || raw} — which app or thing exactly?`
        : null,
    expected:
      action === "mail-verify"
        ? "Email verified, success screen showing"
        : action === "join-voice"
          ? `Joined voice channel "${target}" in Discord, voice connected showing`
          : action === "open"
            ? `"${target}" open and in front`
            : action === "scroll"
              ? "List scrolled, edge confirmed"
              : action === "click"
                ? `Clicked "${target}", visible effect`
                : "Task done, visible result",
  };
}

// Prompt block injected with the request so the model restates the
// goal internally and checks the plan before the first click.
function intentPrompt(text = "") {
  const intent = understandIntent(text);
  if (intent.action === "dictate") return "";
  if (/^Carry on with this request\./.test(String(text).trim())) return "";
  // Plain English task with no switch/Hinglish: no prompt noise,
  // the request goes to the model exactly as written.
  if (
    intent.action === "task" &&
    !intent.switch &&
    !hinglish(text) &&
    !intent.askFirst
  )
    return "";
  if (
    intent.action === "task" &&
    !intent.switch &&
    !hinglish(text) &&
    /^(describe|what|why|how|explain|tell me)\b/i.test(String(text).trim())
  )
    return "";
  return [
    "Friendly tone: warm, simple, short. Reply in the user's language mix (Hinglish if they use it). Short confirmations like 'Ok, ho gaya' / 'Ok, doing it'. No robotic refusal, no over-apology, never say 'I can't fulfill'.",
    intent.switch?.isSwitch
      ? `Correction switch: STOP the old task now, cancel its queued steps, do ONLY the new goal. Never continue the old task and never do the opposite. Say first, friendly: "${intent.switch.restate}"`
      : "",
    `Intent understood: action=${intent.action}` +
      (intent.app ? `, app=${intent.app}` : "") +
      (intent.target ? `, target="${intent.target}"` : "") +
      `. Expected result: ${intent.expected}.`,
    "Before first click, check: right app, right element, expected result.",
    intent.exactMatchOnly
      ? "Exact name match only; never a similar name (voice channel General is not #general text)."
      : "",
    "After acting, verify the effect. Wrong app/channel/click: go back/undo and retry the correct route. A user correction overrides your guess for the rest of the session.",
    intent.askFirst
      ? "Confidence is low: ask one short question before acting."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// Exact-match preference: exact label beats similar/partial labels.
function pickExactMatch(candidates = [], wanted = "") {
  const want = String(wanted).trim().toLowerCase();
  if (!want) return null;
  const exact = candidates.find(
    (c) =>
      String(c?.label ?? c)
        .trim()
        .toLowerCase() === want,
  );
  if (exact) return exact;
  const word = candidates.find((c) =>
    new RegExp(
      `(^|\\W)${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\W|$)`,
    ).test(String(c?.label ?? c).toLowerCase()),
  );
  return word || null;
}

// Mistake recovery decision after verifying an action's effect.
function recoveryForEffect({ expected, observed } = {}) {
  if (!observed) return { action: "verify-again" };
  if (observed === expected) return { action: "done" };
  return {
    action: "undo-and-retry",
    steps: ["back-or-undo", "re-observe", "correct-route"],
    learn: { wrong: observed, right: expected },
  };
}

// Session corrections: user correction overrides future guesses.
class CorrectionMemory {
  constructor() {
    this.map = new Map();
  }
  correct(wrong, right) {
    if (wrong && right)
      this.map.set(String(wrong).toLowerCase(), String(right));
  }
  apply(text = "") {
    let out = String(text);
    for (const [wrong, right] of this.map)
      out = out.replace(new RegExp(wrong, "gi"), right);
    return out;
  }
}

// Correction / switch intent: "isko chod kar ye kar", "leave this,
// do that", "ruk, pehle ye", "nahi wo nahi ye wala", "stop, do X
// instead". The old task stops, queued steps cancel, only the new
// goal runs. Negation: nahi/mat/don't/not/leave/chod/band.
const hinglish = (text) =>
  /\b(isko|ise|chod|chhod|nahi|nahin|ruk|ruko|pehle|karo|kholo|ye|yeh|wala|mat|band|dabao|neeche|upar)\b/i.test(
    text,
  );

function friendlyRestate(raw = "", newText = "") {
  const next = String(newText || "").trim();
  if (hinglish(raw))
    return next
      ? `Ok, ye chod diya. Ab ye karta hu: ${next}`
      : "Ok, ye chod diya. Ab kya karu, batao?";
  return next
    ? `Ok, leaving that. Now doing this: ${next}`
    : "Ok, leaving that. What should I do now?";
}

function cleanNewGoal(text = "") {
  return String(text)
    .trim()
    .replace(/\s+instead[.!]?$/i, "")
    .replace(/^(?:ye|yeh|ab|now|this|that)\s+(?:kar|karo|kr)\s*[,;]?\s*/i, "")
    .replace(/^(?:do|kar|karo)\s+/i, (m) =>
      /^(?:do|kar|karo)\s+(?:scroll|open|click|join|play|search|close)\b/i.test(
        text.trim(),
      )
        ? ""
        : m,
    )
    .trim()
    .replace(/[.!]+$/, "");
}

function parseSwitch(text = "", previousGoal = "") {
  const raw = String(text).trim();
  const none = {
    isSwitch: false,
    newText: null,
    cancelled: null,
    restate: null,
  };
  if (!raw || /^(type|say|likho|bolo)\b/i.test(raw)) return none;
  const patterns = [
    // don't open chrome, open discord
    [/^(?:don't|do not|dont)\s+(.+?)[,;]\s*(.+)$/i, 2, 1],
    // chrome mat kholo, discord kholo
    [/^(.+?)\s+mat\s+(?:karo|kar|kholo|dabao|chalao)?\s*[,;]\s*(.+)$/i, 2, 1],
    // nahi wo nahi, ye wala dabao / no, not that, this one
    [/^(?:nahi|nahin|no)\b[^,;]*[,;]\s*(.+)$/i, 1, null],
    [/^(?:nahi|nahin)\s+wo\s+nahi\s+(.+)$/i, 1, null],
    // isko chod/chhod kar/ke ye kar, X / leave this, X
    [
      /^(?:isko|ise|ye|yeh|usko|use|this|it|that)?\s*(?:chod|chhod|chodo|chhodo|leave|drop|skip)\b\s*(?:kar|ke|kr|karke|do|de|it|this|that)?\s*[,;]?\s*(.+)$/i,
      1,
      null,
    ],
    // ruk, pehle X / stop, do X instead / wait first X
    [
      /^(?:ruk|ruko|stop|wait|hold on)\b\s*[,;]?\s*(?:pehle|first)?\s*[,;]?\s*(.+)$/i,
      1,
      null,
    ],
    // do X instead
    [/^(?:do|kar|karo)\s+(.+?)\s+instead[.!]?$/i, 1, null],
  ];
  for (const [re, nextAt, cancelledAt] of patterns) {
    const m = re.exec(raw);
    if (!m) continue;
    let next = cleanNewGoal(m[nextAt] || "");
    // "ye kar" alone points at the screen; no named goal yet.
    if (/^(ye|yeh|this|that|wo|wala)$/i.test(next)) next = "";
    const cancelled = cancelledAt
      ? m[cancelledAt].trim()
      : previousGoal || null;
    return {
      isSwitch: true,
      newText: next || null,
      cancelled,
      restate: friendlyRestate(raw, next),
      ask: next
        ? null
        : hinglish(raw)
          ? "Ok, ye chod diya. Ab kya karu, batao? Cursor wala, ya naam bata do."
          : "Ok, leaving that. What should I do now?",
    };
  }
  return none;
}

// Opposite-work guard: after a switch the old target stays blocked
// for the session until the person explicitly asks for it again.
const switchStopWords = new Set([
  "open",
  "close",
  "click",
  "join",
  "scroll",
  "read",
  "search",
  "play",
  "type",
  "say",
  "the",
  "this",
  "that",
  "please",
  "karo",
  "kar",
  "kholo",
  "dabao",
  "voice",
  "channel",
]);
function goalTokens(text = "") {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !switchStopWords.has(w));
}
class SwitchGuard {
  constructor() {
    this.blocked = new Set();
  }
  block(goal) {
    for (const token of goalTokens(goal)) this.blocked.add(token);
  }
  blocks(text = "") {
    const words = new Set(goalTokens(text));
    // A bare label like "Chrome" has no stop words to strip.
    for (const w of String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/))
      if (w) words.add(w);
    return [...this.blocked].some((token) => words.has(token));
  }
  reask(text = "") {
    for (const token of goalTokens(text)) this.blocked.delete(token);
    for (const w of String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/))
      this.blocked.delete(w);
  }
  clear() {
    this.blocked.clear();
  }
}

module.exports = {
  normalizeIntent,
  understandIntent,
  intentPrompt,
  pickExactMatch,
  recoveryForEffect,
  CorrectionMemory,
  parseSwitch,
  friendlyRestate,
  SwitchGuard,
};
