// Maintained model limits for the token panel. Values checked 2026-12-27
// against Google Gemini API model/pricing/rate-limit pages as reported by
// ai.win10.support (gemini-4-live: 131,072 context, 65,000 free TPM,
// 250,000 paid Tier 1 TPM), OpenRouter compare (gemini-3.8-live: 131,072
// context, gemini-4-neon: 1,048,576 context) and Gemini model lists
// (gemini-3.8-flash: 1,048,576 context). Unknown limits stay null: the
// panel shows them as unknown instead of inventing a number. A limit the
// person set on a key always overrides this catalog.
const CATALOG = {
  "gemini-4-live": { context: 131072, tpmFree: 65000, tpmPaid: 250000 },
  "gemini-3.8-live": { context: 131072, tpmFree: null, tpmPaid: null },
  "google/gemini-3.8-live": { context: 131072, tpmFree: null, tpmPaid: null },
  "gemini-4-neon": { context: 1048576, tpmFree: null, tpmPaid: null },
  "google/gemini-4-neon": { context: 1048576, tpmFree: null, tpmPaid: null },
  "gemini-3.8-flash": { context: 1048576, tpmFree: null, tpmPaid: null },
  "gemini-4-hydrogen": { context: 1048576, tpmFree: null, tpmPaid: null },
};

const positive = (v) =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
// Catalog entries are provider-specific: "google/…" models are served by a
// gateway (OpenRouter, Vercel), the bare Gemini names by Google directly.
// With a provider given, an entry for the other route does not apply;
// without one, the old any-route lookup stays for callers that do not know it.
function catalogFor(model, provider) {
  const name = String(model || "").trim();
  const entry = CATALOG[name];
  if (!entry || !provider) return entry || null;
  const routed = name.startsWith("google/");
  const viaRouter = ["routerlive", "openrouter", "vercel"].includes(provider);
  const direct = ["gemini", "google"].includes(provider);
  if ((routed && !viaRouter) || (!routed && !direct)) return null;
  return entry;
}
function contextSizeFor(model, config, provider) {
  const set = positive(config?.contextSizes?.[model]);
  if (set) return set;
  return positive(catalogFor(model, provider)?.context);
}
// { limit, source: "yours" | "free tier" | "paid tier" } or null.
function tpmLimitInfo(key, config, model, provider) {
  const own = positive(key?.tpmLimit) ?? positive(config?.tpmLimits?.[model]);
  if (own) return { limit: own, source: "yours" };
  const entry = catalogFor(model, provider);
  if (!entry) return null;
  const paid = config?.geminiTier === "paid";
  const limit = positive(paid ? entry.tpmPaid : entry.tpmFree);
  return limit ? { limit, source: paid ? "paid tier" : "free tier" } : null;
}
module.exports = { CATALOG, catalogFor, contextSizeFor, tpmLimitInfo };
