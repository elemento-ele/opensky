const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  isBenchmarkRequest,
  BENCHMARK_TASKS,
  BenchmarkRun,
  StuckDetector,
  ActionLog,
  compareProviders,
  bestValue,
  reportHtml,
  writeReport,
} = require("../app/benchmark");
const { expandGoal, goalPrompt } = require("../app/autonomous");

const BENCH =
  "You are undergoing an autonomous AI agent capability benchmark. Task 1 Open Wikipedia AMD Ryzen 9 9950X. Task 2 five VPS providers. Task 3 YouTube Proxmox. Task 4 Skydive-Benchmark HTML report. Task 5 nonexistent webpage. Task 6 visual intelligence. Final report accuracy.";

test("benchmark detected, ordinary task is not benchmark", () => {
  assert.equal(isBenchmarkRequest(BENCH), true);
  assert.equal(isBenchmarkRequest("open discord"), false);
  assert.equal(expandGoal(BENCH).kind, "benchmark");
  assert.match(goalPrompt(BENCH), /never loop/);
  assert.match(goalPrompt(BENCH), /not verified/);
  assert.equal(BENCHMARK_TASKS.length, 6);
});

test("checklist progress + tab memory, failed task moves on", () => {
  const run = new BenchmarkRun(1000);
  run.startNext();
  run.rememberTab("research", "https://en.wikipedia.org", "16 cores");
  run.rememberTab("youtube", "https://youtube.com", "Proxmox video");
  assert.deepEqual(run.tabFindings("research"), ["16 cores"]);
  const next = run.finishTask("browser-navigation", false, "site down");
  assert.equal(next.id, "research-reasoning");
  assert.equal(run.tasks[0].status, "failed");
  assert.deepEqual(run.tabFindings("research"), ["16 cores"]);
});

test("stuck detector switches route, never loops", () => {
  const d = new StuckDetector({ repeatLimit: 2, noProgressMs: 1000 });
  d.progress(0);
  assert.equal(d.observe("click Next", false, 10), null);
  assert.equal(d.observe("click Next", false, 20), null);
  assert.equal(d.observe("click Next", false, 30), "alternate-source");
  assert.equal(d.observe("open page", false, 5000), "new-tab-search");
  assert.equal(d.observe("open page", true, 5010), null);
});

test("compare honesty + best value verified only", () => {
  const rows = compareProviders([
    { name: "A", url: "https://a", price: "$10", ram: "4 GB" },
    { name: "B", url: "https://b", price: "$12", ram: "8 GB", cpu: "Ryzen" },
    { name: "C" },
  ]);
  assert.equal(rows[0].storage, "not verified");
  assert.equal(rows[2].price, "not verified");
  assert.equal(bestValue(rows).name, "B");
  assert.equal(bestValue([{ name: "C" }]).name, "not verified");
});

test("report html + folder, accuracy from log", () => {
  const run = new BenchmarkRun(0);
  run.startNext();
  run.finishTask("browser-navigation", true, "3 sources");
  run.sources = [
    {
      title: "Wikipedia",
      url: "https://en.wikipedia.org",
      fields: { cores: "16" },
    },
  ];
  run.providers = [{ name: "B", url: "https://b", price: "$12", ram: "8 GB" }];
  run.video = { title: "Proxmox", url: "https://youtube.com/watch?v=x" };
  run.log.record("click", "Next", true);
  run.log.record("click", "Wrong", false);
  run.log.record("recovery", "404 back", true);
  run.log.finish(60000);
  const html = reportHtml(run);
  assert.match(html, /Skydive Benchmark Report/);
  assert.match(html, /not verified/);
  assert.match(html, /66\.7%/);
  assert.match(html, /viewport/);
  const desktop = fs.mkdtempSync(path.join(os.tmpdir(), "bench-"));
  const file = writeReport(run, desktop);
  assert.equal(path.basename(path.dirname(file)), "Skydive-Benchmark");
  assert.ok(fs.existsSync(file));
  fs.rmSync(desktop, { recursive: true, force: true });
});

test("action log counts retries recoveries unresolved", () => {
  const log = new ActionLog(0);
  log.record("retry", "again", false);
  log.record("recovery", "back", true);
  log.unresolvedError("site down");
  const s = log.finish(120000);
  assert.equal(s.totalActions, 2);
  assert.equal(s.incorrectActions, 1);
  assert.equal(s.successfulRecoveries, 1);
  assert.equal(s.accuracyPercent, 50);
  assert.deepEqual(s.unresolvedErrors, ["site down"]);
});
