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
function understandIntent(text = "") {
  const raw = String(text).trim();
  const normalized = normalizeIntent(raw);
  const lower = normalized.toLowerCase();
  let action = "task";
  if (/\bjoin\b.*\bvoice channel\b/.test(lower)) action = "join-voice";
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
    exactMatchOnly: action === "join-voice" || action === "click",
    askFirst: confidence < 0.6,
    question:
      confidence < 0.6
        ? `One quick check: ${normalized || raw} — which app or thing exactly?`
        : null,
    expected:
      action === "join-voice"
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
  return [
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

module.exports = {
  normalizeIntent,
  understandIntent,
  intentPrompt,
  pickExactMatch,
  recoveryForEffect,
  CorrectionMemory,
};
