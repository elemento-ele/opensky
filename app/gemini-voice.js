// Gemini text-to-speech for short spoken replies. This only turns text the
// caller already decided to show into audio; it never speaks secrets, and
// every failure comes back as { ok: false, error } instead of throwing, so
// voice can fail without breaking the reply itself.

const DEFAULT_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const DEFAULT_VOICE = "Kore";
const MAX_SPEAK_CHARS = 500;

// Secret shapes that must never be read aloud or sent for speech: provider
// key prefixes, and password / OTP / token / API-key values. Plain mentions
// ("password wrong hai", "token khatam") carry no value and stay speakable.
// Swear words are not filtered; the person asked for their own replies as-is.
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{4,}/,
  /AIza[A-Za-z0-9_-]{4,}/,
  /\b(?:password|otp|token|api[_ -]?key|secret)\b\s*(?:is|:|=)\s*\S+/i,
  /\botp\b[^0-9]{0,20}\d{4,8}\b/i,
  /\bbearer\s+[A-Za-z0-9._-]{8,}/i,
];

function shouldSpeak(text, { enabled } = {}) {
  if (enabled === false) return false;
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_SPEAK_CHARS) return false;
  return !SECRET_PATTERNS.some((pattern) => pattern.test(trimmed));
}

const cleanError = (error, key) => {
  let message = String(error?.message || error || "Gemini voice failed");
  if (key) message = message.split(key).join("[key]");
  return message.slice(0, 300) || "Gemini voice failed";
};

// Speak `text` with a Gemini TTS model. Resolves with the raw PCM audio as
// base64 plus its mime type and the provider's usage metadata, or with
// { ok: false, error }. Never throws and never puts the key in an error.
async function speakText(text, { key, model, fetchImpl, voice } = {}) {
  try {
    if (!key || typeof key !== "string")
      return { ok: false, error: "Gemini API key missing" };
    if (!shouldSpeak(text))
      return { ok: false, error: "Text is not speakable" };
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== "function")
      return { ok: false, error: "Fetch is not available" };

    const name = model || DEFAULT_TTS_MODEL;
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      `${encodeURIComponent(name)}:generateContent`;
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: text.trim() }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice || DEFAULT_VOICE },
            },
          },
        },
      }),
    };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) {
      try {
        init.signal = AbortSignal.timeout(15e3);
      } catch {
        // No timeout signal on this runtime; the request still goes out.
      }
    }

    const response = await doFetch(url, init);
    let data = null;
    try {
      data = await response?.json?.();
    } catch {
      data = null;
    }
    if (!response?.ok) {
      const detail = data?.error?.message;
      const status = response?.status ? ` (${response.status})` : "";
      return {
        ok: false,
        error: cleanError(
          detail
            ? `Gemini voice failed${status}: ${detail}`
            : `Gemini voice failed${status}`,
          key,
        ),
      };
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const audio = parts
      .map((part) => part?.inlineData || part?.inline_data)
      .find((inline) => inline?.data);
    if (!audio) return { ok: false, error: "Gemini voice returned no audio" };
    return {
      ok: true,
      pcmBase64: audio.data,
      mimeType: audio.mimeType || audio.mime_type || null,
      usage: data?.usageMetadata || null,
    };
  } catch (error) {
    return { ok: false, error: cleanError(error, key) };
  }
}

// Split into short speakable chunks so the first sound starts after the
// first sentence, not after the whole reply is synthesized.
function speechChunks(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const parts = clean.match(/[^.!?\n]+[.!?]?/g) || [clean];
  const chunks = [];
  for (const part of parts) {
    const piece = part.trim();
    if (!piece) continue;
    if (piece.length <= 90) chunks.push(piece);
    else
      for (let i = 0; i < piece.length; i += 90)
        chunks.push(piece.slice(i, i + 90).trim());
  }
  return chunks.filter(Boolean);
}
const phraseCache = new Map();
// Stream TTS: fetch chunks in parallel, emit in order as each is ready.
// onChunk({pcmBase64, rate, first}) per chunk; resolves {ok, chunks,
// firstAudioMs}. Failure of one chunk never blocks the rest or the task.
async function speakStream(text, options = {}, onChunk = () => {}) {
  const started = Date.now();
  const chunks = speechChunks(text);
  if (!chunks.length) return { ok: false, error: "Text is not speakable" };
  const jobs = chunks.map((chunk) => {
    const cacheKey = chunk.toLowerCase();
    if (phraseCache.has(cacheKey))
      return Promise.resolve({
        ok: true,
        pcmBase64: phraseCache.get(cacheKey),
        cached: true,
      });
    return speakText(chunk, options).then((result) => {
      if (result?.ok && chunk.length <= 30)
        phraseCache.set(cacheKey, result.pcmBase64);
      return result;
    });
  });
  let firstAudioMs = null,
    ok = 0;
  for (const job of jobs) {
    const result = await job.catch(() => null);
    if (!result?.ok) continue;
    ok++;
    if (firstAudioMs === null) firstAudioMs = Date.now() - started;
    onChunk({
      pcmBase64: result.pcmBase64,
      rate: 24000,
      first: ok === 1,
      usage: result.usage || null,
    });
  }
  return { ok: ok > 0, chunks: ok, firstAudioMs };
}

module.exports = {
  DEFAULT_TTS_MODEL,
  DEFAULT_VOICE,
  MAX_SPEAK_CHARS,
  shouldSpeak,
  speakText,
  speechChunks,
  speakStream,
};
