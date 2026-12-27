const { spawn, execFile } = require("node:child_process");
const { once } = require("node:events");
const { statSync, realpathSync, readdirSync } = require("node:fs");
const { win32: path } = require("node:path");

const office = (exe) => [
  "Microsoft Office/root/Office16/" + exe,
  "Microsoft Office/Office16/" + exe,
];
const chrome = "Google/Chrome/Application/chrome.exe";
const apps = {
  chrome: { label: "Google Chrome", paths: [chrome], user: chrome },
  edge: {
    label: "Microsoft Edge",
    paths: ["Microsoft/Edge/Application/msedge.exe"],
  },
  word: { label: "Word", paths: office("WINWORD.EXE") },
  excel: { label: "Excel", paths: office("EXCEL.EXE") },
  vscode: {
    label: "VS Code",
    paths: ["Microsoft VS Code/Code.exe"],
    user: "Programs/Microsoft VS Code/Code.exe",
  },
  whatsapp: {
    label: "WhatsApp",
    id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App",
  },
  teams: { label: "Teams", id: "MSTeams_8wekyb3d8bbwe!MSTeams" },
};
const windowsApps = Object.freeze(Object.keys(apps));
// Spoken names for the known apps, matched after normalizeAppName().
const knownAliases = {
  chrome: "chrome",
  googlechrome: "chrome",
  edge: "edge",
  microsoftedge: "edge",
  word: "word",
  microsoftword: "word",
  excel: "excel",
  microsoftexcel: "excel",
  vscode: "vscode",
  visualstudiocode: "vscode",
  whatsapp: "whatsapp",
  teams: "teams",
  microsoftteams: "teams",
};

function isFile(file) {
  try {
    // Do not follow an install directory or executable redirected elsewhere.
    return (
      statSync(file).isFile() &&
      realpathSync.native(file).toLowerCase() === file.toLowerCase()
    );
  } catch {
    return false;
  }
}

let getPackages;
function registered(family) {
  // A size query checks registration for this user without listing their apps.
  getPackages ??= require("koffi")
    .load("kernel32.dll")
    .func(
      "int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)",
    );
  const count = Buffer.alloc(4);
  const result = getPackages(family, count, null, Buffer.alloc(4), null);
  return result === 122 && count.readUInt32LE() > 0; // ERROR_INSUFFICIENT_BUFFER
}

// No PATH search. Only fixed locations or an exact packaged app ID can launch.
async function openWindowsApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
    run = spawn,
  } = {},
) {
  if (!windowsApps.includes(name)) throw Error("Unsupported app");
  const app = apps[name];
  const candidates = [];
  const add = (root, relative) => {
    if (/^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes(".."))
      candidates.push(path.join(root, relative));
  };
  const args = [];
  if (app.id) {
    try {
      if (installed(app.id.split("!")[0])) add(env.SystemRoot, "explorer.exe");
    } catch {
      throw Error("Could not check whether " + app.label + " is installed.");
    }
    args.push("shell:AppsFolder\\" + app.id);
  } else {
    for (const root of new Set([
      env.ProgramFiles,
      env.ProgramW6432,
      env["ProgramFiles(x86)"],
    ]))
      for (const relative of app.paths) add(root, relative);
    if (app.user) add(env.LOCALAPPDATA, app.user);
  }
  const file = candidates.find(exists);
  if (!file)
    throw Error(
      app.label + " was not found in a standard Windows installation.",
    );
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
    // Store apps use Explorer to launch. It isn't the app that should get input.
    if (!app.id) return path.basename(file);
  } catch {
    // A spawn error can contain the user's full installation path.
    throw Error("Could not open " + app.label + ".");
  }
}

/* ------------------------------------------------------------------ */
/* Any installed app: resolve a spoken name to a real launch target.  */
/* Sources, in order: learned map, Start Menu shortcuts, registry     */
/* (App Paths + uninstall entries), Program Files / per-user Programs */
/* executables, Store apps (Get-StartApps), Desktop/Downloads.        */
/* Every source is injectable through opts so tests never touch the   */
/* real filesystem, registry or PowerShell.                           */
/* ------------------------------------------------------------------ */

const MATCH_THRESHOLD = 400;
const EXACT_SCORE = 1000;
// A match this strong is accepted at once; later sources are not read.
const EARLY_ACCEPT_SCORE = 900;
// Source indexes and not-found answers are reused briefly, so asking
// again does not re-walk Program Files or re-query the registry.
const INDEX_TTL_MS = 30000;
const NEGATIVE_TTL_MS = 15000;
const defaultSource = {};
const sourceCaches = new WeakMap();
function cacheFor(owners) {
  // WeakMap keys must be objects. A caller passing a primitive owner
  // (a string execFile/readRegistry/storeApps) used to crash the
  // whole request with "Invalid value used as weak map key".
  const list = Array.isArray(owners) ? owners : [owners];
  let node = sourceCaches;
  for (const raw of list) {
    const owner =
      raw && (typeof raw === "object" || typeof raw === "function")
        ? raw
        : defaultSource;
    let next = node.get(owner);
    if (!next) node.set(owner, (next = new WeakMap()));
    node = next;
  }
  let cache = node.get(defaultSource);
  if (!cache) node.set(defaultSource, (cache = new Map()));
  return cache;
}
function cacheGet(owners, key, ttl, now) {
  if (!(ttl > 0)) return undefined;
  const cache = cacheFor(owners);
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (now - hit.at > ttl) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}
function cacheSet(owners, key, value, ttl, now) {
  if (!(ttl > 0)) return;
  const cache = cacheFor(owners);
  cache.delete(key);
  cache.set(key, { at: now, value });
  while (cache.size > 64) cache.delete(cache.keys().next().value);
}
// Small per-source bonus: earlier sources win ties, but an exact name
// anywhere still beats a fuzzy name in an earlier source.
const SOURCE_BONUS = {
  learned: 100,
  "start-menu": 60,
  registry: 50,
  "program-files": 40,
  store: 30,
  portable: 20,
};
const SKIP_EXE =
  /(unins|uninstall|setup|installer|install|update|updater|helper|crashpad|crash|elevate|vcredist|dxsetup|redist|service|daemon|tray|notification)/i;
const SKIP_DIR = new Set([
  "node_modules",
  ".git",
  "windowsapps",
  "common files",
  "$recycle.bin",
  "system volume information",
]);

function normalizeAppName(name) {
  return String(name ?? "")
    .trim()
    .replace(/\.(exe|lnk)$/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function editDistance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      best = Math.min(best, row[j]);
    }
    if (best > cap) return cap + 1;
    previous = row;
  }
  return previous[b.length];
}

// 1000 exact, then starts-with, contains, subsequence, small edit distance.
// Below MATCH_THRESHOLD means "not this app".
function scoreAppMatch(query, candidate) {
  const q = normalizeAppName(query);
  const c = normalizeAppName(candidate);
  if (!q || !c) return 0;
  if (q === c) return EXACT_SCORE;
  if (q.length >= 2 && c.startsWith(q))
    return 850 - Math.min(50, c.length - q.length);
  if (c.length >= 3 && q.startsWith(c))
    return 820 - Math.min(50, q.length - c.length);
  const at = c.indexOf(q);
  if (q.length >= 3 && at >= 0) return 700 - Math.min(50, at * 5);
  if (c.length >= 3 && q.includes(c)) return 680;
  if (q.length >= 3 && c[0] === q[0]) {
    // Subsequence: every query letter in order, tight span only.
    let index = 0;
    let first = -1;
    let last = -1;
    for (let i = 0; i < c.length && index < q.length; i++)
      if (c[i] === q[index]) {
        if (first < 0) first = i;
        last = i;
        index++;
      }
    if (index === q.length) {
      const gaps = last - first + 1 - q.length;
      const score = 460 - gaps * 8;
      if (score >= MATCH_THRESHOLD) return score;
    }
    const cap = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0;
    if (cap) {
      const distance = editDistance(q, c, cap);
      if (distance <= cap) return 450 - distance * 25;
    }
  }
  return 0;
}

function isDrivePath(value) {
  return (
    typeof value === "string" &&
    /^[a-z]:[\\/]/i.test(value) &&
    !value.split(/[\\/]/).includes("..")
  );
}

// Only an absolute drive path to an .exe/.lnk may ever launch. Learned and
// registry values are data from disk, so they get the same check.
function validLaunchPath(value) {
  return isDrivePath(value) && /\.(exe|lnk)$/i.test(value.trim())
    ? value.trim()
    : undefined;
}

function validAumid(value) {
  return typeof value === "string" &&
    value.length <= 200 &&
    /^[A-Za-z0-9._!{}-]+$/.test(value)
    ? value
    : undefined;
}

function notFoundError(name) {
  return Error(
    name +
      " was not found. Searched Start Menu, installed apps, Program Files, Store apps, Desktop and Downloads.",
  );
}

function cleanName(name) {
  const text = String(name ?? "").trim();
  // A name is spoken words, never a path, URL or shell fragment.
  if (!text || /[\\/:*?"<>|;`$\n\r]/.test(text) || !normalizeAppName(text))
    throw notFoundError(text || "That app");
  return text;
}

function defaultListDir(dir) {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    isFile: entry.isFile(),
  }));
}

function entryIsDirectory(entry) {
  return typeof entry.isDirectory === "function"
    ? entry.isDirectory()
    : Boolean(entry.isDirectory);
}

// Bounded recursive listing. listDir(dir) returns names or
// { name, isDirectory } entries; a missing folder simply yields nothing.
// visit(file) scores each file as it is found and may return true to
// stop the walk at once; then the listing is incomplete (complete:
// false) and must not be cached as a full index.
async function walk(
  root,
  { listDir, maxDepth, maxEntries, extensions, visit },
) {
  const found = [];
  let seen = 0;
  let stopped = false;
  const queue = [{ dir: root, depth: 0 }];
  // Index pointer, not shift(): shifting a long queue is O(n) each step.
  for (
    let head = 0;
    head < queue.length && seen < maxEntries && !stopped;
    head++
  ) {
    const { dir, depth } = queue[head];
    let entries;
    try {
      entries = await listDir(dir);
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    for (const raw of entries) {
      if (++seen > maxEntries) break;
      const entry = typeof raw === "string" ? { name: raw } : raw;
      if (!entry || typeof entry.name !== "string" || !entry.name) continue;
      const full = path.join(dir, entry.name);
      if (entryIsDirectory(entry)) {
        if (
          depth < maxDepth &&
          !SKIP_DIR.has(entry.name.toLowerCase()) &&
          !entry.name.startsWith(".")
        )
          queue.push({ dir: full, depth: depth + 1 });
      } else if (
        extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))
      ) {
        const file = { fileName: entry.name, path: full };
        found.push(file);
        if (visit?.(file)) {
          stopped = true;
          break;
        }
      }
    }
  }
  return { found, complete: !stopped };
}

// Walk through the short-lived index cache: a fresh listing is scored
// from memory with no listDir calls, still stopping at an early accept.
async function walkIndexed(root, walkOpts, options, visit) {
  const ttl = options.indexTtlMs ?? INDEX_TTL_MS;
  const now = options.now ? options.now() : Date.now();
  const key = [
    "walk",
    root.toLowerCase(),
    walkOpts.maxDepth,
    walkOpts.maxEntries,
    walkOpts.extensions.join(","),
  ].join("|");
  const cached = cacheGet([options.listDir], key, ttl, now);
  if (cached) {
    for (const file of cached) if (visit?.(file)) break;
    return cached;
  }
  const { found, complete } = await walk(root, {
    ...walkOpts,
    listDir: options.listDir,
    visit,
  });
  if (complete) cacheSet([options.listDir], key, found, ttl, now);
  return found;
}

async function fileCandidates(query, root, walkOpts, source, options) {
  const candidates = [];
  await walkIndexed(root, walkOpts, options, (file) => {
    const candidate = candidateFromFile(query, file, source);
    if (!candidate) return false;
    candidates.push(candidate);
    return candidate.score >= EARLY_ACCEPT_SCORE;
  });
  return candidates;
}

function rootsFrom(env, values) {
  const roots = [];
  const seen = new Set();
  for (const value of values) {
    if (!isDrivePath(value)) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(value);
  }
  return roots;
}

function candidateFromFile(query, file, source) {
  const label = file.fileName.replace(/\.(exe|lnk)$/i, "");
  const score = scoreAppMatch(query, label);
  if (score < MATCH_THRESHOLD) return undefined;
  const isExe = /\.exe$/i.test(file.fileName);
  // Helper/uninstaller executables are not the app, unless asked by name.
  if (isExe && score < EXACT_SCORE && SKIP_EXE.test(label)) return undefined;
  return {
    label,
    kind: isExe ? "exe" : "shortcut",
    path: file.path,
    ...(isExe ? { exe: file.fileName } : {}),
    score: score + SOURCE_BONUS[source],
    source,
  };
}

function bestOf(candidates) {
  return candidates.filter(Boolean).sort((a, b) => b.score - a.score)[0];
}

async function learnedCandidate(query, { learned, exists }) {
  if (!learned || typeof learned !== "object") return undefined;
  const wanted = normalizeAppName(query);
  for (const [key, value] of Object.entries(learned)) {
    if (normalizeAppName(key) !== wanted) continue;
    const entry = typeof value === "string" ? { path: value } : value;
    if (!entry || typeof entry !== "object") continue;
    const aumid = validAumid(entry.aumid || entry.id);
    if (aumid && !entry.path)
      return {
        label: entry.label || query,
        kind: "store",
        aumid,
        score: EXACT_SCORE + SOURCE_BONUS.learned,
        source: "learned",
      };
    // A bare string with no drive and no extension is a Store app id.
    const bareAumid =
      typeof value === "string" && !entry.path.includes("\\")
        ? validAumid(value)
        : undefined;
    if (bareAumid && !/\.(exe|lnk)$/i.test(value))
      return {
        label: query,
        kind: "store",
        aumid: bareAumid,
        score: EXACT_SCORE + SOURCE_BONUS.learned,
        source: "learned",
      };
    const file = validLaunchPath(entry.path);
    if (!file) continue;
    // A stale learned path falls through to a fresh search.
    try {
      if (!(await exists(file))) continue;
    } catch {
      continue;
    }
    const isExe = /\.exe$/i.test(file);
    return {
      label: entry.label || path.basename(file).replace(/\.(exe|lnk)$/i, ""),
      kind: isExe ? "exe" : "shortcut",
      path: file,
      ...(isExe ? { exe: path.basename(file) } : {}),
      score: EXACT_SCORE + SOURCE_BONUS.learned,
      source: "learned",
    };
  }
  return undefined;
}

function runExecFile(opts, file, args, timeout) {
  const run = opts.execFile || execFile;
  return new Promise((resolve) => {
    try {
      run(
        file,
        args,
        {
          timeout,
          maxBuffer: 8 * 1024 * 1024,
          shell: false,
          windowsHide: true,
        },
        (error, stdout) => resolve(error ? "" : String(stdout || "")),
      );
    } catch {
      resolve("");
    }
  });
}

// Parse `reg.exe query <key> /s` output into flat entries. App Paths keys
// give { name: "<exe base>", path }; uninstall keys give
// { name: DisplayName, displayIcon, installLocation }.
function parseRegistryOutput(output) {
  const entries = [];
  let block;
  const flush = () => {
    if (!block) return;
    const values = block.values;
    if (/\\App Paths\\/i.test(block.key)) {
      const exe = block.key.split("\\").at(-1);
      if (values["(Default)"])
        entries.push({
          name: exe.replace(/\.exe$/i, ""),
          path: values["(Default)"],
        });
    } else if (values.DisplayName) {
      entries.push({
        name: values.DisplayName,
        displayIcon: values.DisplayIcon,
        installLocation: values.InstallLocation,
      });
    }
    block = undefined;
  };
  for (const line of String(output).split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) {
      flush();
      block = { key: line.trim(), values: {} };
      continue;
    }
    if (!block) continue;
    const match = line.match(/^\s{2,}(.+?)\s{2,}REG_[A-Z_]+\s{2,}(.*)$/);
    if (match) block.values[match[1].trim()] = match[2].trim();
  }
  flush();
  return entries;
}

async function defaultReadRegistry(opts) {
  if ((opts.platform || process.platform) !== "win32") return [];
  const keys = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths",
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  const outputs = await Promise.all(
    keys.map((key) => runExecFile(opts, "reg.exe", ["query", key, "/s"], 8000)),
  );
  return outputs.flatMap(parseRegistryOutput);
}

function registryExePath(entry) {
  const direct = validLaunchPath(
    String(entry.path || entry.Path || entry.default || "").replace(
      /^"|"$/g,
      "",
    ),
  );
  if (direct) return direct;
  const icon = String(entry.displayIcon || entry.DisplayIcon || "")
    .trim()
    .replace(/",-?\d+$/, "")
    .replace(/,-?\d+$/, "")
    .replace(/^"|"$/g, "");
  return validLaunchPath(icon);
}

async function registryCandidates(query, opts) {
  const ttl = opts.indexTtlMs ?? INDEX_TTL_MS;
  const now = opts.now ? opts.now() : Date.now();
  const owner = opts.readRegistry || opts.execFile || defaultSource;
  const key = "registry|" + (opts.platform || process.platform);
  let entries = cacheGet([owner], key, ttl, now);
  if (!entries) {
    try {
      entries = await (opts.readRegistry
        ? opts.readRegistry()
        : defaultReadRegistry(opts));
    } catch {
      return [];
    }
    if (!Array.isArray(entries)) return [];
    cacheSet([owner], key, entries, ttl, now);
  }
  const candidates = [];
  for (const entry of entries.slice(0, 4000)) {
    if (!entry || typeof entry !== "object") continue;
    const name = String(entry.name || entry.DisplayName || "").trim();
    const nameScore = name ? scoreAppMatch(query, name) : 0;
    const file = registryExePath(entry);
    if (file) {
      const base = path.basename(file).replace(/\.(exe|lnk)$/i, "");
      const score = Math.max(nameScore, scoreAppMatch(query, base));
      if (score < MATCH_THRESHOLD) continue;
      if (score < EXACT_SCORE && SKIP_EXE.test(base)) continue;
      let present = true;
      try {
        present = await opts.exists(file);
      } catch {
        present = false;
      }
      if (!present) continue;
      const isExe = /\.exe$/i.test(file);
      candidates.push({
        label: name || base,
        kind: isExe ? "exe" : "shortcut",
        path: file,
        ...(isExe ? { exe: path.basename(file) } : {}),
        score: score + SOURCE_BONUS.registry,
        source: "registry",
      });
      if (candidates.at(-1).score >= EARLY_ACCEPT_SCORE) break;
      continue;
    }
    // No executable recorded: look inside the install folder, but only
    // for entries whose recorded name already matches the request.
    const location = entry.installLocation || entry.InstallLocation;
    if (nameScore < MATCH_THRESHOLD || !isDrivePath(location)) continue;
    const inside = [];
    await walkIndexed(
      location,
      { maxDepth: 2, maxEntries: 2000, extensions: [".exe"] },
      opts,
      (found) => {
        const base = found.fileName.replace(/\.exe$/i, "");
        const baseScore = scoreAppMatch(query, base);
        if (SKIP_EXE.test(base) && baseScore < EXACT_SCORE) return false;
        inside.push({
          label: name,
          kind: "exe",
          path: found.path,
          exe: found.fileName,
          score: Math.max(nameScore, baseScore) + SOURCE_BONUS.registry,
          source: "registry",
        });
        return inside.at(-1).score >= EARLY_ACCEPT_SCORE;
      },
    );
    if (inside.length) candidates.push(bestOf(inside));
    if (candidates.at(-1)?.score >= EARLY_ACCEPT_SCORE) break;
  }
  return candidates;
}

async function defaultStoreApps(opts) {
  if ((opts.platform || process.platform) !== "win32") return [];
  const output = await runExecFile(
    opts,
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress",
    ],
    10000,
  );
  try {
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function storeCandidates(query, opts) {
  const ttl = opts.indexTtlMs ?? INDEX_TTL_MS;
  const now = opts.now ? opts.now() : Date.now();
  const owner =
    (typeof opts.storeApps === "function" || Array.isArray(opts.storeApps)
      ? opts.storeApps
      : opts.execFile) || defaultSource;
  const key = "store|" + (opts.platform || process.platform);
  let list = cacheGet([owner], key, ttl, now);
  if (!list) {
    try {
      list = await (typeof opts.storeApps === "function"
        ? opts.storeApps()
        : opts.storeApps || defaultStoreApps(opts));
    } catch {
      return [];
    }
    if (!Array.isArray(list)) return [];
    cacheSet([owner], key, list, ttl, now);
  }
  const candidates = [];
  for (const entry of list.slice(0, 2000)) {
    if (!entry || typeof entry !== "object") continue;
    const name = String(entry.name || entry.Name || "").trim();
    const score = name ? scoreAppMatch(query, name) : 0;
    if (score < MATCH_THRESHOLD) continue;
    const rawId = entry.aumid || entry.AppID || entry.appId || entry.id;
    const file = validLaunchPath(String(rawId || ""));
    if (file) {
      candidates.push({
        label: name,
        kind: /\.exe$/i.test(file) ? "exe" : "shortcut",
        path: file,
        ...(/\.exe$/i.test(file) ? { exe: path.basename(file) } : {}),
        score: score + SOURCE_BONUS.store,
        source: "store",
      });
      if (candidates.at(-1).score >= EARLY_ACCEPT_SCORE) break;
      continue;
    }
    const aumid = validAumid(rawId);
    if (!aumid) continue;
    candidates.push({
      label: name,
      kind: "store",
      aumid,
      score: score + SOURCE_BONUS.store,
      source: "store",
    });
    if (candidates.at(-1).score >= EARLY_ACCEPT_SCORE) break;
  }
  return candidates;
}

// Resolve any installed Windows app by spoken name. Throws an honest
// not-found error naming every place that was searched.
async function resolveWindowsApp(name, opts = {}) {
  const query = cleanName(name);
  const env = opts.env || process.env;
  const options = {
    ...opts,
    env,
    listDir: opts.listDir || defaultListDir,
    exists: opts.exists || isFile,
  };
  const maxEntries = opts.maxEntries || 15000;
  let best;

  const consider = (candidates) => {
    const top = bestOf([best, ...candidates]);
    if (top) best = top;
    // A strong enough match is accepted without reading later sources.
    return best && best.score >= EARLY_ACCEPT_SCORE ? best : undefined;
  };

  // 1. Learned: a target that already opened under this name wins.
  const learned = await learnedCandidate(query, options);
  if (learned) return learned;

  // A recent not-found for this name and these sources is not re-searched.
  const negativeTtl = opts.negativeTtlMs ?? NEGATIVE_TTL_MS;
  const now = opts.now ? opts.now() : Date.now();
  const negativeOwners = [
    options.listDir,
    opts.readRegistry || opts.execFile || defaultSource,
    (typeof opts.storeApps === "function" || Array.isArray(opts.storeApps)
      ? opts.storeApps
      : opts.execFile) || defaultSource,
  ];
  const negativeKey =
    "missing|" +
    normalizeAppName(query) +
    "|" +
    [
      env.APPDATA,
      env.ProgramData || env.PROGRAMDATA,
      env.ProgramFiles,
      env.ProgramW6432,
      env["ProgramFiles(x86)"],
      env.LOCALAPPDATA,
      env.USERPROFILE,
    ]
      .map((value) => String(value || "").toLowerCase())
      .join("|");
  if (cacheGet(negativeOwners, negativeKey, negativeTtl, now))
    throw notFoundError(query);

  // 2. Start Menu shortcuts, per-user then all-users.
  const startMenus = rootsFrom(env, [
    isDrivePath(env.APPDATA)
      ? path.join(env.APPDATA, "Microsoft\\Windows\\Start Menu\\Programs")
      : undefined,
    isDrivePath(env.ProgramData || env.PROGRAMDATA)
      ? path.join(
          env.ProgramData || env.PROGRAMDATA,
          "Microsoft\\Windows\\Start Menu\\Programs",
        )
      : undefined,
  ]);
  for (const root of startMenus) {
    const accepted = consider(
      await fileCandidates(
        query,
        root,
        { maxDepth: 5, maxEntries, extensions: [".lnk"] },
        "start-menu",
        options,
      ),
    );
    if (accepted) return accepted;
  }

  // 3. Registry App Paths and uninstall entries.
  const registryAccepted = consider(await registryCandidates(query, options));
  if (registryAccepted) return registryAccepted;

  // 4. Program Files and per-user Programs executables.
  const programRoots = rootsFrom(env, [
    env.ProgramFiles,
    env.ProgramW6432,
    env["ProgramFiles(x86)"],
    isDrivePath(env.LOCALAPPDATA)
      ? path.join(env.LOCALAPPDATA, "Programs")
      : undefined,
  ]);
  for (const root of programRoots) {
    const accepted = consider(
      await fileCandidates(
        query,
        root,
        { maxDepth: 4, maxEntries, extensions: [".exe"] },
        "program-files",
        options,
      ),
    );
    if (accepted) return accepted;
  }

  // 5. Store apps.
  const storeAccepted = consider(await storeCandidates(query, options));
  if (storeAccepted) return storeAccepted;

  // 6. Portable executables and shortcuts on Desktop / in Downloads.
  const portableRoots = rootsFrom(env, [
    isDrivePath(env.USERPROFILE)
      ? path.join(env.USERPROFILE, "Desktop")
      : undefined,
    isDrivePath(env.USERPROFILE)
      ? path.join(env.USERPROFILE, "Downloads")
      : undefined,
  ]);
  for (const root of portableRoots) {
    const accepted = consider(
      await fileCandidates(
        query,
        root,
        { maxDepth: 2, maxEntries: 4000, extensions: [".exe", ".lnk"] },
        "portable",
        options,
      ),
    );
    if (accepted) return accepted;
  }

  if (best) return best;
  cacheSet(negativeOwners, negativeKey, true, negativeTtl, now);
  throw notFoundError(query);
}

async function launchResolved(resolved, opts) {
  const env = opts.env || process.env;
  const run = opts.run || spawn;
  let file;
  let args;
  let cwd;
  if (resolved.kind === "exe") {
    file = resolved.path;
    args = [];
    cwd = path.dirname(file);
  } else {
    file = isDrivePath(env.SystemRoot)
      ? path.join(env.SystemRoot, "explorer.exe")
      : "explorer.exe";
    args = [
      resolved.kind === "store"
        ? "shell:AppsFolder\\" + resolved.aumid
        : resolved.path,
    ];
  }
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      ...(cwd ? { cwd } : {}),
    });
    if (child && typeof child.once === "function") await once(child, "spawn");
    if (child && typeof child.unref === "function") child.unref();
  } catch {
    throw Error("Could not open " + resolved.label + ".");
  }
}

// Open any installed Windows app by name. Known apps keep their fixed
// launch first; anything else (Termius, Discord, a portable exe, ...)
// goes through the resolver. opts.onLearn(name, resolved) lets the caller
// persist a freshly found target.
async function openAnyWindowsApp(name, opts = {}) {
  const query = cleanName(name);
  const known = knownAliases[normalizeAppName(query)];
  if (known) {
    try {
      const exe = await openWindowsApp(known, opts);
      const app = apps[known];
      return app.id
        ? { label: app.label, kind: "store", aumid: app.id, source: "known" }
        : { label: app.label, kind: "exe", exe, source: "known" };
    } catch (error) {
      // Not in its standard place: search like any other installed app.
      if (!/was not found/.test(error.message)) throw error;
    }
  }
  const resolved = await resolveWindowsApp(query, opts);
  await launchResolved(resolved, opts);
  if (resolved.source !== "learned" && typeof opts.onLearn === "function") {
    try {
      opts.onLearn(query, resolved);
    } catch {
      // The app is open; a failed save must not report failure.
    }
  }
  return resolved;
}

module.exports = {
  windowsApps,
  openWindowsApp,
  resolveWindowsApp,
  openAnyWindowsApp,
  normalizeAppName,
  scoreAppMatch,
  _cacheFor: cacheFor,
};
