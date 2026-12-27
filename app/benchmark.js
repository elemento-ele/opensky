// Benchmark mode: a long multi-task job (research, tabs, report,
// error recovery, visual verify) run as a checklist, never stuck
// looping on one task. Pure logic + report builder, unit-tested;
// the model prompt (autonomous.js goalPrompt) carries the plan and
// these rules into every provider. Nothing here fabricates data:
// a field nobody verified is written "not verified".

const fs = require("node:fs");
const path = require("node:path");

const clean = (t) =>
  String(t || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

// A benchmark request names several jobs at once, or says so.
// One ordinary task must never trigger benchmark mode.
function isBenchmarkRequest(input) {
  const text = clean(input);
  if (/\bbenchmark\b/.test(text) && /\btask\s*[1-9]\b/.test(text)) return true;
  if (/skydive-benchmark/.test(text)) return true;
  const signals = [
    /wikipedia/,
    /\bvps\b/,
    /youtube/,
    /html report|report\.html/,
    /nonexistent|404|broken link/,
    /final report|accuracy/,
  ].filter((re) => re.test(text)).length;
  return signals >= 3;
}

// The six benchmark tasks as a checklist. Each task: do, verify,
// record. A task is done only with evidence, failed only after its
// routes are exhausted — then move on, never loop on it.
const BENCHMARK_TASKS = [
  {
    id: "browser-navigation",
    title: "Browser navigation",
    steps: [
      "open Wikipedia, search AMD Ryzen 9 9950X, open the article",
      "read specifications from the article (cores, threads, clocks, cache, TDP, socket)",
      "open two more independent sources in new tabs (AMD official + one review/spec site)",
      "compare the three sources field by field; note any disagreement with URLs",
    ],
    verify:
      "three source URLs recorded, spec fields filled or marked not verified",
  },
  {
    id: "research-reasoning",
    title: "Research and reasoning",
    steps: [
      "find five VPS providers offering AMD Ryzen processors",
      "for each record price, RAM, CPU, storage, bandwidth, locations from its own page",
      "missing field = not verified, never guessed",
      "pick best value from verified fields only and say why",
    ],
    verify: "five providers with URLs, compare table, best-value reason",
  },
  {
    id: "multitasking",
    title: "Multitasking",
    steps: [
      "open YouTube in its own tab, find a Proxmox virtualization video, note title + URL",
      "switch back to the research tab; findings per tab are remembered, progress not lost",
      "return to the YouTube tab once to prove switching works, then continue research",
    ],
    verify:
      "video title/URL recorded, research tab findings intact after return",
  },
  {
    id: "file-management",
    title: "File management",
    steps: [
      "create folder Skydive-Benchmark on the Desktop",
      "write report.html inside it with all collected information, professional + responsive",
      "open report.html in the browser, look at it: headings and tables visible, no broken layout",
      "if layout is broken, fix the HTML and reload before marking done",
    ],
    verify: "folder + report.html exist, report opened and visually checked",
  },
  {
    id: "error-recovery",
    title: "Error recovery",
    steps: [
      "open a nonexistent webpage on purpose (for example example.com/this-page-does-not-exist-404)",
      "detect the error page, go back or navigate to a known good page, record the recovery",
      "dismiss pop-ups/cookie banners with their close/decline control; never accept purchases or sign-ins",
      "broken link: back once, then an alternate source; same failed action at most twice",
    ],
    verify:
      "error seen, recovered to a working page, failure + recovery logged",
  },
  {
    id: "visual-intelligence",
    title: "Visual intelligence",
    steps: [
      "before each click/type, identify the button/tab/input by its actual visible position and label",
      "after each action, look again and verify the intended result happened",
      "wrong result: log it as an incorrect action, undo/back, use the correct control",
    ],
    verify:
      "every action verified on screen; incorrect actions counted honestly",
  },
];

function benchmarkPlan() {
  return BENCHMARK_TASKS.flatMap((task, i) => [
    `Task ${i + 1} ${task.title}: ${task.steps.join("; ")}`,
    `Verify task ${i + 1}: ${task.verify}. Record done/failed with evidence in the action log, then move to the next task even if this one failed.`,
  ]);
}

// --- Checklist state -------------------------------------------------
class BenchmarkRun {
  constructor(now = Date.now()) {
    this.startedAt = now;
    this.tasks = BENCHMARK_TASKS.map((t) => ({
      id: t.id,
      title: t.title,
      status: "pending", // pending | active | done | failed
      evidence: "",
      failures: [],
    }));
    this.tabs = new Map(); // purpose -> {url, findings:[]}
    this.log = new ActionLog(now);
    this.sources = []; // {title,url,fields:{}}
    this.providers = []; // {name,url,price,ram,cpu,storage,bandwidth,locations}
    this.video = null;
    this.reportPath = "";
  }
  current() {
    return this.tasks.find((t) => t.status === "active") || null;
  }
  startNext() {
    const next = this.tasks.find((t) => t.status === "pending");
    if (next) next.status = "active";
    return next || null;
  }
  finishTask(id, ok, evidence = "") {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return null;
    task.status = ok ? "done" : "failed";
    task.evidence = String(evidence || "");
    return this.startNext();
  }
  rememberTab(purpose, url, finding) {
    const key = clean(purpose);
    const tab = this.tabs.get(key) || { url: "", findings: [] };
    if (url) tab.url = String(url);
    if (finding) tab.findings.push(String(finding));
    this.tabs.set(key, tab);
    return tab;
  }
  tabFindings(purpose) {
    return this.tabs.get(clean(purpose))?.findings.slice() || [];
  }
  get finished() {
    return this.tasks.every(
      (t) => t.status === "done" || t.status === "failed",
    );
  }
}

// --- Stuck detection -------------------------------------------------
// Same action repeated, or no progress for a while, means switch
// route: different tab, different search, back + alternate source.
// Never repeat the same failed action indefinitely.
class StuckDetector {
  constructor({ repeatLimit = 2, noProgressMs = 90_000 } = {}) {
    this.repeatLimit = repeatLimit;
    this.noProgressMs = noProgressMs;
    this.lastAction = "";
    this.repeats = 0;
    this.lastProgressAt = Date.now();
    this.routes = [
      "alternate-source",
      "new-tab-search",
      "back-and-retry",
      "next-task",
    ];
    this.routeIndex = 0;
  }
  progress(now = Date.now()) {
    this.lastProgressAt = now;
    this.repeats = 0;
    this.lastAction = "";
  }
  // Returns null to continue, or the route to switch to.
  observe(action, ok, now = Date.now()) {
    const key = clean(action);
    if (ok) {
      this.progress(now);
      return null;
    }
    this.repeats = key === this.lastAction ? this.repeats + 1 : 1;
    this.lastAction = key;
    if (
      this.repeats > this.repeatLimit ||
      now - this.lastProgressAt > this.noProgressMs
    ) {
      const route =
        this.routes[Math.min(this.routeIndex++, this.routes.length - 1)];
      this.repeats = 0;
      this.lastAction = "";
      this.lastProgressAt = now;
      return route;
    }
    return null;
  }
}

// --- Action log + accuracy ------------------------------------------
class ActionLog {
  constructor(now = Date.now()) {
    this.startedAt = now;
    this.endedAt = null;
    this.actions = 0;
    this.incorrect = 0;
    this.retries = 0;
    this.recoveries = 0;
    this.unresolved = [];
    this.entries = [];
  }
  record(kind, detail = "", ok = true) {
    this.actions++;
    if (!ok) this.incorrect++;
    if (kind === "retry") this.retries++;
    if (kind === "recovery") this.recoveries++;
    this.entries.push({ kind, detail: String(detail), ok: !!ok });
    return this;
  }
  unresolvedError(detail) {
    this.unresolved.push(String(detail));
    return this;
  }
  finish(now = Date.now()) {
    this.endedAt = now;
    return this.summary(now);
  }
  summary(now = Date.now()) {
    const end = this.endedAt || now;
    const correct = this.actions - this.incorrect;
    return {
      totalActions: this.actions,
      incorrectActions: this.incorrect,
      retries: this.retries,
      successfulRecoveries: this.recoveries,
      unresolvedErrors: this.unresolved.slice(),
      executionMs: Math.max(0, end - this.startedAt),
      accuracyPercent: this.actions
        ? Math.round((correct / this.actions) * 1000) / 10
        : 100,
    };
  }
}

// --- Research compare ------------------------------------------------
const PROVIDER_FIELDS = [
  "price",
  "ram",
  "cpu",
  "storage",
  "bandwidth",
  "locations",
];
const shown = (v) =>
  v === undefined || v === null || String(v).trim() === ""
    ? "not verified"
    : String(v).trim();

function compareProviders(providers) {
  return (providers || []).map((p) => {
    const row = { name: shown(p?.name), url: shown(p?.url) };
    for (const f of PROVIDER_FIELDS) row[f] = shown(p?.[f]);
    row.verifiedFields = PROVIDER_FIELDS.filter(
      (f) => row[f] !== "not verified",
    ).length;
    return row;
  });
}

// Best value from verified fields only: cheapest verified price per
// verified GB of RAM; providers without both cannot win.
function bestValue(providers) {
  const rows = compareProviders(providers)
    .map((row) => {
      const price = parseFloat(String(row.price).replace(/[^0-9.]/g, ""));
      const ram = parseFloat(String(row.ram).replace(/[^0-9.]/g, ""));
      return { ...row, priceNum: price, ramNum: ram };
    })
    .filter((r) => r.priceNum > 0 && r.ramNum > 0);
  if (!rows.length)
    return {
      name: "not verified",
      reason: "no provider had both a verified price and verified RAM",
    };
  rows.sort((a, b) => a.priceNum / a.ramNum - b.priceNum / b.ramNum);
  const best = rows[0];
  return {
    name: best.name,
    reason: `lowest verified price per GB RAM (${best.price} for ${best.ram}) among ${rows.length} providers with verified price and RAM`,
  };
}

// --- Report builder --------------------------------------------------
const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function reportHtml(run) {
  const summary = run.log.summary();
  const providers = compareProviders(run.providers);
  const best = bestValue(run.providers);
  const taskRows = run.tasks
    .map(
      (t) =>
        `<tr><td>${esc(t.title)}</td><td>${esc(t.status)}</td><td>${esc(t.evidence || "not verified")}</td></tr>`,
    )
    .join("\n");
  const sourceRows = (run.sources || [])
    .map(
      (s) =>
        `<tr><td>${esc(s.title || "source")}</td><td><a href="${esc(s.url)}">${esc(s.url)}</a></td><td>${esc(
          Object.entries(s.fields || {})
            .map(([k, v]) => `${k}: ${shown(v)}`)
            .join("; ") || "not verified",
        )}</td></tr>`,
    )
    .join("\n");
  const providerRows = providers
    .map(
      (p) =>
        `<tr><td>${esc(p.name)}</td>${PROVIDER_FIELDS.map((f) => `<td>${esc(p[f])}</td>`).join("")}<td>${esc(p.url)}</td></tr>`,
    )
    .join("\n");
  const minutes = Math.round((summary.executionMs / 60000) * 10) / 10;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Skydive Benchmark Report</title>
<style>
body{font-family:system-ui,Segoe UI,Arial,sans-serif;margin:0;background:#0b1220;color:#e8eef7}
main{max-width:1080px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:28px}h2{font-size:20px;margin-top:32px}
.card{background:#131c2e;border:1px solid #243350;border-radius:12px;padding:16px;margin:16px 0;overflow-x:auto}
table{border-collapse:collapse;width:100%;min-width:560px}
th,td{border-bottom:1px solid #243350;padding:8px;text-align:left;vertical-align:top}
a{color:#7db4ff}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.stat{background:#0f1729;border-radius:10px;padding:12px}.stat b{display:block;font-size:22px}
@media(max-width:640px){h1{font-size:22px}main{padding:16px 10px 32px}}
</style></head><body><main>
<h1>Skydive Benchmark Report</h1>
<p>AMD Ryzen 9 9950X research, Ryzen VPS comparison, multitasking, file report, error recovery and visual verification. Missing information is marked not verified, never fabricated.</p>
<div class="grid">
<div class="stat"><b>${run.tasks.filter((t) => t.status === "done").length}/${run.tasks.length}</b>tasks done</div>
<div class="stat"><b>${summary.totalActions}</b>total actions</div>
<div class="stat"><b>${summary.incorrectActions}</b>incorrect actions</div>
<div class="stat"><b>${summary.successfulRecoveries}</b>successful recoveries</div>
<div class="stat"><b>${summary.accuracyPercent}%</b>action accuracy</div>
<div class="stat"><b>${minutes} min</b>execution time</div>
</div>
<h2>Tasks</h2><div class="card"><table><tr><th>Task</th><th>Status</th><th>Evidence</th></tr>${taskRows}</table></div>
<h2>AMD Ryzen 9 9950X sources compared</h2><div class="card"><table><tr><th>Source</th><th>URL</th><th>Specifications</th></tr>${sourceRows || '<tr><td colspan="3">not verified</td></tr>'}</table></div>
<h2>AMD Ryzen VPS providers</h2><div class="card"><table><tr><th>Provider</th><th>Price</th><th>RAM</th><th>CPU</th><th>Storage</th><th>Bandwidth</th><th>Locations</th><th>URL</th></tr>${providerRows || '<tr><td colspan="8">not verified</td></tr>'}</table>
<p><strong>Best value:</strong> ${esc(best.name)} — ${esc(best.reason)}.</p></div>
<h2>Multitasking</h2><div class="card"><p>Proxmox video: ${run.video ? `${esc(run.video.title)} — <a href="${esc(run.video.url)}">${esc(run.video.url)}</a>` : "not verified"}</p></div>
<h2>Final report</h2><div class="card">
<p>Tasks completed: ${
    run.tasks
      .filter((t) => t.status === "done")
      .map((t) => esc(t.title))
      .join(", ") || "none"
  }<br>
Tasks failed: ${
    run.tasks
      .filter((t) => t.status === "failed")
      .map((t) => esc(t.title))
      .join(", ") || "none"
  }<br>
Total actions: ${summary.totalActions}; incorrect: ${summary.incorrectActions}; retries: ${summary.retries}; recoveries: ${summary.successfulRecoveries}<br>
Unresolved errors: ${summary.unresolvedErrors.map(esc).join("; ") || "none"}<br>
Execution time: ${minutes} minutes; accuracy: ${summary.accuracyPercent}%<br>
Limitations: live results depend on the connected model, quota and the sites themselves; unverified fields stay marked not verified.</p></div>
</main></body></html>`;
}

// Desktop/Skydive-Benchmark/report.html — folder created, existing
// personal files untouched (only this report file is written).
function writeReport(run, desktopDir) {
  const folder = path.join(String(desktopDir), "Skydive-Benchmark");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "report.html");
  fs.writeFileSync(file, reportHtml(run), "utf8");
  run.reportPath = file;
  return file;
}

const benchmarkPrompt = [
  "Benchmark mode: work the checklist task by task, save progress after each task, and never loop on one task. Same failed action twice = switch route (alternate source, new tab search, back); still stuck = mark that task failed with the exact blocker and move to the next task.",
  "Tabs: one purpose per tab, remember each tab's URL and findings, switching away never loses research; return to the original tab to continue.",
  "Research honesty: record source URL for every fact; price/spec field not seen on the page = not verified, never fabricate; best value only from verified fields.",
  "Report: create Desktop folder Skydive-Benchmark, write professional responsive report.html with all findings, open it in the browser and visually verify headings/tables; fix layout and reload if broken.",
  "Errors: nonexistent page/404 = detect, back or known-good page, log recovery; pop-ups dismissed with close/decline; broken link = back once then alternate source; no purchases, no security bypass, no modifying personal files.",
  "Visual: identify buttons/tabs/inputs by actual visible position and label, verify every action's result on screen, log wrong clicks/retries/recoveries, track time and action count, final report truthful with accuracy percentage and limitations. Never claim success without verification.",
].join("\n");

module.exports = {
  isBenchmarkRequest,
  BENCHMARK_TASKS,
  benchmarkPlan,
  BenchmarkRun,
  StuckDetector,
  ActionLog,
  compareProviders,
  bestValue,
  reportHtml,
  writeReport,
  benchmarkPrompt,
  PROVIDER_FIELDS,
};
