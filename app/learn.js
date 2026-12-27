// Tiny learning memory: remembers what the person taught, forever,
// without eating storage. Hard caps: 200 lessons, 256KB compact JSON,
// least-used/oldest pruned first. NEVER stores screenshots/images or
// secrets: image data and secret-shaped values are rejected outright,
// only short text + relative points (0-1000) are kept.
const MAX_LESSONS = 200;
const MAX_BYTES = 256 * 1024;
const SECRET =
  /\b(sk-[A-Za-z0-9_-]{4,}|AIza[A-Za-z0-9_-]{4,}|AQ\.[A-Za-z0-9_-]{4,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})\b|\b(password|passwd|pwd|otp|token|api[_ -]?key|secret)\b\s*(is|:|=)\s*\S+/i;
const IMAGE = /data:image|base64,|screenshot|\.(png|jpe?g|webp|gif)\b/i;
// Verification codes are secrets: never learned, even without the
// word password nearby ("otp 123456", "verification code 654321").
const CODE = /\b(?:otp|verification code|code)\b\D{0,20}\d{4,8}\b/i;
function cleanText(value, max = 160) {
  const text = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!text || text.length > max) return null;
  if (SECRET.test(text) || IMAGE.test(text) || CODE.test(text)) return null;
  // Long unbroken blobs are encoded data, not a lesson.
  if (/\S{80,}/.test(text)) return null;
  return text;
}
const norm = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ");
function validLesson(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = ["phrase", "point", "app", "button"].includes(raw.kind)
    ? raw.kind
    : null;
  const key = cleanText(raw.key, 120);
  if (!kind || !key) return null;
  const lesson = {
    kind,
    key: norm(key),
    uses: Math.max(0, raw.uses | 0),
    at: Number(raw.at) || 0,
  };
  if (kind === "phrase") {
    const value = cleanText(raw.value, 200);
    if (!value) return null;
    lesson.value = value;
  } else if (kind === "app") {
    const value = cleanText(raw.value, 260);
    if (!value) return null;
    lesson.value = value;
  } else {
    const x = Number(raw.x),
      y = Number(raw.y);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x > 1000 ||
      y < 0 ||
      y > 1000
    )
      return null;
    lesson.x = Math.round(x);
    lesson.y = Math.round(y);
    const app = cleanText(raw.app, 60);
    if (app) lesson.app = app.toLowerCase();
  }
  return lesson;
}
function prune(lessons) {
  let list = lessons.map(validLesson).filter(Boolean);
  // Dedupe same kind+key+app, newest wins.
  const seen = new Map();
  for (const l of list)
    seen.set(l.kind + "\n" + (l.app || "") + "\n" + l.key, l);
  list = [...seen.values()];
  const rank = (l) => l.uses * 1e13 + l.at;
  list.sort((a, b) => rank(b) - rank(a));
  list = list.slice(0, MAX_LESSONS);
  while (list.length && Buffer.byteLength(JSON.stringify(list)) > MAX_BYTES)
    list.pop();
  return list;
}
function learn(lessons, raw, now = Date.now()) {
  const lesson = validLesson({ ...raw, at: now, uses: raw?.uses ?? 1 });
  if (!lesson) return { lessons: prune(lessons || []), learned: false };
  const rest = (lessons || []).filter(
    (l) =>
      !(
        l.kind === lesson.kind &&
        norm(l.key) === lesson.key &&
        (l.app || "") === (lesson.app || "")
      ),
  );
  return { lessons: prune([lesson, ...rest]), learned: true };
}
function recall(lessons, kind, key, app) {
  const wanted = norm(key);
  const hit = (lessons || []).find(
    (l) =>
      l.kind === kind &&
      norm(l.key) === wanted &&
      (!app || !l.app || l.app === String(app).toLowerCase()),
  );
  if (!hit) return null;
  hit.uses = (hit.uses || 0) + 1;
  hit.at = Date.now();
  return hit;
}
// Not understood -> one friendly question; the answer becomes a lesson
// so next time it applies without asking. No screenshot is kept, only
// the person's words.
function friendlyQuestion(text) {
  return `Samajh nahi aaya dost, ek baar bata do: "${String(text).trim().slice(0, 80)}" matlab kya karu? Yaad kar lunga, next time nahi puchunga.`;
}
function learnFromAnswer(lessons, questionText, answer, now = Date.now()) {
  const value = cleanText(answer, 200);
  if (!value)
    return { lessons: prune(lessons || []), learned: false, apply: null };
  const result = learn(
    lessons,
    { kind: "phrase", key: questionText, value },
    now,
  );
  return { ...result, apply: result.learned ? value : null };
}
const count = (lessons) => prune(lessons || []).length;
const bytes = (lessons) =>
  Buffer.byteLength(JSON.stringify(prune(lessons || [])));
module.exports = {
  MAX_LESSONS,
  MAX_BYTES,
  cleanText,
  prune,
  learn,
  recall,
  friendlyQuestion,
  learnFromAnswer,
  count,
  bytes,
};
