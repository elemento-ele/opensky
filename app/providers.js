const { languageCode } = require("./languages");
const { localModel, studioId } = require("./local-services");
const { normalizeBaseUrl } = require("./gateway-url");
// “clicks” is from earlier versions. Settings no longer offers it.
const reviewModes = ["matters", "all", "never"];
// Earlier versions also had “clicks”, or saved no answer at all. Both ask only
// when it matters, like a new setup.
const reviewLevel = (config) =>
  reviewModes.includes(config.reviewMode) ? config.reviewMode : "matters";
// 0.8.0 saved “all” for everyone, so it doesn't show what somebody wants. Move
// it once. `asksLess` is false until the bar has said so, and true after that or
// after any choice in Settings, which then stays.
const askLess = (config) =>
  config.reviewMode === "all" && config.asksLess === undefined
    ? { ...config, reviewMode: "matters", asksLess: false }
    : config;
// Opening the bar starts listening, unless someone turned that off. A live
// conversation sends sound and the screen away, so there it waits for a yes.
const listensOnOpen = (config, { voiceHere, direct }) =>
  config.voice !== false && (config.autoListen ?? (voiceHere && !direct));
const names = {
  openai: "OpenAI",
  google: "Google",
  api: "OpenAI",
  vercel: "Vercel AI Gateway",
  deepseek: "DeepSeek",
  custom: "OpenAI-compatible API",
  openrouter: "OpenRouter",
  trustedrouter: "TrustedRouter",
  routerlive: "OpenRouter",
  gemini: "Google",
};
// Two ways to use one service share its key.
const slots = {
  openai: "secret",
  google: "geminiSecret",
  api: "secret",
  vercel: "gatewaySecret",
  deepseek: "deepseekSecret",
  custom: "customSecret",
  openrouter: "routerSecret",
  trustedrouter: "trustedRouterSecret",
  routerlive: "routerSecret",
  gemini: "geminiSecret",
};
const variables = {
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  api: "OPENAI_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  trustedrouter: "TRUSTEDROUTER_API_KEY",
  routerlive: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
};
// Read only the provider settings we use. Keep credentials out of the
// environment inherited by helpers, browsers and other apps we start.
function takeProviderEnvironment(env) {
  const settings = Object.create(null);
  const names = new Set(Object.values(variables));
  for (const name of [...names, "OPENSKY_CUSTOM_BASE_URL", "OPENSKY_MODEL"]) {
    if (env[name] !== undefined) settings[name] = env[name];
  }
  // Windows names are case-insensitive. A spread copy of process.env isn't.
  for (const name of Object.keys(env)) {
    if (names.has(name.toUpperCase()) || /_API_KEY$/i.test(name))
      delete env[name];
  }
  return settings;
}
const liveModels = {
  gemini: ["gemini-4-live", "gemini-3.8-live"],
  routerlive: ["google/gemini-3.8-live"],
};
// Button names make Gemini Live click worse. Where several buttons share a
// name, it often picks the wrong one. MiniCPM can't click at all.
const sharesNames = (id) => id !== "gemini" && id !== "minicpm";
const defaults = {
  openai: "gpt-6.1-terra",
  google: "gemini-4-neon",
  api: "gpt-realtime-2.1",
  vercel: "openai/gpt-6.1-terra",
  deepseek: "deepseek-flash",
  custom: "",
  openrouter: "openai/gpt-6.1-terra",
  trustedrouter: "anthropic/claude-haiku-5.5",
  gemini: liveModels.gemini[0],
  routerlive: liveModels.routerlive[0],
  here: "qwen3-vl-2b",
  ollama: "qwen3-vl:2b-instruct",
  studio: "",
  minicpm: "MiniCPM-o 4.5",
  chatgpt: "",
};

// Keep existing fallback priority so adding another key does not reroute requests.
function availableKey(config, env = process.env) {
  return [
    "gemini",
    "api",
    "openrouter",
    "vercel",
    "deepseek",
    "trustedrouter",
  ].find((id) => env[variables[id]] || savedKeys(config, slots[id]).length);
}
function modelSettings(config, env = process.env) {
  return {
    ...defaults,
    ollama: config.model || defaults.ollama,
    api: env.OPENSKY_MODEL || defaults.api,
    ...config.models,
  };
}
// A custom key only applies to its configured root, including any tenant path.
function customEnvRoot(env) {
  if (!env.OPENSKY_CUSTOM_API_KEY || !env.OPENSKY_CUSTOM_BASE_URL) return "";
  try {
    return normalizeBaseUrl(env.OPENSKY_CUSTOM_BASE_URL);
  } catch {
    return "";
  }
}
// A key set on the computer comes before a saved one, unless somebody entered
// theirs while it was set. Two ways to use one service still share that choice.
function activeVariable(id, config, env) {
  if (
    id === "custom" &&
    (!config.customBaseUrl || config.customBaseUrl !== customEnvRoot(env))
  )
    return null;
  const slot = slots[id];
  if (savedKeys(config, slot).length && config.enteredKeys?.includes(slot))
    return null;
  return env[variables[id]] ? variables[id] : null;
}
// Without the saved key, the one set on the computer counts again.
function forgetKey(config, slot) {
  const { [slot]: _, enteredKeys = [], ...next } = config;
  const rest = enteredKeys.filter((name) => name !== slot);
  if (next.apiKeys?.[slot]) {
    next.apiKeys = { ...next.apiKeys };
    delete next.apiKeys[slot];
  }
  if (next.activeKeys?.[slot]) {
    next.activeKeys = { ...next.activeKeys };
    delete next.activeKeys[slot];
  }
  return rest.length ? { ...next, enteredKeys: rest } : next;
}
function credentials(config, env = process.env) {
  const result = Object.fromEntries(
    Object.keys(slots).map((id) => [
      id,
      {
        saved: Boolean(
          config[slots[id]] || config.apiKeys?.[slots[id]]?.length,
        ),
        env: activeVariable(id, config, env),
      },
    ]),
  );
  result.custom.envBaseUrl = customEnvRoot(env);
  return result;
}
// Several keys can be saved for one service. They live encrypted in the
// main process config like the single key always did; windows only ever
// see names, limits and which one is active. The old single slot is Key 1.
function savedKeys(config, slot) {
  const list = config.apiKeys?.[slot];
  if (Array.isArray(list) && list.length) return list;
  if (config[slot])
    return [
      {
        id: "key-1",
        name: "Key 1",
        secret: config[slot],
        limit: null,
        tpmLimit: null,
      },
    ];
  return [];
}
function activeKeyId(config, slot) {
  const list = savedKeys(config, slot);
  const wanted = config.activeKeys?.[slot];
  return list.some((key) => key.id === wanted) ? wanted : list[0]?.id || null;
}
// Names and limits only. Never a secret, never a fingerprint of one.
function keyMetadata(config, id, env = process.env) {
  if (!Object.hasOwn(slots, id)) return [];
  const slot = slots[id];
  const variable = activeVariable(id, config, env);
  const active = activeKeyId(config, slot);
  const list = savedKeys(config, slot).map((key) => ({
    id: key.id,
    name: key.name || key.id,
    limit: typeof key.limit === "number" && key.limit > 0 ? key.limit : null,
    tpmLimit:
      typeof key.tpmLimit === "number" && key.tpmLimit > 0
        ? key.tpmLimit
        : null,
    active: !variable && key.id === active,
    source: "saved",
  }));
  if (variable)
    list.unshift({
      id: "env",
      name: "Key from " + variable,
      limit: null,
      active: true,
      source: "env",
    });
  return list;
}
function decryptKey(id, config, storage, value) {
  if (!value) return "";
  const secret = storage.decryptString(Buffer.from(value, "base64"));
  if (id !== "custom") return secret;
  // Also check at use time in case the preferences file was edited directly.
  const prefix = config.customBaseUrl + "\n";
  return secret.startsWith(prefix) ? secret.slice(prefix.length) : "";
}
function readKeyEntry(id, config, storage, env, keyId) {
  if (!Object.hasOwn(slots, id)) return null;
  if (keyId === "env") {
    const variable = activeVariable(id, config, env) || variables[id];
    return env[variable] || "";
  }
  const slot = slots[id];
  const entry = savedKeys(config, slot).find((key) => key.id === keyId);
  return entry ? decryptKey(id, config, storage, entry.secret) : "";
}
function readKey(id, config, storage, env = process.env) {
  if (!Object.hasOwn(slots, id)) return null;
  const variable = activeVariable(id, config, env);
  if (variable) return env[variable];
  const slot = slots[id];
  return readKeyEntry(id, config, storage, env, activeKeyId(config, slot));
}
function checkKeyFormat(id, key) {
  if (id !== "trustedrouter" && id !== "custom" && key.startsWith("sk-tr-v1-"))
    throw Error("Choose TrustedRouter for this key.");
  if (id !== "vercel" && id !== "custom" && /^vck[_-]/.test(key))
    throw Error("Choose Vercel AI Gateway for this key.");
  if (id === "vercel" && /^(sk-|AIza|AQ\.|vcp_)/.test(key))
    throw Error("Use a Vercel AI Gateway API key.");
  if (
    ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
    key.startsWith("sk-or-")
  )
    throw Error("Choose OpenRouter for this key.");
  if (["deepseek", "trustedrouter"].includes(id) && key.startsWith("sk-proj-"))
    throw Error("Choose OpenAI for this key.");
  if (slots[id] === "routerSecret" && !key.startsWith("sk-or-"))
    throw Error("Use an OpenRouter key beginning with sk-or-.");
  if (["gemini", "google"].includes(id) && key.startsWith("sk-"))
    throw Error("Use a Gemini API key from Google AI Studio.");
  if (
    ["openai", "api", "deepseek", "trustedrouter"].includes(id) &&
    /^(AIza|AQ\.)/.test(key)
  )
    throw Error("Choose Google for this key.");
}
function encryptKey(id, config, storage, key) {
  if (
    !storage.isEncryptionAvailable() ||
    (typeof storage.getSelectedStorageBackend === "function" &&
      storage.getSelectedStorageBackend() === "basic_text")
  )
    throw Error(
      id === "custom"
        ? "Unlock the system key store or set both OPENSKY_CUSTOM_BASE_URL and OPENSKY_CUSTOM_API_KEY."
        : "Unlock the system key store or set " + variables[id] + ".",
    );
  const secret = id === "custom" ? config.customBaseUrl + "\n" + key : key;
  return storage.encryptString(secret).toString("base64");
}
const cleanLimit = (limit) => {
  if (limit === null || limit === undefined || limit === "") return null;
  const value = Number(limit);
  if (!Number.isInteger(value) || value <= 0 || value > 1e12)
    throw Error("Set a token limit above zero, or leave it empty.");
  return value;
};
const cleanName = (name, fallback) => {
  const text = typeof name === "string" ? name.trim().slice(0, 40) : "";
  return text || fallback;
};
// Add a key for a service, or activate it again if it is already saved.
// The new key becomes active, like entering a key always did.
function addApiKey(
  config,
  id,
  { key, name, limit } = {},
  storage,
  env = process.env,
) {
  if (!Object.hasOwn(slots, id)) throw Error("Unknown connection.");
  const value = typeof key === "string" ? key.trim() : "";
  if (!value) throw Error("Enter your " + names[id] + " API key.");
  checkKeyFormat(id, value);
  const slot = slots[id];
  const list = savedKeys(config, slot).map((entry) => ({ ...entry }));
  const existing = list.find(
    (entry) => decryptKey(id, config, storage, entry.secret) === value,
  );
  let entry = existing;
  // Key ids are never reused: usage is recorded against them, so a new key
  // taking a removed key's id would inherit that key's token counts. The
  // sequence only moves forward and survives removing every key.
  const highest = list.reduce((max, item) => {
    const number = /^key-(\d+)$/.exec(item.id || "")?.[1];
    return Math.max(max, number ? Number(number) : 0);
  }, 0);
  // Keys removed before the sequence existed still have usage recorded
  // against their ids; never hand one of those ids to a new key either.
  let recorded = 0;
  const seenId = (provider, keyId) => {
    if (provider !== slot) return;
    const number = /^key-(\d+)$/.exec(keyId || "")?.[1];
    if (number) recorded = Math.max(recorded, Number(number));
  };
  for (const day of Object.values(config.tokenUsage?.days || {}))
    for (const bucket of Object.keys(day || {})) {
      const at = bucket.lastIndexOf(":");
      if (at > 0) seenId(bucket.slice(0, at), bucket.slice(at + 1));
    }
  for (const event of config.tokenUsage?.usageEvents || [])
    seenId(event?.provider, event?.keyId);
  for (const entry of config.tokenUsage?.switches || []) {
    seenId(entry?.provider, entry?.from);
    seenId(entry?.provider, entry?.to);
  }
  const savedSeq = config.apiKeySeq?.[slot];
  let seq = Math.max(
    highest,
    recorded,
    Number.isInteger(savedSeq) && savedSeq > 0 ? savedSeq : 0,
  );
  if (!entry) {
    seq += 1;
    entry = {
      id: "key-" + seq,
      name: cleanName(name, "Key " + seq),
      secret: encryptKey(id, config, storage, value),
      limit: cleanLimit(limit),
      tpmLimit: null,
    };
    list.push(entry);
  } else {
    if (name !== undefined) entry.name = cleanName(name, entry.name);
    if (limit !== undefined) entry.limit = cleanLimit(limit);
  }
  const next = {
    ...config,
    apiKeys: { ...config.apiKeys, [slot]: list },
    activeKeys: { ...config.activeKeys, [slot]: entry.id },
    apiKeySeq: { ...config.apiKeySeq, [slot]: seq },
  };
  // A key somebody entered wins over one set on the computer.
  if (env[variables[id]] && !next.enteredKeys?.includes(slot))
    next.enteredKeys = [...(next.enteredKeys ?? []), slot];
  return next;
}
function updateApiKey(config, id, keyId, patch = {}) {
  if (!Object.hasOwn(slots, id)) throw Error("Unknown connection.");
  const slot = slots[id];
  const list = savedKeys(config, slot).map((entry) => ({ ...entry }));
  const entry = list.find((item) => item.id === keyId);
  if (!entry) throw Error("That key is no longer saved.");
  if (patch.name !== undefined) entry.name = cleanName(patch.name, entry.name);
  if (patch.limit !== undefined) entry.limit = cleanLimit(patch.limit);
  if (patch.tpmLimit !== undefined) entry.tpmLimit = cleanLimit(patch.tpmLimit);
  return { ...config, apiKeys: { ...config.apiKeys, [slot]: list } };
}
function removeApiKey(config, id, keyId) {
  if (!Object.hasOwn(slots, id)) throw Error("Unknown connection.");
  const slot = slots[id];
  const before = savedKeys(config, slot);
  if (!before.some((entry) => entry.id === keyId))
    throw Error("That key is no longer saved.");
  const list = before.filter((entry) => entry.id !== keyId);
  // Only losing the active key moves activation, to the first key left.
  const active =
    activeKeyId(config, slot) === keyId
      ? list[0]?.id || null
      : activeKeyId(config, slot);
  let next = {
    ...config,
    apiKeys: { ...config.apiKeys, [slot]: list },
    activeKeys: { ...config.activeKeys, [slot]: active },
  };
  if (!list.length) next = forgetKey(next, slot);
  return next;
}
function setActiveApiKey(config, id, keyId, env = process.env) {
  if (!Object.hasOwn(slots, id)) throw Error("Unknown connection.");
  const slot = slots[id];
  if (keyId === "env") {
    // The bar lists the env key only while it is the active one, so
    // pressing it is a no-op, never an error. If a saved key was entered
    // over it, activating hands back to the env key.
    if (activeVariable(id, config, env)) return config;
    if (!env[variables[id]]) throw Error("That key is no longer saved.");
    const enteredKeys = (config.enteredKeys ?? []).filter(
      (name) => name !== slot,
    );
    const next = { ...config };
    if (enteredKeys.length) next.enteredKeys = enteredKeys;
    else delete next.enteredKeys;
    return next;
  }
  if (!savedKeys(config, slot).some((entry) => entry.id === keyId))
    throw Error("That key is no longer saved.");
  // Already the active key (and no env key is overriding it): no-op.
  if (activeKeyId(config, slot) === keyId && !activeVariable(id, config, env))
    return config;
  const next = {
    ...config,
    activeKeys: { ...config.activeKeys, [slot]: keyId },
  };
  if (env[variables[id]] && !next.enteredKeys?.includes(slot))
    next.enteredKeys = [...(next.enteredKeys ?? []), slot];
  return next;
}

function validModel(id, model) {
  if (typeof model !== "string") return false;
  if (id === "studio") return studioId(model);
  if (id === "minicpm" || id === "here") return model === defaults[id];
  // A custom ID is sent as a JSON string. Gateways can use names like @org/model+vision.
  if (id === "custom")
    return !!model.trim() && /^[^\p{Cc}]{1,256}$/u.test(model);
  return /^[~a-zA-Z0-9._:/-]{1,160}$/.test(model);
}
function saveConfig(config, prefs, storage, env = process.env) {
  const { provider: id, model, key, remove } = prefs;
  if (!Object.hasOwn(defaults, id)) throw Error("Unknown connection.");
  if (!validModel(id, model)) throw Error("Choose a model first.");
  if (id === "ollama" && !localModel(model))
    throw Error("Use a locally installed model.");
  if (liveModels[id] && !liveModels[id].includes(model))
    throw Error("Select a supported Gemini Live model.");
  // Settings resubmits the previous approval level on every save. A new
  // connection or custom API root must not inherit it silently.
  const customRoot = id === "custom" ? normalizeBaseUrl(prefs.baseUrl) : null;
  const connectionChanged =
    !!config.provider &&
    (id !== config.provider ||
      (id === "custom" && customRoot !== config.customBaseUrl));
  let next = {
    ...config,
    provider: id,
    models: { ...config.models, [id]: model },
    slow: !!prefs.slow,
    reviewMode: reviewModes.includes(prefs.reviewMode)
      ? prefs.reviewMode
      : reviewLevel(config),
    shareControls: sharesNames(id) && prefs.shareControls === true,
    localVoice:
      id === "chatgpt" && typeof prefs.localVoice === "boolean"
        ? prefs.localVoice
        : !!config.localVoice,
    speed:
      id === "chatgpt"
        ? ["priority", "ultrafast"].includes(prefs.speed)
          ? prefs.speed
          : ""
        : config.speed,
    language: languageCode(prefs.language ?? config.language),
    preferences: prefs.preferences.slice(0, 3000),
    onboarded: true,
    autoListen:
      typeof prefs.autoListen === "boolean"
        ? prefs.autoListen
        : config.autoListen,
  };
  if (connectionChanged && next.reviewMode === "never")
    next.reviewMode = "matters";
  if (id === "custom") {
    next.customBaseUrl = customRoot;
    if (config.customBaseUrl !== next.customBaseUrl) {
      next = forgetKey(next, slots.custom);
      if (config.customBaseUrl) next.shareControls = false;
      if (config.customBaseUrl) next.autoListen = false;
    }
  }
  if (slots[id]) {
    const slot = slots[id];
    if (remove) next = forgetKey(next, slot);
    if (key) {
      // Someone who enters a key wants that one active. Earlier keys for
      // the same service stay saved for auto-switching.
      next = addApiKey(next, id, { key }, storage, env);
    }
    if (
      id !== "custom" &&
      !env[variables[id]] &&
      !savedKeys(next, slot).length &&
      !remove
    )
      throw Error("Enter your " + names[id] + " API key.");
    if (remove && !key) next.autoListen = false;
  }
  return next;
}
function codexModels(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (m) =>
        validModel("chatgpt", m?.model) &&
        hasCapability(m.inputModalities, "image") &&
        !m.hidden,
    )
    .map((m) => ({
      id: m.model,
      audio: m.inputModalities.includes("audio"),
      preferred: m.isDefault === true,
      tiers: (Array.isArray(m.serviceTiers) ? m.serviceTiers : [])
        .filter((t) => ["priority", "ultrafast"].includes(t?.id))
        .map((t) => ({
          id: t.id,
          name: typeof t.name === "string" ? t.name : t.id,
        })),
    }))
    .sort(
      (a, b) =>
        Number(b.audio) - Number(a.audio) ||
        Number(b.preferred) - Number(a.preferred),
    );
}
// One malformed catalog entry should not hide the other models. Strings also
// have includes(), but only an array can declare individual capabilities.
function hasCapability(list, name) {
  return Array.isArray(list) && list.includes(name);
}
function routerModels(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (m) =>
        validModel("openrouter", m?.id) &&
        hasCapability(m.architecture?.input_modalities, "image") &&
        hasCapability(m.supported_parameters, "tools") &&
        !m.id.endsWith(":batch"),
    )
    .map((m) => ({
      id: m.id,
      audio: m.architecture.input_modalities.includes("audio"),
      ...(typeof m.context_length === "number" &&
      Number.isFinite(m.context_length) &&
      m.context_length > 0
        ? { context: m.context_length }
        : {}),
    }))
    .sort(
      (a, b) => Number(b.audio) - Number(a.audio) || a.id.localeCompare(b.id),
    );
}
module.exports = {
  takeProviderEnvironment,
  availableKey,
  modelSettings,
  credentials,
  readKey,
  readKeyEntry,
  savedKeys,
  activeKeyId,
  keyMetadata,
  addApiKey,
  updateApiKey,
  removeApiKey,
  setActiveApiKey,
  names,
  saveConfig,
  forgetKey,
  validModel,
  hasCapability,
  codexModels,
  routerModels,
  liveModels,
  sharesNames,
  defaults,
  slots,
  reviewModes,
  reviewLevel,
  askLess,
  listensOnOpen,
};
