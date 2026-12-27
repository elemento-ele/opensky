// Single voice only. Miko heard two voices at once: Gemini Live native
// audio spoke the reply, then queued TTS spoke it again (the old guard
// only suppressed TTS enqueued within 15s after Live, and never
// cancelled TTS already queued when Live started). This arbiter owns
// the one voice path: Live wins, TTS echo is dropped, the same reply
// is spoken once, and a new reply / barge-in makes old TTS stale.
function createVoiceGuard({ liveWindowMs = 60_000, dedupeMs = 30_000 } = {}) {
  let liveAt = 0;
  let liveActive = false;
  let generation = 0;
  const spoken = new Map(); // normalized text -> at
  const norm = (text) =>
    String(text || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  return {
    // A Live audio chunk arrived. first=true means: stop any TTS
    // playback/queue now, then play Live. Later chunks just play.
    liveChunk(now = Date.now()) {
      const first = !liveActive || now - liveAt > 3000;
      liveActive = true;
      liveAt = now;
      if (first) generation++; // queued TTS is stale
      return { first, generation };
    },
    liveEnded() {
      liveActive = false;
    },
    // Returns a generation token if this TTS may speak, else false.
    // Exact dictated speech still speaks (it is the person's words),
    // but it takes the single path: old TTS becomes stale.
    ttsAllowed(text, { exact = false, now = Date.now() } = {}) {
      const key = norm(text);
      if (!key) return false;
      if (!exact && liveAt && now - liveAt < liveWindowMs) return false;
      if (!exact && spoken.has(key) && now - spoken.get(key) < dedupeMs)
        return false;
      spoken.set(key, now);
      for (const [k, at] of spoken) if (now - at > dedupeMs) spoken.delete(k);
      return ++generation;
    },
    isCurrent(token) {
      return token !== false && token === generation;
    },
    stop() {
      generation++;
      liveActive = false;
    },
    get generation() {
      return generation;
    },
  };
}
module.exports = { createVoiceGuard };
