const $ = (id) => document.getElementById(id);
const input = $("prompt");
const panel = $("bar");
const closeReply = $("close-reply");
let practice = "";
const lastBarButton = () => ($("go").hidden ? $("token-ring") : $("go"));
const wave = new Wave($("wave"));
closeReply.append(draw("close"));
$("go").append(draw("mic"));
$("stop").append(draw("stop"));

let prefs,
  lesson,
  // What the bar is doing. Only the main process changes it, except for a
  // voice session that is starting here.
  mode = "idle",
  said = "",
  hint = "",
  over = false,
  voice = false,
  audioReady = false,
  busy = false,
  stream,
  context,
  audioTimer,
  doneTimer,
  recordTimer,
  recorder,
  display,
  opening,
  displayVersion = 0,
  version = 0;
const video = document.createElement("video");
video.muted = true;

// The window is transparent, so it must never be larger than what is drawn.
// Grow it before the bar grows and shrink it after, or the edges are cut off.
let size = { width: 300, height: 64 },
  shrink;
const measure = document.createElement("canvas").getContext("2d");
function wantedWidth() {
  // The approved token panel is wide: ring left, keys in one row.
  if (!$("sheet").hidden && $("sheet").dataset.kind === "tokens")
    return Math.min(680, Math.max(352, (screen.availWidth || 680) - 16));
  if (!$("sheet").hidden || !$("settings").hidden) return 352;
  // Pointing at the bar shows Settings in the field's room. Growing from the
  // center would move the microphone out from under the pointer.
  if (mode === "idle" && (!hint || input.value)) return input.value ? 352 : 300;
  if (mode === "listening" && !said) return 190;
  const style = getComputedStyle(input);
  measure.font = style.font || style.fontSize + " sans-serif";
  const extra = { listening: 180, paused: 88 + $("carry").offsetWidth };
  return Math.min(
    400,
    Math.max(
      220,
      Math.ceil(measure.measureText(said || hint).width) + (extra[mode] || 118),
    ),
  );
}
function resize(width, height) {
  if (width === size.width && height === size.height) return;
  size = { width, height };
  sky.send("resize", width, height);
}
function fit() {
  setRoom();
  const width = wantedWidth();
  panel.style.width = width + "px";
  const height = panel.offsetHeight;
  if (!height) return;
  resize(Math.max(width, size.width), Math.max(height, size.height));
  clearTimeout(shrink);
  shrink = setTimeout(() => resize(width, panel.offsetHeight || height), 430);
}
new ResizeObserver(fit).observe(panel);
// Moving to a shorter display can leave the panel itself unchanged. Fit
// open pages on a screen change and read the work area when opening one.
function setRoom() {
  const room = Math.max(160, (screen.availHeight || 800) - 24);
  panel.style.setProperty("--room", room + "px");
}
setRoom();
screen.addEventListener?.("change", fit);

function announce(text) {
  if ($("live").textContent !== text) $("live").textContent = text;
}
let gearIcon = "",
  goIcon = "mic";
function paintBar() {
  const typed = !!input.value.trim();
  const idle = mode === "idle";
  const running =
    voice || busy || ["listening", "working", "waiting"].includes(mode);
  const recording = mode === "recording";
  panel.classList.toggle(
    "wide",
    idle && (over || typed || !$("settings").hidden),
  );
  panel.classList.toggle("listening", mode === "listening");
  panel.classList.toggle("heard", mode === "listening" && !!said);
  input.hidden = !idle;
  const hasReply = !$("sheet").hidden && $("sheet").dataset.kind === "reply";
  input.placeholder = lesson
    ? lesson.editor
      ? tr("Edit workflow…")
      : tr("Learning · {count}/8", { count: lesson.count })
    : hasReply
      ? tr("Ask a follow-up…")
      : hint ||
        (prefs?.oneWindow ? tr("One window only") : tr("Control computer"));
  closeReply.hidden = !!lesson || !hasReply || !idle || running;
  closeReply.title = tr("Close");
  closeReply.setAttribute("aria-label", closeReply.title);
  $("words").hidden = idle || (mode === "listening" && !said);
  if ($("words").textContent !== said) $("words").textContent = said;
  $("rec").hidden = !recording;
  $("wave").hidden = mode !== "listening";
  $("gear").hidden = !idle || !!prefs?.wayland;
  const open = !$("settings").hidden;
  // Icons are redrawn only when they actually change.
  if (gearIcon !== (open ? "close" : "gear"))
    $("gear").replaceChildren(draw((gearIcon = open ? "close" : "gear")));
  $("gear").title = tr(open ? "Close" : "Settings");
  $("gear").setAttribute("aria-label", $("gear").title);
  $("carry").hidden = mode !== "paused";
  $("mark").hidden = !["working", "done"].includes(mode);
  $("mark").className = "st " + (mode === "done" ? "ok" : "go");
  $("stop").hidden = !(running || recording || lesson);
  // Typing works without a microphone. The button then sends what's written.
  const voiceOff =
    !!lesson || prefs?.oneWindow || prefs?.wayland || prefs?.voice === false;
  $("go").hidden =
    running || recording || ["paused", "done"].includes(mode)
      ? true
      : voiceOff && !typed;
  $("go").classList.toggle("mic", !typed);
  $("go").classList.toggle("stop", typed);
  if (goIcon !== (typed ? "send" : "mic"))
    $("go").replaceChildren(draw((goIcon = typed ? "send" : "mic")));
  $("go").title = tr(typed ? "Send" : "Start listening");
  $("go").setAttribute("aria-label", $("go").title);
  if (mode === "listening") wave.start();
  else wave.stop();
  refreshTokenRing();
  fit();
}
// Bursts (typing, transcript fragments) paint once now and once on the
// next frame, instead of once per call. A lone refresh is immediate.
let refreshQueued = false,
  refreshDirty = false;
function refresh(force) {
  if (refreshQueued && !force) {
    refreshDirty = true;
    return;
  }
  paintBar();
  if (typeof requestAnimationFrame !== "function") return;
  refreshQueued = true;
  requestAnimationFrame(() => {
    refreshQueued = false;
    if (refreshDirty) {
      refreshDirty = false;
      paintBar();
    }
  });
}
// Token ring and panel. Numbers come from the main process, which only
// records usage providers reported and limits the person set.
let tokenShown = "";
const compactNumber = (value) =>
  value === null || value === undefined
    ? "—"
    : new Intl.NumberFormat(undefined, {
        notation: value >= 10000 ? "compact" : "standard",
        maximumFractionDigits: 1,
      }).format(value);
const clockTime = (iso) =>
  iso
    ? new Date(iso).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
function tokenPercent(token) {
  if (token?.context) return token.context.percentLeft;
  // TPM headroom is a real ring % when context/quota are not computable.
  if (token?.tpm != null && token?.tpmLimit > 0)
    return Math.max(
      0,
      Math.min(100, Math.round(100 - (token.tpm / token.tpmLimit) * 100)),
    );
  const limited = token?.keys?.filter((key) => key.limit);
  if (limited?.length && token.allLeft !== null) {
    const total = limited.reduce((sum, key) => sum + key.limit, 0);
    if (total > 0) return Math.round((token.allLeft / total) * 100);
  }
  return null;
}
function refreshTokenRing() {
  const ring = $("token-ring");
  if (!ring) return;
  const percent = tokenPercent(prefs?.token);
  $("token-percent").textContent = percent === null ? "—" : percent + "%";
  ring.style.setProperty(
    "--ring-offset",
    percent === null ? 100 : 100 - percent,
  );
  ring.hidden = mode !== "idle" || !!lesson;
  if (
    !$("sheet").hidden &&
    $("sheet").dataset.kind === "tokens" &&
    JSON.stringify(prefs?.token) !== tokenShown
  )
    openTokenPanel();
}
function tokenPanelNodes() {
  const token = prefs?.token;
  tokenShown = JSON.stringify(token);
  if (!token?.keys?.length)
    return [tip(tr("Add an API key in Settings to see tokens and keys."))];
  const percent = tokenPercent(token);
  const active = token.keys.find((key) => key.active);
  const contextText = token.context
    ? compactNumber(token.context.left) +
      " / " +
      compactNumber(token.context.size)
    : token.today?.total
      ? compactNumber(token.today.total) +
        " " +
        tr("today · set limit in Settings")
      : tr("No usage reported yet");
  const ringSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ringSvg.setAttribute("viewBox", "0 0 142 142");
  for (const [cls, offset] of [
    ["ring-track", null],
    ["ring-value", percent === null ? 100 : 100 - percent],
  ]) {
    const circle = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "circle",
    );
    circle.setAttribute("class", cls);
    circle.setAttribute("cx", "71");
    circle.setAttribute("cy", "71");
    circle.setAttribute("r", "60");
    if (offset !== null) {
      circle.setAttribute("pathLength", "100");
      circle.style.strokeDasharray = "100";
      circle.style.strokeDashoffset = offset;
    }
    ringSvg.append(circle);
  }
  const keyButton = (key) =>
    h(
      "button.token-key" +
        (key.active ? ".active" : "") +
        (key.state === "limit-over" ? ".limit-over" : ""),
      {
        // The active key (including the env key) is already active:
        // pressing it does nothing instead of erroring or restarting.
        onclick: () => {
          if (key.active) return;
          sky
            .invoke("keys", "activate", { keyId: key.id })
            .then(applyPrefs)
            .catch(fail);
        },
      },
      key.name,
      h(
        "small",
        null,
        key.state === "limit-over"
          ? tr("limit over")
          : key.active
            ? tr("active") +
              (key.left !== null
                ? " · " + compactNumber(key.left) + " " + tr("left")
                : "")
            : key.left !== null
              ? compactNumber(key.left) + " " + tr("left")
              : key.knownRequests
                ? compactNumber(key.used) + " " + tr("used")
                : key.requests + " " + tr("requests, tokens unknown"),
      ),
    );
  const step = (cls, label, model, detail) =>
    h(
      ".token-step" + cls,
      null,
      h("b", null, label),
      h("span", null, model),
      h("span", null, detail),
    );
  return [
    h(
      ".token-top",
      null,
      h(
        ".token-big-ring",
        null,
        ringSvg,
        h(
          ".token-center",
          null,
          h("b", null, percent === null ? "—" : percent + "%"),
          h(
            "small",
            null,
            token.context
              ? tr("context left")
              : token.tpm != null && token.tpmLimit > 0
                ? tr("TPM left")
                : tr("quota left"),
            h("br"),
            contextText,
          ),
        ),
      ),
      h(
        ".token-right",
        null,
        h(".token-model", null, modelName(token.model) || token.model),
        h(
          ".token-sub",
          null,
          tr(serviceName(token.provider)) +
            (active ? " · " + active.name + " · " + tr("active now") : ""),
        ),
        h(
          ".token-stats",
          null,
          h(
            "div",
            null,
            h(
              "b",
              null,
              token.today.knownRequests
                ? token.today.total.toLocaleString()
                : "—",
            ),
            h("span", null, tr("tokens today")),
          ),
          h(
            "div",
            null,
            h("b", null, compactNumber(token.tpm)),
            h("span", null, tr("TPM · last 60s")),
          ),
          h(
            "div",
            null,
            h("b", null, compactNumber(token.tpmLimit)),
            h(
              "span",
              null,
              tr("TPM limit") +
                (token.tpmLimitSource ? " · " + tr(token.tpmLimitSource) : ""),
            ),
          ),
          h(
            "div",
            null,
            h("b", null, clockTime(token.modelSince)),
            h("span", null, tr("model since")),
          ),
        ),
        h(".token-keys", null, ...token.keys.map(keyButton)),
        h(
          ".token-auto",
          null,
          toggles(
            tr("Auto-switch keys"),
            tr("Same provider, limit ends → next key"),
            token.autoSwitch,
            (on) => sky.invoke("keys", "autoSwitch", { on }).then(applyPrefs),
          ),
        ),
        h(
          ".token-modes",
          null,
          h(
            ".token-seg",
            { role: "radiogroup", "aria-label": tr("Permission mode") },
            ...[
              ["all", tr("Ask")],
              ["matters", tr("Auto")],
              ["never", tr("Turbo")],
            ].map(([value, label]) =>
              h(
                "button" + (token.reviewMode === value ? ".on" : ""),
                {
                  role: "radio",
                  "aria-checked": String(token.reviewMode === value),
                  onclick: () =>
                    sky
                      .invoke("keys", "reviewMode", { mode: value })
                      .then(applyPrefs)
                      .catch(fail),
                },
                label,
              ),
            ),
          ),
          h(
            ".token-voice",
            null,
            toggles(tr("Gemini voice"), "", token.geminiVoice, (on) =>
              sky.invoke("keys", "geminiVoice", { on }).then(applyPrefs),
            ),
            h(
              "button.token-clear",
              {
                title: tr("Voice"),
                onclick: () => {
                  const voices = ["Puck", "Charon", "Fenrir", "Kore", "Aoede"];
                  const next =
                    voices[
                      (voices.indexOf(token.geminiVoiceName || "Puck") + 1) %
                        voices.length
                    ];
                  sky
                    .invoke("keys", "geminiVoiceName", { voice: next })
                    .then(applyPrefs)
                    .catch(fail);
                },
              },
              token.geminiVoiceName || "Puck",
            ),
            h(
              "button.token-clear",
              {
                title: tr("Clear learned"),
                onclick: () =>
                  sky
                    .invoke("keys", "clearLessons", {})
                    .then(applyPrefs)
                    .catch(fail),
              },
              tr("Learned") +
                " " +
                (token.learnedCount || 0) +
                " · " +
                tr("Clear"),
            ),
          ),
        ),
      ),
    ),
    h(
      ".token-queue",
      null,
      step(
        ".now",
        tr("Now"),
        modelName(token.model) || token.model,
        (active ? active.name + " · " : "") + clockTime(token.modelSince),
      ),
      step(
        "",
        tr("Next"),
        token.queue.next
          ? modelName(token.queue.next.model) || token.queue.next.model
          : tr("No key left"),
        token.queue.next
          ? token.queue.next.keyName + " · " + tr("auto")
          : tr("auto"),
      ),
      step(
        "",
        tr("Backup"),
        token.queue.backup
          ? tr(serviceName(token.queue.backup.provider))
          : tr("No backup set"),
        token.queue.backup ? tr("other provider") : tr("auto"),
      ),
    ),
    h(
      "p.token-log",
      null,
      (token.build || "") +
        (token.lastTask
          ? " · " +
            tr("last task") +
            " " +
            (token.lastTask.totalMs / 1000).toFixed(1) +
            "s" +
            (token.lastTask.modelWaitMs != null
              ? " (model " +
                (token.lastTask.modelWaitMs / 1000).toFixed(1) +
                "s · work " +
                ((token.lastTask.actionMs || 0) / 1000).toFixed(1) +
                "s)"
              : "")
          : "") +
        (token.lastAction ? " · " + token.lastAction : "") +
        (token.lastError ? " · " + token.lastError : ""),
    ),
    ...token.switches.map((entry) =>
      h(
        "p.token-log",
        null,
        clockTime(entry.at) +
          " — " +
          tr("switched key") +
          " " +
          entry.from +
          " → " +
          entry.to,
      ),
    ),
  ];
}
function openTokenPanel() {
  openSheet("tokens", ...tokenPanelNodes());
}

function show(next, text = "") {
  clearTimeout(doneTimer);
  clearInterval(recordTimer);
  mode = next;
  said = text;
  hint = "";
  if (!["idle", "listening"].includes(next)) closeSheet();
  announce(next === "listening" ? tr("Listening") : text);
  refresh();
}
let updateRequest;
function answerUpdate(action = "dismiss") {
  if (updateRequest === undefined) return;
  sky.send("next", action, updateRequest);
  updateRequest = undefined;
}
function closeSheet() {
  answerUpdate();
  $("sheet").hidden = true;
  $("sheet").dataset.kind = "";
  $("sheet").replaceChildren();
}
function openSheet(kind, ...nodes) {
  // A replacement can arrive without first closing the old sheet.
  answerUpdate();
  if (!$("settings").hidden) closeSettings();
  $("sheet").replaceChildren(...nodes.filter(Boolean));
  $("sheet").dataset.kind = kind;
  $("sheet").hidden = false;
  $("sheet").scrollTop = 0;
  refresh();
}

// Replies are data. Only bold, lists and web addresses get any formatting.
function inline(text) {
  return text
    .split(/(\*\*[^*\n]+\*\*|https:\/\/[^\s<>"”)\]]+[^\s<>"”)\].,;:!?])/)
    .filter(Boolean)
    .map((part) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4
        ? h("b", null, part.slice(2, -2))
        : part.startsWith("https://")
          ? h(
              "a",
              {
                role: "link",
                tabindex: "0",
                onclick: () => sky.invoke("openLink", part).catch(fail),
                onkeydown: (e) => e.key === "Enter" && e.currentTarget.click(),
              },
              part,
            )
          : part,
    );
}
// The same marks would only be noise to a screen reader.
const withoutMarks = (text) =>
  text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^[^\S\n]*#{1,6}[^\S\n]+/gm, "");
function reply(text) {
  const node = h(".reply", {
    role: "region",
    "aria-label": tr("Answer"),
    tabindex: "0",
    dir: "auto",
    lang: input.lang,
  });
  let list;
  for (const line of text.split("\n")) {
    // Numbers have room for two digits. A year at the start of a line is text.
    const item = /^\s*(?:([-*•])|(\d{1,2})[.)])\s+(.+)/.exec(line);
    if (item) {
      const [, bullet, number, content] = item;
      const kind = bullet ? "ul" : "ol";
      // A blank line or a bullet between two steps starts another list. Count
      // on from the number in the reply, or every step would be number 1.
      if (list?.localName !== kind)
        node.append((list = h(kind, { start: number })));
      list.append(h("li", null, ...inline(content)));
      continue;
    }
    list = null;
    const plain = line.trim().replace(/^#{1,6}\s+/, "");
    if (plain) node.append(h("p", null, ...inline(plain)));
  }
  return node;
}
// Keep the scroll container and unchanged paragraphs while the answer grows.
// Replacing the sheet on each update drops keyboard focus and text selection.
function showReply(text) {
  const next = reply(text);
  const current = document.querySelector("#sheet .reply");
  if (!current) return openSheet("reply", next);
  const top = current.scrollTop;
  const focused = current.contains(document.activeElement);
  current.lang = next.lang;
  let index = 0;
  for (const child of [...next.children]) {
    const old = current.children[index++];
    if (!old) current.append(child);
    else if (!old.isEqualNode(child)) old.replaceWith(child);
  }
  while (current.children.length > index) current.lastChild.remove();
  if (focused && !current.contains(document.activeElement))
    current.focus({ preventScroll: true });
  current.scrollTop = top;
  refresh();
}
// A problem or a decision. The main process sends the words and names the
// action behind each button. Nothing here can approve anything.
function notice({
  title,
  text,
  left,
  right,
  progress,
  updateRequest: request,
}) {
  mode = "idle";
  said = "";
  const button = (kind, b) =>
    btn(kind, b.label, () => {
      if (request !== undefined) {
        if (request !== updateRequest) return;
        answerUpdate(b.act);
      }
      closeSheet();
      refresh();
      if (request !== undefined) return;
      if (b.act === "settings") openSettings(b.page);
      else if (b.act === "mic") sky.invoke("permissions", "mic").catch(fail);
      else sky.send("next", b.act);
    });
  const buttons = [left && button("sec", left), right && button("pri", right)];
  openSheet(
    "notice",
    h("b.sh", null, title),
    h("p.sp2", { dir: "auto" }, text),
    progress !== undefined &&
      h(".prog", null, h("i", { style: `width:${progress}%` })),
    (left || right) && two(...buttons.filter(Boolean)),
  );
  updateRequest = request;
  announce(title + ". " + text);
}
// Something to say when the bar has nothing else to show. It never covers a
// reply, a problem or Settings, and never interrupts listening.
let offered,
  closing,
  settled = false;
function offer(data = offered) {
  offered = data;
  if (!data || !settled) return;
  if (lesson || voice || busy || starting !== undefined || mode !== "idle")
    return;
  if (!$("settings").hidden || !$("sheet").hidden || input.value.trim()) return;
  offered = undefined;
  notice(data);
  $("sheet").dataset.kind = "offer";
  closing = data.close;
  if (data.seen) sky.send("next", data.seen);
}
function fail(e) {
  notice({
    title: tr("That didn’t work"),
    text: tr(reason(e)),
    right: { label: tr("OK"), act: "dismiss" },
  });
}
function finish({ kind, text, notice: problem }) {
  clearTimeout(startErrorTimer);
  if (kind === "notice") return notice(problem);
  if (kind === "paused") return show("paused", text);
  if (kind === "missed" && !text) return show(voice ? "listening" : "idle");
  if (kind === "missed" || kind === "note") {
    show("idle");
    hint = text;
    announce(text);
    doneTimer = setTimeout(() => {
      show(voice ? "listening" : "idle");
    }, 5000);
    return refresh(true);
  }
  if (kind === "reply") {
    show(voice ? "listening" : "idle");
    showReply(text);
    return announce(withoutMarks(text));
  }
  show("done", text);
  doneTimer = setTimeout(() => {
    if (mode === "done") show(voice ? "listening" : "idle");
  }, 2000);
}

panel.onmouseenter = () => {
  over = true;
  refresh();
};
panel.onmouseleave = () => {
  over = false;
  refresh();
};
input.oninput = () => {
  refresh();
  if (!lesson && !prefs?.wayland && input.value.length === 1) sky.send("warm");
};
$("gear").onfocus = () => {
  over = true;
  refresh();
};
$("gear").onblur = () => {
  over = panel.matches(":hover");
  refresh();
};
function releaseDisplay() {
  displayVersion++;
  lastSample = null;
  pendingFrame?.finish();
  if (recorder?.state === "recording") recorder.stop();
  const current = display;
  display = null;
  opening = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  current?.getTracks().forEach((t) => t.stop());
}
function reset() {
  version++;
  releaseDisplay();
  clearTimeout(audioTimer);
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = audioReady = busy = waiting = false;
  if (!["idle", "done", "paused"].includes(mode)) show("idle");
  refresh();
}
// Opening Settings ends listening and screen sharing, also when voice is
// still connecting.
function stopListening() {
  if (!voice && starting !== version) return;
  reset();
  sky.send("stop");
}
async function startVoice(automatic, trialId) {
  const v = version;
  const session = await sky.invoke("voice", automatic, trialId);
  if (v !== version || !session) return;
  voice = true;
  show("listening");
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  function audioFailed() {
    if (v !== version) return;
    sky.send("stop", "microphone");
    // Drop queued audio and release capture before the main process replies.
    reset();
  }
  const track = mic.getAudioTracks()[0];
  if (!track || track.readyState === "ended") return audioFailed();
  track.onended = audioFailed;
  // Even complete silence produces a block every 20 ms. Start the deadline
  // after permission is granted, and avoid scheduling a timer per block.
  let lastBlock = performance.now();
  function checkAudio() {
    if (v !== version) return;
    const remaining = 5000 - (performance.now() - lastBlock);
    if (remaining <= 0) return audioFailed();
    audioTimer = setTimeout(checkAudio, remaining);
  }
  checkAudio();
  const rate = session.rate || 24000;
  context = new AudioContext({ sampleRate: rate });
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.onprocessorerror = audioFailed;
  processor.port.onmessage = ({ data }) => {
    if (!voice || v !== version) return;
    if (data?.byteLength !== rate / 25) return audioFailed();
    lastBlock = performance.now();
    if (!audioReady) {
      audioReady = true;
      refresh();
    }
    wave.set(loudness(data));
    sky.send("audio", data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
  if (v === version && session.capture) {
    try {
      await capture();
    } catch (error) {
      // Cancelling one screen request leaves the microphone running. So does a
      // refusal by Windows. A request that needs the screen asks again, and
      // then says what's wrong or gets a single picture.
      if (error !== screenCancelled && error.message !== refused) throw error;
    }
  }
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (input.value.trim()) {
    clearTimeout(startErrorTimer);
    closeSheet();
    // Keep a rejected edit in place. Only the main process can end review.
    if (lesson?.editor) sky.send("command", input.value, lesson.editor);
    else {
      sky.send("command", input.value);
      input.value = "";
    }
    refresh();
  } else if (lesson || prefs?.wayland || prefs?.voice === false) return;
  else if (voice) sky.send("stop");
  else await beginVoice();
};
// A second press while voice is still connecting would open another
// microphone that Stop never releases.
let starting;
// Stop clears the bar before a startup error shows. Only a new message or
// request may replace that error.
let startErrorTimer;
async function beginVoice(automatic = false, trialId) {
  if (lesson || starting === version) return;
  clearTimeout(startErrorTimer);
  if ($("sheet").dataset.kind === "offer") closeSheet();
  const requested = (starting = version);
  try {
    await startVoice(automatic, trialId);
  } catch (e) {
    // Stop can close the AudioContext while addModule is still loading.
    // A cancelled start must never shut down the next recording.
    if (requested !== version) return;
    sky.send("stop");
    startErrorTimer = setTimeout(() => fail(e), 60);
  } finally {
    if (starting === requested) starting = undefined;
  }
}
// The bar was just opened. Listen, unless there's something to read first or
// the microphone isn't allowed yet. Opening the bar never asks for that.
let opened = false,
  // From opening until the first words. Typing is still possible then.
  waiting = false;
async function listenOnOpen() {
  if (!opened || !settled) return;
  opened = false;
  if (
    lesson ||
    prefs.oneWindow ||
    !prefs.onboarded ||
    !prefs.configured ||
    !prefs.autoListen
  )
    return;
  if (!["ready", "test"].includes(prefs.permissions.mic)) return;
  if (voice || busy || mode !== "idle" || input.value) return;
  if (!$("settings").hidden || !$("sheet").hidden) return;
  waiting = true;
  await beginVoice(true);
}
// Typing instead of speaking goes into the bar and stops listening.
function typeInstead(e) {
  const paused = mode === "paused";
  if (!waiting && !paused && !(mode === "listening" && !said)) return;
  if (e.metaKey || e.ctrlKey || e.altKey || [...e.key].length !== 1) return;
  if (e.key === " " && e.target.closest?.("button")) return;
  e.preventDefault();
  if (paused) show("idle");
  // After a pause the microphone can still be on.
  if (!paused || voice) {
    reset();
    sky.send("stop");
  }
  input.value += e.key;
  refresh();
  input.focus();
}
closeReply.onclick = () => {
  if (closeReply.hidden || $("sheet").dataset.kind !== "reply") return;
  closeSheet();
  refresh();
  sky.send("hide");
};
$("stop").onclick = () => sky.send("stop");
$("token-ring").onclick = () =>
  !$("sheet").hidden && $("sheet").dataset.kind === "tokens"
    ? (closeSheet(), refresh())
    : openTokenPanel();
$("carry").onclick = () => sky.send("next", "carry");
document.onkeydown = (e) => {
  if (e.isComposing) return;
  // Sending clears the prompt and turns Send into the microphone button.
  // A held Enter on either control must not toggle voice.
  if (
    e.key === "Enter" &&
    e.repeat &&
    (e.target === input || e.target === $("go"))
  )
    return e.preventDefault();
  // The practice buttons are in a separate window. Cross over only at
  // the ends of the idle bar, leaving the usual Tab order intact inside it.
  if (
    practice &&
    e.key === "Tab" &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    mode === "idle" &&
    !voice &&
    !busy &&
    $("settings").hidden &&
    $("sheet").hidden &&
    e.target === (e.shiftKey ? input : lastBarButton())
  ) {
    e.preventDefault();
    return sky.send("next", e.shiftKey ? "practice:last" : "practice");
  }
  if (e.key !== "Escape") return typeInstead(e);
  if (!$("settings").hidden) settingsBack();
  else if (lesson) sky.send("stop");
  else if (!$("sheet").hidden) {
    const { kind } = $("sheet").dataset;
    if (kind === "notice" && updateRequest === undefined)
      sky.send("next", "dismiss");
    if (kind === "offer" && closing) sky.send("next", closing);
    closeSheet();
    refresh();
  } else sky.send("hide");
};
const screenCancelled = Error("Cancelled");
const refused =
  "Opensky couldn’t see the screen. Check screen capture in Windows Settings.";
function capture() {
  if (opening) return opening;
  if (display) return Promise.resolve();
  const v = displayVersion;
  opening = (async () => {
    // Chromium keeps to a frame rate by dropping frames, even the last one
    // before the screen goes still. Then every picture is an old one.
    const s = await navigator.mediaDevices
      .getDisplayMedia({ video: true, audio: false })
      .catch((cause) => {
        // The source can fail even when Windows already allows sharing.
        throw Error(
          prefs?.platform === "win32" && cause?.name === "NotReadableError"
            ? refused
            : "Opensky couldn’t see the screen.",
          { cause },
        );
      });
    if (v !== displayVersion) {
      s.getTracks().forEach((t) => t.stop());
      throw screenCancelled;
    }
    display = s;
    s.getVideoTracks()[0].onended = () => {
      if (s === display) sky.send("stop");
    };
    video.srcObject = s;
    await video.play();
    if (v !== displayVersion) throw screenCancelled;
    opening = null;
  })().catch((error) => {
    if (v !== displayVersion) throw screenCancelled;
    releaseDisplay();
    throw error;
  });
  return opening;
}
const frameCanvas = document.createElement("canvas");
let lastSample,
  pendingFrame,
  captureEpoch = 0;

// Live listening samples about once a second. A burst of video frames
// across that sample is a hint that the monitor may still be presenting
// a scroll when the user asks. The window tolerates capture time on top
// of the one-second pace, so the settle wait still triggers.
function noteSample(track, previous) {
  try {
    if (
      track.getSettings().displaySurface !== "monitor" ||
      track.readyState !== "live" ||
      track.muted
    )
      return;
    const count = video.getVideoPlaybackQuality().totalVideoFrames;
    if (!Number.isSafeInteger(count) || count < 1) return;
    const at = performance.now();
    const elapsed = previous && at - previous.at;
    const moving =
      previous?.track === track &&
      elapsed >= 700 &&
      elapsed <= 2000 &&
      count - previous.count >= 8;
    lastSample = { track, at, count, moving };
  } catch {
    // Missing playback metadata leaves ordinary sampling unchanged.
  }
}

// The first callback can still present the old page. A still desktop
// might never produce another frame, so bound the wait before drawing.
function waitForMonitor(track) {
  const { promise, resolve } = Promise.withResolvers();
  const wait = { track, promise, finish };
  pendingFrame = wait;
  let callback,
    remaining = 2;
  const timer = setTimeout(finish, 120);
  function finish() {
    if (pendingFrame !== wait) return;
    pendingFrame = null;
    clearTimeout(timer);
    try {
      if (callback != null) video.cancelVideoFrameCallback(callback);
    } catch {
      // A track can disappear before the timer fires. Ignore late callbacks.
    }
    resolve();
  }
  function next() {
    if (pendingFrame !== wait) return;
    try {
      callback = video.requestVideoFrameCallback(() =>
        --remaining ? next() : finish(),
      );
    } catch {
      finish();
    }
  }
  next();
  return wait;
}
async function media(kind, arg, fresh = false, windowOnly = false) {
  if (fresh) {
    // Bind every GNOME recording to a new verified source. Leave the voice
    // session and any newer recording alone on failure or cancellation.
    releaseDisplay();
    const current = displayVersion;
    try {
      return await media(kind, arg);
    } finally {
      if (current === displayVersion) releaseDisplay();
    }
  }
  const current = displayVersion,
    epoch = captureEpoch;
  await capture();
  if (current !== displayVersion) throw screenCancelled;
  if (
    windowOnly &&
    display.getVideoTracks()[0]?.getSettings?.().displaySurface !== "window"
  ) {
    releaseDisplay();
    throw Error(
      "Focus the window, open the bar with your shortcut and type “use this window”.",
    );
  }
  const previous = lastSample;
  lastSample = null;
  if (!windowOnly && kind === "frame" && arg === "listening")
    noteSample(display.getVideoTracks()[0], previous);
  if (!windowOnly && kind === "frame" && arg === "request") {
    if (epoch !== captureEpoch) throw screenCancelled;
    let wait = pendingFrame;
    if (
      !wait &&
      previous?.moving &&
      performance.now() - previous.at <= 2000 &&
      previous.track === display.getVideoTracks()[0] &&
      typeof video.requestVideoFrameCallback === "function" &&
      typeof video.cancelVideoFrameCallback === "function"
    )
      wait = waitForMonitor(previous.track);
    if (wait) {
      await wait.promise;
      if (
        current !== displayVersion ||
        epoch !== captureEpoch ||
        display?.getVideoTracks()[0] !== wait.track ||
        wait.track.readyState !== "live" ||
        wait.track.muted
      )
        throw screenCancelled;
    }
  }
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  const { videoWidth: w, videoHeight: h } = video;
  if (kind === "zoom") return detailSample(frameCanvas, video, arg);
  if (kind !== "crop")
    return drawScreen(frameCanvas, video, { x: 0, y: 0, width: w, height: h });
  const c = document.createElement("canvas");
  const r = arg;
  c.width = Math.max(1, Math.round((w * r.w) / 1000));
  c.height = Math.max(1, Math.round((h * r.h) / 1000));
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  return c.toDataURL();
}
function record(seconds) {
  const started = performance.now();
  const clock = (s) =>
    Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  const tick = () => {
    said = tr("Recording, {now} of {total}", {
      now: clock(
        Math.min(seconds, Math.floor((performance.now() - started) / 1000)),
      ),
      total: clock(seconds),
    });
    refresh();
  };
  show("recording");
  tick();
  announce(said);
  recordTimer = setInterval(tick, 500);
}
let speechContext,
  speechAt = 0;
// Bumped on every stop, so a chunk still being prepared when the stop
// arrives does not start playing after it.
let speechGeneration = 0;
let speechVoice = null; // "live" | "tts": one voice path only
const speechSources = new Set();
function stopSpeech() {
  speechGeneration++;
  for (const source of speechSources) {
    try {
      source.stop();
    } catch {}
  }
  speechSources.clear();
  speechAt = 0;
  stream?.getAudioTracks().forEach((track) => (track.enabled = true));
}
async function playSpeech({ pcm, rate = 24000, voice = "tts" } = {}) {
  if (!pcm) return;
  // Voice path switch (Live <-> TTS) stops the other voice first, so
  // two voices never overlap even if both send chunks.
  if (speechVoice && speechVoice !== voice) stopSpeech();
  speechVoice = voice;
  const generation = speechGeneration;
  try {
    speechContext ??= new AudioContext();
    await speechContext.resume();
    if (generation !== speechGeneration) return;
    const raw = atob(pcm);
    const samples = new Int16Array(raw.length / 2);
    for (let i = 0; i < samples.length; i++)
      samples[i] = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
    const buffer = speechContext.createBuffer(1, samples.length, rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = speechContext.createBufferSource();
    source.buffer = buffer;
    source.connect(speechContext.destination);
    speechAt = Math.max(speechContext.currentTime, speechAt);
    // Keep the microphone from hearing Opensky itself.
    stream?.getAudioTracks().forEach((track) => (track.enabled = false));
    speechSources.add(source);
    source.onended = () => {
      speechSources.delete(source);
      if (!speechSources.size)
        stream?.getAudioTracks().forEach((track) => (track.enabled = true));
    };
    source.start(speechAt);
    speechAt += buffer.duration;
  } catch {}
}
sky.on("ui", async (name, data) => {
  switch (name) {
    case "prefs":
      applyPrefs(data);
      break;
    case "open":
      openSettings(data);
      break;
    case "practice":
      if (!data) {
        if ($("live").textContent === practice) announce("");
        input.removeAttribute("aria-description");
        practice = "";
        break;
      }
      practice = [
        data.title,
        data.text,
        tr("Press Shift+Tab for {button}.", { button: data.button }),
      ].join(" ");
      input.setAttribute("aria-description", practice);
      announce(practice);
      break;
    case "focus":
      if ($("settings").hidden)
        (practice && data === "last" ? lastBarButton() : input).focus();
      break;
    case "opened":
      // Opening the bar again starts something new.
      if (mode === "paused") show("idle");
      opened = true;
      listenOnOpen();
      break;
    case "draft":
      input.value = data;
      refresh();
      break;
    case "lesson":
      if (!data) {
        if (lesson?.editor) input.value = "";
        if ($("sheet").dataset.kind === "reply") closeSheet();
      }
      lesson = data;
      if (lesson?.editor) {
        input.value = lesson.draft;
        input.focus();
      }
      refresh();
      break;
    case "listen":
      if (!voice) beginVoice(false, data);
      // Carry on can arrive before the first transcript, with the mic still on.
      else if (mode === "paused") show("listening");
      break;
    case "review":
      // The question has its own window, right on top of the bar.
      if (data) show("waiting", tr("Waiting for you"));
      else if (mode === "waiting") show(voice ? "listening" : "working");
      break;
    case "status":
      clearTimeout(startErrorTimer);
      if (mode === "waiting" || mode === "recording") break;
      if (voice) waiting = false;
      show("working", data);
      break;
    case "listening":
      if (voice) show("listening");
      break;
    case "answering": {
      clearTimeout(startErrorTimer);
      // A reply that is still being written.
      mode = "working";
      said = tr("Answering");
      showReply(data);
      break;
    }
    case "partial":
      if (mode === "listening") {
        waiting = false;
        said = data;
        refresh();
      }
      break;
    case "speak":
      playSpeech(data);
      break;
    case "speak-stop":
      stopSpeech();
      break;
    case "record":
      record(data);
      break;
    case "end":
      finish(data);
      break;
    case "busy":
      busy = data;
      if (!busy && ["working", "recording", "waiting"].includes(mode))
        show(voice ? "listening" : "idle");
      refresh();
      break;
    case "offer":
      // Nothing to offer any more, for example after a rejected update.
      if (!data && $("sheet").dataset.kind === "offer") closeSheet();
      offer(data ?? null);
      break;
    case "update":
      // Progress stays where it is. Closing it doesn't stop the download.
      if ($("sheet").dataset.kind === "update")
        $("sheet").querySelector(".prog i").style.width = data.percent + "%";
      else if (!data.percent) {
        notice({ ...data, progress: 0 });
        $("sheet").dataset.kind = "update";
      }
      break;
    case "reset":
      reset();
      break;
    case "release":
      // A previous task can finish while the microphone is opening.
      releaseDisplay();
      break;
    case "cancel":
      captureEpoch++;
      pendingFrame?.finish();
      // Keep a ready stream for this voice session. A pending open belongs
      // to the cancelled command and must not hold up its replacement.
      if (opening) releaseDisplay();
      else if (recorder?.state === "recording") recorder.stop();
      break;
    case "media":
      try {
        sky.send(
          "result",
          data.id,
          await media(data.kind, data.arg, data.fresh, data.windowOnly),
        );
      } catch (e) {
        sky.send("result", data.id, null, e.message);
      }
  }
});
