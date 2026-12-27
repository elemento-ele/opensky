// Autonomous end-to-end flows: a short command means the whole job
// done by itself, verified, with no stupid mistakes. Pure logic,
// unit-tested; expandGoal (autonomous.js) injects these plans into
// the model prompt, intent.js recognises the goal first.
//
// Guards for every flow: read the screen before clicking, exact
// target match only, right app/tab focused before typing, wait for
// loading, verify each step's effect, wrong effect -> back + correct
// route, never repeat the same failed click, never claim done
// without the success screen, friendly short status, normal steps
// without asking (risky steps ask in the permission mode).

const clean = (text) =>
  String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");

// --- Mail verification -------------------------------------------------
// "mail verification karo", "verify my email", "code aaya hai daal
// do", "otp daalo", "gmail par code aaya hoga check karo".
function parseMailVerify(input) {
  const raw = String(input || "").trim();
  const text = clean(raw);
  if (/^(type|say|likho|bolo)\b/.test(text)) return null;
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(raw)?.[0]?.toLowerCase();
  const hit =
    /\b(?:mail|email|e-mail)\b[\s\S]*\b(?:verif\w*|confirm\w*)\b/.test(text) ||
    /\bverif\w*\b[\s\S]*\b(?:mail|email|e-mail)\b/.test(text) ||
    /\b(?:otp|verification code|code)\b[^.]*\b(?:daal\w*|dalo|enter|bhar\w*|lagao|aaya|aaya hai|check)\b/.test(
      text,
    ) ||
    /\b(?:daal\w*|enter)\b[^.]*\b(?:otp|code)\b/.test(text) ||
    /\bcode aaya\b/.test(text);
  if (!hit) return null;
  return { email: email || null, provider: mailProviderFor(email) };
}

const PROVIDERS = [
  [/(?:^|@)(?:gmail|googlemail)\./, "Gmail", "mail.google.com"],
  [/(?:^|@)(?:outlook|hotmail|live|msn)\./, "Outlook", "outlook.live.com"],
  [/(?:^|@)yahoo\./, "Yahoo Mail", "mail.yahoo.com"],
  [/(?:^|@)(?:proton|protonmail)\./, "Proton Mail", "mail.proton.me"],
  [/(?:^|@)(?:icloud|me|mac)\./, "iCloud Mail", "icloud.com/mail"],
];
function mailProviderFor(emailOrDomain) {
  const value = clean(emailOrDomain);
  if (!value) return null;
  for (const [re, name, url] of PROVIDERS)
    if (re.test(value)) return { name, url };
  return null;
}

// Newest code only. Old codes are how verification fails: a code
// older than the window (default 15 min) is expired, never entered.
// No candidate = null, never a guess.
function pickNewestCode(
  candidates,
  { now = Date.now(), maxAgeMs = 15 * 60_000 } = {},
) {
  const valid = (candidates || [])
    .filter(
      (c) =>
        /^\d{4,8}$/.test(String(c?.code || "")) &&
        Number.isFinite(c?.at) &&
        now - c.at >= -60_000 &&
        now - c.at <= maxAgeMs,
    )
    .sort((a, b) => b.at - a.at);
  return valid[0] || null;
}

// Codes are secrets: never spoken, logged, or learned.
const redactCodes = (text) =>
  String(text || "").replace(
    /\b(?:otp|verification code|code)\b(\D{0,20})\d{4,8}\b/gi,
    (m, gap) =>
      m.slice(0, m.length - gap.length - 0).replace(/\d{4,8}$/, "[code]"),
  );

const mailVerifyPlan = (provider) => [
  "keep the signup tab open exactly as it is; note the site name and the email address shown on the verification screen",
  `open the mailbox in a NEW tab${provider ? ` (${provider.name}: ${provider.url})` : " (Gmail/Outlook/Yahoo from the email domain; if the domain is unknown, open the mail app already signed in)"}; never close or reuse the signup tab`,
  "search the newest verification mail from that site/sender (search the site name, then 'verify' / 'code'); open only the newest mail, check its time is after the signup/resend",
  "if no mail: refresh, wait 30 seconds, check Spam and Promotions/Junk, search the sender again; only then go back and click Resend once, wait, and take the newest mail after that resend",
  "read the 6-digit code (or the verify link) from that newest mail only; never guess a code and never enter an old code; never speak, log or learn the code",
  "if it is a verify link: open the link, wait for the verified page, then return to the signup tab and continue",
  "return to the signup tab, check that tab/app is focused and the code boxes are visible, enter the code exactly once, click Verify/Continue once",
  "wait for loading and confirm the success screen (verified / welcome / dashboard / next step); if code expired or wrong: resend once, wait for the newest mail, enter only that new code; never repeat the same code or the same failed click",
  "report friendly and short: 'Ok, mail verify ho gaya' only after the success screen; stuck = one friendly question naming the exact step (mail not found / code expired / wrong account)",
];

// --- Top flows -----------------------------------------------------------
const FLOWS = [
  {
    kind: "signup-mail-verify",
    test: /\b(?:signup|sign up|register|account banao)\b/,
    plan: () => [
      "open the site, click Sign up/Register exact match, wait for the form to load",
      "fill only the details the user gave (name/email); password only if the user typed it themselves — never invent or speak a password, ask friendly if a field is missing",
      "submit once, wait, read the next screen before clicking anything",
      ...mailVerifyPlan(null),
    ],
  },
  {
    kind: "mail-verify",
    test: null, // parseMailVerify decides
    plan: (hit) => mailVerifyPlan(hit?.provider),
  },
  {
    kind: "login",
    test: /\b(?:login|log in|sign in)\b/,
    plan: () => [
      "open the app/site, wait for load, check the right app/tab is focused before typing anything",
      "click Log in/Sign in exact match; fill the email/username the user gave; password only from the user's own typing/autofill, never guess or speak it",
      "submit once, wait through loading and any mail-code step (newest code only, enter once)",
      "confirm the logged-in screen (avatar/dashboard/home); wrong account or error: read the exact error, back, correct route, never repeat the same failed submit",
      "report 'Ok, login ho gaya' only on the logged-in screen",
    ],
  },
  {
    kind: "download-open",
    test: /\bdownload\b[^.]*\b(?:kholo|open|chalao)\b|\b(?:download karke|download karke kholo)\b/,
    plan: () => [
      "click the exact Download control once, wait, watch the download finish (progress 100% / file in Downloads), never click download twice",
      "verify the finished file name and size in Downloads; if it failed, retry once from the same page",
      "open the file (or its folder if opening is risky/unknown type), wait for it to load, confirm it is the right file on screen",
      "installer file: hand to the install flow, ask before admin/password/pay steps",
    ],
  },
  {
    kind: "discord-message",
    test: /\bdiscord\b[^.]*\b(?:message|msg)\b|\bmessage bhejo\b/,
    plan: () => [
      "open Discord, wait for load, go to the named server/channel exact match (text channel for a message, never a voice channel)",
      "check Discord is focused and the channel name on top is the right one before typing",
      "type the user's exact message once, send once, verify the message appears in the channel",
      "wrong channel: do not send; back, pick the exact channel, then send; never send the same message twice",
    ],
  },
  {
    kind: "chrome-form",
    test: /\bform\b[^.]*\b(?:bharo|fill|bhar do)\b|\bfill\b[^.]*\bform\b/,
    plan: () => [
      "open the form page in Chrome, wait for full load, read every field label before typing",
      "check the right tab is focused; fill each field with the user's given details, exact field match, one field at a time, verify each value stuck",
      "missing detail: ask one friendly question for that field only; never invent personal data",
      "before Submit, re-read the filled form; submit once, wait, confirm the success/thank-you screen; error: read the marked field, fix only that, resubmit",
    ],
  },
  {
    kind: "youtube-play",
    test: /\byoutube\b[^.]*\b(?:chalao|lagao|play)\b|\b(?:song|gana)\b[^.]*\b(?:chalao|lagao|play)\b/,
    plan: () => [
      "open YouTube search for the named song/video directly, wait for results",
      "click the exact best match (title + channel), wait for the player to load and actually play (time moving, pause icon showing)",
      "wrong video: back once, pick the next exact match; never click the same wrong result again",
      "verify playback, report playing only when playback is visible",
    ],
  },
  {
    kind: "file-find-open",
    test: /\bfile\b[^.]*\b(?:dhund\w*|khoj\w*|find|search)\b|\b(?:dhund|khoj)\w*\b[^.]*\bfile\b/,
    plan: () => [
      "search Downloads, Documents and Desktop by the named file words (newest first), exact name match beats similar names",
      "if several matches, open the newest exact one; if none, try another spelling/folder before reporting",
      "open it, wait for load, confirm the right file is on screen (title/name matches)",
      "confirm and report the file name and folder, friendly and short",
    ],
  },
  {
    kind: "install-wizard",
    test: /\binstall\b/,
    plan: () => [
      "open the installer, wait for the wizard, read each screen before clicking",
      "click Next/Next/Install/Finish exact match step by step, waiting for each screen; untick bundled extras/toolbars when offered",
      "ask the user before risky steps: admin/UAC allow, password, payment, changing security settings — never approve those silently",
      "wait for the progress bar to finish and the Finish/Launch screen; verify the app opens or its shortcut exists",
      "error screen: read the exact error, one correct retry route, never spam Next on a stuck screen",
    ],
  },
];

function expandFlow(input) {
  const text = clean(input);
  if (/^(type|say|likho|bolo)\b/.test(text)) return null;
  const mail = parseMailVerify(input);
  // Signup+verify and plain verify both carry the mail plan; signup
  // wins when the person asked to create the account too.
  for (const flow of FLOWS) {
    if (flow.kind === "mail-verify") {
      if (mail) return { kind: flow.kind, plan: flow.plan(mail) };
      continue;
    }
    if (flow.test.test(text)) return { kind: flow.kind, plan: flow.plan(mail) };
  }
  return null;
}

// --- Stupid-mistake guards ----------------------------------------------
// Same failed click (same label, same spot) never repeats; a
// different spot or label is a different route and may try.
class AttemptGuard {
  constructor() {
    this.failedAttempts = [];
  }
  failed(label, x, y) {
    this.failedAttempts.push({ label: clean(label), x, y });
  }
  mayTry(label, x, y) {
    return !this.failedAttempts.some(
      (a) =>
        a.label === clean(label) &&
        Math.abs(a.x - x) <= 30 &&
        Math.abs(a.y - y) <= 30,
    );
  }
}

// Right app/tab focused before typing: names compared loosely
// (case, "Google Chrome" vs "chrome"), empty never matches.
function focusMatches(expected, front) {
  const a = clean(expected).replace(/^google /, "");
  const b = clean(front).replace(/^google /, "");
  if (!a || !b) return false;
  return a === b || b.includes(a) || a.includes(b);
}

// Done only on the success screen, never on hope.
const SUCCESS = {
  "mail-verify":
    /verified|verification (?:complete|successful)|welcome|dashboard/i,
  "signup-mail-verify": /verified|welcome|dashboard|account created/i,
  login: /welcome back|dashboard|home|logout|sign out/i,
  "join-vc": /voice connected|disconnect/i,
  "download-open": /download (?:complete|finished)|100%/i,
  "install-wizard": /setup (?:has )?finished|installation complete|finish/i,
  "chrome-form": /thank you|submitted|success/i,
  "youtube-play": /pause|playing/i,
};
function canClaimDone(kind, observedText) {
  const re = SUCCESS[kind];
  if (!re) return false;
  const text = String(observedText || "");
  if (
    /connecting|downloading|loading|enter the code/i.test(text) &&
    !re.test(text.replace(/connecting|downloading|loading/gi, ""))
  )
    return false;
  return re.test(text);
}

const guardPrompt =
  "Autonomy guards: do the whole job yourself, normal steps without asking. Read the screen before every click, exact target match only, check the right app/tab is focused before typing, wait for loading, verify each step's effect; wrong effect: back/undo and take the correct route; never repeat the same failed click; never claim done without the success screen; short friendly status while working.";

module.exports = {
  parseMailVerify,
  mailProviderFor,
  pickNewestCode,
  redactCodes,
  expandFlow,
  AttemptGuard,
  focusMatches,
  canClaimDone,
  guardPrompt,
};
