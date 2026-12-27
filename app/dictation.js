// Pure dictation: the words after the command are the user's own words.
// Return them exactly as given (case included). Never invent, add, soften
// or censor words, and never guess words the user did not give: a command
// with no words after it is not dictation.

const QUOTES = {
  '"': '"',
  "'": "'",
  "“": "”",
  "‘": "’",
  "«": "»",
};

// Strip one pair of surrounding quotes, nothing else.
function unquote(text) {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && QUOTES[trimmed[0]] === trimmed.at(-1))
    return trimmed.slice(1, -1);
  return trimmed;
}

function result(action, raw) {
  if (raw == null) return null;
  const text = unquote(raw);
  if (!text.trim()) return null;
  return { action, text };
}

// Verb groups. Longer forms first so "likh do" wins over "likh", and
// "type kar" wins over "type" (which would keep "kar ..." as the text).
const TYPE_VERBS =
  "(?:type\\s+kar(?:\\s+do)?|type\\s+karo|type|write(?:\\s+down)?|likh\\s+do|likh\\s+de|likhdo|likho|likh)";
const SPEAK_VERBS = "(?:say|speak|bolo|bol\\s+do|bol\\s+de|boldo|bol)";
// "gali de like X", "gali do X", "gali like X": speak the given words.
const GALI_SPEAK =
  "(?:gali\\s+(?:de\\s+de|de\\s+do|dede|dena|de|do)(?:\\s+like)?|gali\\s+like)";

// Ordered: gali forms first, so "type gali X" types X, not "gali X".
const PATTERNS = [
  // type gali X / write gali X / likho gali X
  [
    new RegExp(
      `^${TYPE_VERBS}\\s+gali(?:\\s+like)?(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`,
      "i",
    ),
    "type",
    true,
  ],
  // gali likho X / gali likh do X / gali type kar X
  [
    new RegExp(
      `^gali\\s+${TYPE_VERBS}(?:\\s+like)?(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`,
      "i",
    ),
    "type",
    true,
  ],
  // say gali X / bolo gali X
  [
    new RegExp(
      `^${SPEAK_VERBS}\\s+gali(?:\\s+like)?(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`,
      "i",
    ),
    "speak",
    true,
  ],
  // gali bolo X / gali bol do X / gali say X
  [
    new RegExp(
      `^gali\\s+${SPEAK_VERBS}(?:\\s+like)?(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`,
      "i",
    ),
    "speak",
    true,
  ],
  // gali de/do/dede/dena like X, gali like X
  [
    new RegExp(`^${GALI_SPEAK}(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`, "i"),
    "speak",
    true,
  ],
  // type/write/likho/likh do/type kar X
  [new RegExp(`^${TYPE_VERBS}(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`, "i"), "type"],
  // say/speak/bolo/bol do X
  [new RegExp(`^${SPEAK_VERBS}(?:\\s*:\\s*|\\s+)([\\s\\S]+)$`, "i"), "speak"],
];

// Optional politeness/wake prefix, as in commands.js. Only the prefix is
// removed; the dictated words after it stay untouched.
function withoutPrefix(input) {
  return input
    .trimStart()
    .replace(/^(?:hey,?\s+)?open\s*sky[,.!]?\s+/i, "")
    .replace(/^(?:please,?\s+)?(?:can|could)\s+you\s+/i, "")
    .replace(/^please,?\s+/i, "");
}

// parseDictation(input) -> { action: "type" | "speak", text } | null
function parseDictation(input) {
  if (typeof input !== "string") return null;
  const line = withoutPrefix(input);
  for (const [pattern, action, gali] of PATTERNS) {
    const match = pattern.exec(line);
    if (!match) continue;
    // "gali de like" gives no words; "like" alone is not dictation.
    if (gali && unquote(match[1]).trim().toLowerCase() === "like") return null;
    return result(action, match[1]);
  }
  return null;
}

// Model refusals, e.g. "I can't fulfill that request", "I cannot help
// with that", "Sorry, I can't do that". Ordinary limits ("I can't see a
// button") are not refusals.
const REFUSAL_VERBS =
  "(?:fulfill|fulfil|help|assist|comply|complete|perform|do|say|speak|type|write|repeat|open|click)";
const REFUSALS = [
  new RegExp(
    `\\bi\\s+(?:can(?:'|’)?t|cannot|can\\s+not|won(?:'|’)?t|will\\s+not|am\\s+unable\\s+to|am\\s+not\\s+able\\s+to|(?:'m|’m)\\s+unable\\s+to|(?:'m|’m)\\s+not\\s+able\\s+to)\\s+(?:really\\s+)?${REFUSAL_VERBS}\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:sorry|apolog(?:y|ies|ize|ise))\\b[^.!?]{0,40}\\b(?:can(?:'|’)?t|cannot|can\\s+not|unable)\\b`,
    "i",
  ),
  /\bi\s+(?:must|have\s+to|need\s+to)\s+decline\b/i,
  new RegExp(
    `^\\s*(?:can(?:'|’)?t|cannot|can\\s+not)\\s+${REFUSAL_VERBS}\\b`,
    "i",
  ),
];

function isRefusal(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return REFUSALS.some((pattern) => pattern.test(text));
}

module.exports = { parseDictation, isRefusal };
