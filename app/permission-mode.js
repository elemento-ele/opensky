// Ask / Auto / Turbo, from the stored reviewMode values:
//   "all" = Ask, "matters" = Auto, "never" = Turbo.
// An unknown value asks. That is the safe reading, and the old one.
//
// Ask asks before every reviewed step.
// Auto asks only when a mistake would cost something: pay, delete, send,
// move, agree, record, run, or touch a credential. A normal click, typing,
// scrolling, opening or tabbing does not ask, and neither does a click
// nobody can name ("unknown"). Asking about every unnamed click is what
// made Auto feel like Ask.
// Turbo asks only at hard stops: pay, delete, run, agree (install, allow,
// admin) and credentials. Send, move, record and unknown go ahead.
//
// A numbered selection follows the same rules. It is not special here:
// Ask still asks, Auto asks only for a risky kind, Turbo only for a hard
// stop.

const RISKY_KINDS = [
  "pay",
  "delete",
  "send",
  "move",
  "agree",
  "record",
  "run",
  "password",
];
const HARD_KINDS = ["pay", "delete", "run", "agree", "password"];

// "otp" needs word boundaries, so a name like "Footpath" is not a code box.
const credential = /password|passcode|verification|credentials?|\botp\b/i;

function isCredentialName(name) {
  return typeof name === "string" && credential.test(name);
}

function modeName(reviewMode) {
  if (reviewMode === "matters" || reviewMode === "auto") return "auto";
  if (reviewMode === "never" || reviewMode === "turbo") return "turbo";
  // "all", "ask", and anything unknown.
  return "ask";
}

// The kind that decides, when the caller did not already work one out.
// A credential control or click label is a hard stop whatever else it is.
// The text of a type step is never read here: it can be the secret itself.
function effectiveKind({ step, item, kind }) {
  if (
    isCredentialName(item?.name) ||
    (step?.action?.includes("click") && isCredentialName(step.text))
  )
    return "password";
  if (kind) return kind;
  if (step?.action === "record") return "record";
  if (RISKY_KINDS.includes(step?.effect)) return step.effect;
  return kind ?? null;
}

function asksPermission(mode, { step, item, kind, numbered } = {}) {
  void numbered; // Same rules as any other step. See the note above.
  const name = modeName(mode);
  if (name === "ask") return true;
  const deciding = effectiveKind({ step, item, kind });
  return name === "auto"
    ? RISKY_KINDS.includes(deciding)
    : HARD_KINDS.includes(deciding);
}

module.exports = {
  modeName,
  asksPermission,
  isCredentialName,
  RISKY_KINDS,
  HARD_KINDS,
};
