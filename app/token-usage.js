// Real token accounting for API keys. Providers report usage in different
// shapes; anything a provider does not report stays unknown here, never
// estimated. Quota left exists only against a limit the person set (or a
// remaining figure a provider itself reported).

const number = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;

// OpenAI chat: prompt_tokens/completion_tokens. Responses: input_tokens/
// output_tokens. Gemini: promptTokenCount/candidatesTokenCount. Some
// gateways send only a total, some send nothing at all.
function normalizeUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const input = number(
    raw.prompt_tokens ?? raw.input_tokens ?? raw.promptTokenCount,
  );
  const output = number(
    raw.completion_tokens ?? raw.output_tokens ?? raw.candidatesTokenCount,
  );
  let total = number(raw.total_tokens ?? raw.totalTokenCount);
  if (total === null && input !== null && output !== null)
    total = input + output;
  if (input === null && output === null && total === null) return null;
  return { input, output, total };
}

const quotaStatus = (status) => status === 402 || status === 429;
const quotaMessage = (message) =>
  /\b(?:402|429)\b|quota|rate.?limit|exhausted|insufficient.*credit|out of credit/i.test(
    String(message || ""),
  );

// A bad timestamp (provider reply, restored state) must never crash
// accounting or land usage in a "NaN-NaN-NaN" day: fall back to now.
const validDate = (at) => {
  const date = at instanceof Date ? at : new Date(at);
  return Number.isFinite(date.getTime()) ? date : new Date();
};

const dayKey = (at = new Date()) => {
  const date = validDate(at);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const emptyDay = () => ({
  requests: 0,
  knownRequests: 0,
  input: 0,
  output: 0,
  total: 0,
});

// Record one finished provider request against one key. `usage` is the raw
// provider object or null when the provider reported nothing.
function recordUsage(
  state,
  { provider, keyId, model, usage, at, keepModelSince },
) {
  const when = at ? validDate(at) : new Date();
  const next = structuredClone(state || {});
  next.days ??= {};
  const day = dayKey(when);
  // Keep a month of days; older accounting is dropped, keys are not.
  for (const name of Object.keys(next.days))
    if (name < dayKey(new Date(when.getTime() - 31 * 864e5)))
      delete next.days[name];
  const bucket = ((next.days[day] ??= {})[`${provider}:${keyId}`] ??=
    emptyDay());
  bucket.requests += 1;
  const known = normalizeUsage(usage);
  if (known) {
    bucket.knownRequests += 1;
    if (known.input !== null) bucket.input += known.input;
    if (known.output !== null) bucket.output += known.output;
    if (known.total !== null) bucket.total += known.total;
    bucket.lastUsage = known;
  }
  bucket.lastModel = model || bucket.lastModel || "";
  bucket.lastAt = when.toISOString();
  // Rolling TPM needs the time of each known total, not just day buckets.
  // Only a total the provider reported (or input + output) is recorded;
  // unknown usage adds no event, so TPM stays unknown instead of guessed.
  // TPM only needs the last minute; keep ten so a quiet spell still
  // reads as a real 0. Day totals above are kept for a month.
  const cutoff = when.getTime() - 600e3;
  next.usageEvents = (
    Array.isArray(next.usageEvents) ? next.usageEvents : []
  ).filter((event) => {
    const time = Date.parse(event?.at);
    return Number.isFinite(time) && time >= cutoff;
  });
  if (known && known.total !== null) {
    next.usageEvents.push({
      at: when.toISOString(),
      provider,
      keyId,
      model: model || "",
      total: known.total,
    });
  }
  if (next.usageEvents.length > 5000)
    next.usageEvents = next.usageEvents.slice(-5000);
  // Side usage (text-to-speech on the same key) is not the model the
  // person is working with; it must not reset "model since".
  if (!keepModelSince) {
    next.modelSince ??= {};
    const sinceKey = `${provider}:${model || ""}:${keyId}`;
    if (next.modelSince.key !== sinceKey)
      next.modelSince = { key: sinceKey, at: when.toISOString() };
  }
  return next;
}

function recordSwitch(state, { provider, model, from, to, at }) {
  const next = structuredClone(state || {});
  const when = (at ? validDate(at) : new Date()).toISOString();
  next.switches = [
    ...(next.switches || []),
    {
      at: when,
      provider,
      model: model || "",
      from,
      to,
    },
  ].slice(-50);
  next.modelSince = {
    key: `${provider}:${model || ""}:${to}`,
    at: when,
  };
  return next;
}

// Used tokens for one key over all kept days (quota limits are not daily
// unless the person says so; the limit is compared with tracked use).
function usedFor(state, provider, keyId) {
  let total = 0,
    requests = 0,
    knownRequests = 0;
  for (const day of Object.values(state?.days || {})) {
    const bucket = day[`${provider}:${keyId}`];
    if (!bucket) continue;
    total += bucket.total || 0;
    requests += bucket.requests || 0;
    knownRequests += bucket.knownRequests || 0;
  }
  return { total, requests, knownRequests };
}

function todayFor(state, provider, keyIds, at = new Date()) {
  const day = state?.days?.[dayKey(at)] || {};
  const out = { requests: 0, knownRequests: 0, input: 0, output: 0, total: 0 };
  for (const keyId of keyIds) {
    const bucket = day[`${provider}:${keyId}`];
    if (!bucket) continue;
    for (const field of Object.keys(out)) out[field] += bucket[field] || 0;
  }
  return out;
}

// Tokens per minute for one exact provider + key + model, over the rolling
// last 60 seconds: (at - 60s, at]. `tpm` is null when no known usage event
// for that exact combo exists at or before `at`; once one is known, an empty
// window is a real 0. `events` counts the events inside the window.
function tpmFor(state, { provider, keyId, model, at } = {}) {
  const when = at ? new Date(at) : new Date();
  const end = Number.isFinite(when.getTime()) ? when.getTime() : Date.now();
  const start = end - 60e3;
  let known = false;
  let events = 0;
  let tpm = 0;
  for (const event of Array.isArray(state?.usageEvents)
    ? state.usageEvents
    : []) {
    if (
      event?.provider !== provider ||
      event?.keyId !== keyId ||
      (event?.model || "") !== (model || "") ||
      typeof event?.total !== "number" ||
      !Number.isFinite(event.total) ||
      event.total < 0
    )
      continue;
    const time = Date.parse(event.at);
    if (!Number.isFinite(time) || time > end) continue;
    known = true;
    if (time > start) {
      events += 1;
      tpm += event.total;
    }
  }
  return { tpm: known ? tpm : null, known, events };
}

// TPM limit for one key: the key's own limit first, then the per-model
// limit from config. Only a positive number counts; anything else is no
// limit, never a guessed one.
function tpmLimitFor(key, config, model) {
  const positive = (value) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : null;
  return positive(key?.tpmLimit) ?? positive(config?.tpmLimits?.[model]);
}

// Left is only honest against a limit the person set. No limit, no number.
function quotaLeft(limit, used) {
  if (typeof limit !== "number" || !Number.isFinite(limit) || !(limit > 0))
    return null;
  return Math.max(0, limit - used);
}

// Context left needs both a known context size and a known last input size.
function contextState(contextSize, lastInput) {
  if (
    typeof contextSize !== "number" ||
    !Number.isFinite(contextSize) ||
    !(contextSize > 0) ||
    typeof lastInput !== "number" ||
    !Number.isFinite(lastInput) ||
    lastInput < 0
  )
    return null;
  const left = Math.max(0, contextSize - lastInput);
  return {
    size: contextSize,
    used: Math.min(lastInput, contextSize),
    left,
    percentLeft: Math.round((left / contextSize) * 100),
  };
}

// Next ready key of the same provider after the active one, in list order.
// Keys that hit their limit in this session are skipped; nothing here ever
// crosses to another provider.
function nextReadyKey(keys, activeId, exhausted = []) {
  if (!Array.isArray(keys) || keys.length < 2) return null;
  const at = keys.findIndex((key) => key.id === activeId);
  for (let step = 1; step <= keys.length; step++) {
    const key = keys[(at + step) % keys.length];
    // A key whose own limit is used up (left === 0) is never next.
    if (key.id !== activeId && key.left !== 0 && !exhausted.includes(key.id))
      return key;
  }
  return null;
}

// Run one request; on a quota/rate-limit refusal, rotate to the next key of
// the same provider and retry, once per key, only when auto-switch is on.
// `attempt(key)` resolves with the reply or throws { status } / an Error
// whose message names the limit. Returns { value, key, switches }.
async function withKeyRotation({
  keys,
  activeId,
  autoSwitch,
  attempt,
  onSwitch,
}) {
  let current = keys.find((key) => key.id === activeId) || keys[0];
  const exhausted = [];
  const switches = [];
  while (true) {
    try {
      const value = await attempt(current);
      return { value, key: current, switches };
    } catch (error) {
      const limited =
        quotaStatus(error?.status) || quotaMessage(error?.message);
      if (!limited || !autoSwitch) throw error;
      exhausted.push(current.id);
      const next = nextReadyKey(keys, current.id, exhausted);
      if (!next) throw error;
      switches.push({ from: current.id, to: next.id });
      onSwitch?.(current, next);
      current = next;
    }
  }
}

module.exports = {
  normalizeUsage,
  quotaStatus,
  quotaMessage,
  dayKey,
  recordUsage,
  recordSwitch,
  usedFor,
  todayFor,
  tpmFor,
  tpmLimitFor,
  quotaLeft,
  contextState,
  nextReadyKey,
  withKeyRotation,
};
