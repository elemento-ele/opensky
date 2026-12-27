const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { local, validate, tool, programs } = require("../app/commands");
const {
  openWindowsApp,
  resolveWindowsApp,
  openAnyWindowsApp,
  normalizeAppName,
  scoreAppMatch,
} = require("../app/windows-apps");

test("only Windows advertises and accepts these installed apps", () => {
  const names =
    tool.parameters.properties.steps.items.properties.text.description
      .split(": ")[1]
      .split(", ");
  for (const [label, name] of [
    ["Microsoft Edge", "edge"],
    ["WhatsApp", "whatsapp"],
    ["Microsoft Excel", "excel"],
    ["Word", "word"],
    ["Microsoft Teams", "teams"],
    ["VS Code", "vscode"],
    ["Visual Studio Code", "vscode"],
  ]) {
    const input = "Open up my " + label + " app";
    const step = { action: "open", text: name };
    assert.deepEqual(local(input, "en", "win32"), step);
    assert.deepEqual(local("open " + name, "en", "win32"), step);
    for (const platform of ["darwin", "linux"])
      assert.equal(local("open " + name, "en", platform), undefined);
    assert.equal(names.includes(name), process.platform === "win32");
    const proposed = [{ action: "open", text: label }];
    if (process.platform === "win32")
      assert.deepEqual(validate(proposed), [step]);
    else assert.throws(() => validate(proposed), /Unsupported app/);
  }
});

test("paths, extra arguments and Store IDs cannot become launch commands", async () => {
  for (const text of [
    "word /m",
    "edge https://example.org",
    "word and type hello",
    "excel.exe",
    "C:\\Apps\\Code.exe",
    "shell:AppsFolder\\other!App",
    "whatsapp:",
    "__proto__",
  ]) {
    assert.equal(local("open " + text, "en", "win32"), undefined);
    assert.throws(
      () => validate([{ action: "click" }, { action: "open", text }]),
      /Unsupported app/,
    );
    await assert.rejects(
      openWindowsApp(text, { run: assert.fail }),
      /Unsupported app/,
    );
  }
});

const env = {
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  LOCALAPPDATA: "D:\\Profile",
  SystemRoot: "C:\\Windows",
  PATH: "C:\\Other",
};
function launch(file, args = []) {
  return (actual, argv, options) => {
    assert.equal(actual, file);
    assert.deepEqual(argv, args);
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
}

test("Chrome remains a single known app on every desktop", () => {
  const names =
    tool.parameters.properties.steps.items.properties.text.description
      .split(": ")[1]
      .split(", ");
  assert.equal(names.filter((name) => name === "chrome").length, 1);
  for (const platform of ["win32", "darwin", "linux"])
    assert.deepEqual(local("Open Google Chrome", "en", platform), {
      action: "open",
      text: "chrome",
    });
});

test("Discord is a known app on every desktop", () => {
  const step = { action: "open", text: "discord" };
  for (const platform of ["win32", "darwin", "linux"])
    assert.deepEqual(local("Open Discord", "en", platform), step);
  assert.deepEqual(validate([{ action: "open", text: "Discord" }]), [step]);
  assert.deepEqual(programs.discord, ["Discord", "discord:"]);
});

for (const key of [
  "ProgramFiles",
  "ProgramW6432",
  "ProgramFiles(x86)",
  "LOCALAPPDATA",
]) {
  test("find Chrome outside PATH via " + key, async () => {
    const root = key === "LOCALAPPDATA" ? "D:\\Profile" : "C:\\Program Files";
    const file = root + "\\Google\\Chrome\\Application\\chrome.exe";
    const app = await openWindowsApp("chrome", {
      env: { [key]: root, PATH: "D:\\Tools" },
      exists: (candidate) => candidate === file,
      run: launch(file),
    });
    assert.equal(app, "chrome.exe");
  });
}

test("a missing Chrome install never launches a namesake from PATH", async () => {
  await assert.rejects(
    openWindowsApp("chrome", {
      env,
      exists: (candidate) => candidate === env.PATH + "\\chrome.exe",
      run: assert.fail,
    }),
    /Google Chrome was not found/,
  );
});

test("a system Chrome install takes precedence over a user copy", async () => {
  await openWindowsApp("chrome", {
    env,
    exists: () => true,
    run: launch(env.ProgramFiles + "\\Google\\Chrome\\Application\\chrome.exe"),
  });
});

test("Edge, Office and VS Code use fixed executable paths with no arguments", async () => {
  for (const [name, file] of [
    [
      "edge",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    [
      "word",
      "C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE",
    ],
    ["excel", "C:\\Program Files (x86)\\Microsoft Office\\Office16\\EXCEL.EXE"],
    ["vscode", "D:\\Profile\\Programs\\Microsoft VS Code\\Code.exe"],
  ])
    assert.equal(
      await openWindowsApp(name, {
        env,
        exists: (path) => path === file,
        run: launch(file),
      }),
      file.split("\\").at(-1),
    );
});

test("Store apps require registration and launch only by their fixed identifier", async () => {
  const explorer = "C:\\Windows\\explorer.exe";
  for (const [name, id] of [
    ["whatsapp", "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"],
    ["teams", "MSTeams_8wekyb3d8bbwe!MSTeams"],
  ]) {
    const exists = (path) => path === explorer;
    const app = await openWindowsApp(name, {
      env,
      exists,
      installed: (family) => family === id.split("!")[0],
      run: launch(explorer, ["shell:AppsFolder\\" + id]),
    });
    assert.equal(app, undefined);
    await assert.rejects(
      openWindowsApp(name, {
        env,
        exists,
        installed: () => false,
        run: assert.fail,
      }),
      /was not found/,
    );
  }
});

test("missing files and invalid install folders never fall back to PATH", async () => {
  for (const root of [
    "",
    "relative",
    "C:relative",
    "\\\\server\\share",
    "D:\\Apps\\..",
  ]) {
    await assert.rejects(
      openWindowsApp("edge", {
        env: { ProgramFiles: root, PATH: env.PATH },
        exists: assert.fail,
        run: assert.fail,
      }),
      /was not found/,
    );
  }
  await assert.rejects(
    openWindowsApp("word", { env, exists: () => false, run: assert.fail }),
    /was not found/,
  );
});

test("launch errors omit local paths and never try another program", async () => {
  for (const [name, label] of [
    ["vscode", "VS Code"],
    ["chrome", "Google Chrome"],
  ]) {
    let attempts = 0;
    await assert.rejects(
      openWindowsApp(name, {
        env,
        exists: (file) =>
          name === "vscode" || file.startsWith(env.LOCALAPPDATA + "\\"),
        run(file) {
          attempts++;
          const child = new EventEmitter();
          queueMicrotask(() =>
            child.emit("error", Error("spawn " + file + " EACCES")),
          );
          return child;
        },
      }),
      { message: "Could not open " + label + "." },
    );
    assert.equal(attempts, 1);
  }
});

test("package lookup errors omit system details", async () => {
  await assert.rejects(
    openWindowsApp("teams", {
      env,
      installed() {
        throw Error("private installation path");
      },
      run: assert.fail,
    }),
    { message: "Could not check whether Teams is installed." },
  );
});

test(
  "Windows can query a package without starting Explorer",
  {
    skip: process.platform !== "win32",
  },
  async () => {
    // No launch root, whether or not the package is registered.
    await assert.rejects(
      openWindowsApp("whatsapp", {
        env: {},
        exists: assert.fail,
        run: assert.fail,
      }),
      /was not found/,
    );
  },
);

/* Any installed app: synthetic fixtures only, injected sources. */

const resolverEnv = {
  APPDATA: "C:\\Users\\Test\\AppData\\Roaming",
  ProgramData: "C:\\ProgramData",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
  USERPROFILE: "C:\\Users\\Test",
  SystemRoot: "C:\\Windows",
};
const startMenu =
  "C:\\Users\\Test\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs";
const dir = (name) => ({ name, isDirectory: true });
function listDirFrom(tree) {
  const byLower = Object.fromEntries(
    Object.entries(tree).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return (folder) => byLower[folder.toLowerCase()] || [];
}
function resolverOpts(overrides = {}) {
  return {
    env: resolverEnv,
    listDir: () => [],
    readRegistry: async () => [],
    storeApps: [],
    exists: () => true,
    ...overrides,
  };
}
function recorder() {
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  return { calls, run };
}

test("normalize and score: exact beats starts-with beats contains", () => {
  assert.equal(normalizeAppName(" Termius.exe "), "termius");
  assert.equal(normalizeAppName("Visual Studio Code"), "visualstudiocode");
  assert.equal(scoreAppMatch("termius", "Termius.exe"), 1000);
  assert.ok(
    scoreAppMatch("termi", "Termius") > scoreAppMatch("mius", "Termius"),
  );
  assert.ok(scoreAppMatch("termius", "Termius Helper") >= 400);
  assert.ok(scoreAppMatch("termiux", "Termius") >= 400); // one typo
  assert.equal(scoreAppMatch("termius", "Notepad"), 0);
});

test("Termius resolves from a Start Menu shortcut and opens via Explorer", async () => {
  const shortcut = startMenu + "\\Termius.lnk";
  const opts = resolverOpts({
    listDir: listDirFrom({ [startMenu]: ["Termius.lnk", "Notepad.lnk"] }),
  });
  const resolved = await resolveWindowsApp("Termius", opts);
  assert.equal(resolved.kind, "shortcut");
  assert.equal(resolved.path, shortcut);
  assert.equal(resolved.label, "Termius");

  const { calls, run } = recorder();
  const learned = [];
  const opened = await openAnyWindowsApp("termius", {
    ...opts,
    run,
    onLearn: (name, target) => learned.push([name, target]),
  });
  assert.equal(opened.kind, "shortcut");
  assert.deepEqual(calls, [
    {
      file: "C:\\Windows\\explorer.exe",
      args: [shortcut],
      options: { detached: true, stdio: "ignore", shell: false },
    },
  ]);
  assert.equal(learned.length, 1);
  assert.equal(learned[0][0], "termius");
  assert.equal(learned[0][1].path, shortcut);
});

test("fuzzy name finds Termius.exe under per-user Programs", async () => {
  const programs = "C:\\Users\\Test\\AppData\\Local\\Programs";
  const opts = resolverOpts({
    listDir: listDirFrom({
      [programs]: [dir("Termius")],
      [programs + "\\Termius"]: [
        "Termius.exe",
        "Termius Helper.exe",
        "Uninstall Termius.exe",
      ],
    }),
  });
  for (const query of ["termius", "Termi", "termiux"]) {
    const resolved = await resolveWindowsApp(query, opts);
    assert.equal(resolved.kind, "exe", query);
    assert.equal(resolved.path, programs + "\\Termius\\Termius.exe", query);
    assert.equal(resolved.exe, "Termius.exe", query);
  }
  const { calls, run } = recorder();
  await openAnyWindowsApp("termius", { ...opts, run });
  assert.equal(calls[0].file, programs + "\\Termius\\Termius.exe");
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.cwd, programs + "\\Termius");
});

test("helper and uninstaller executables are never the app", async () => {
  const programs = "C:\\Users\\Test\\AppData\\Local\\Programs";
  const opts = resolverOpts({
    listDir: listDirFrom({
      [programs]: [dir("Termius")],
      [programs + "\\Termius"]: ["Uninstall Termius.exe", "crashpad.exe"],
    }),
  });
  await assert.rejects(resolveWindowsApp("termius", opts), /was not found/);
});

test("Store apps resolve by AUMID and open through the Apps folder", async () => {
  const opts = resolverOpts({
    storeApps: [
      {
        name: "Calculator",
        aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
      },
      { Name: "Termius", AppID: "Crystalnix.Termius_abc123!App" },
    ],
  });
  const resolved = await resolveWindowsApp("termius", opts);
  assert.equal(resolved.kind, "store");
  assert.equal(resolved.aumid, "Crystalnix.Termius_abc123!App");

  const { calls, run } = recorder();
  await openAnyWindowsApp("Termius", { ...opts, run });
  assert.equal(calls[0].file, "C:\\Windows\\explorer.exe");
  assert.deepEqual(calls[0].args, [
    "shell:AppsFolder\\Crystalnix.Termius_abc123!App",
  ]);
  assert.equal(calls[0].options.shell, false);
});

test("registry App Paths and uninstall entries resolve to the exe", async () => {
  const appPaths = resolverOpts({
    readRegistry: async () => [
      { name: "Termius", path: "C:\\Apps\\Termius\\Termius.exe" },
    ],
  });
  let resolved = await resolveWindowsApp("termius", appPaths);
  assert.equal(resolved.kind, "exe");
  assert.equal(resolved.path, "C:\\Apps\\Termius\\Termius.exe");
  assert.equal(resolved.exe, "Termius.exe");
  assert.equal(resolved.source, "registry");

  const uninstall = resolverOpts({
    readRegistry: async () => [
      {
        name: "Termius",
        displayIcon: '"C:\\Apps\\Termius\\Termius.exe",0',
        installLocation: "C:\\Apps\\Termius",
      },
      { name: "Other", installLocation: "C:\\Apps\\Other" },
    ],
  });
  resolved = await resolveWindowsApp("Termius", uninstall);
  assert.equal(resolved.path, "C:\\Apps\\Termius\\Termius.exe");

  const locationOnly = resolverOpts({
    listDir: listDirFrom({
      "C:\\Apps\\Termius": ["Termius.exe", "Uninstall.exe"],
    }),
    readRegistry: async () => [
      { name: "Termius", installLocation: "C:\\Apps\\Termius" },
    ],
  });
  resolved = await resolveWindowsApp("termius", locationOnly);
  assert.equal(resolved.path, "C:\\Apps\\Termius\\Termius.exe");
});

test("default registry reader parses reg.exe App Paths output", async () => {
  const output = [
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Termius.exe",
    "    (Default)    REG_SZ    C:\\Apps\\Termius\\Termius.exe",
    "    Path    REG_SZ    C:\\Apps\\Termius",
    "",
  ].join("\r\n");
  const opts = resolverOpts({
    readRegistry: undefined,
    platform: "win32",
    execFile(file, args, options, callback) {
      assert.equal(file, "reg.exe");
      assert.equal(options.shell, false);
      callback(
        null,
        args[1].startsWith("HKCU") && args[1].includes("App Paths")
          ? output
          : "",
      );
    },
  });
  delete opts.readRegistry;
  const resolved = await resolveWindowsApp("termius", opts);
  assert.equal(resolved.path, "C:\\Apps\\Termius\\Termius.exe");
  assert.equal(resolved.source, "registry");
});

test("learned target wins over Start Menu; stale learned falls through", async () => {
  const opts = resolverOpts({
    learned: { termius: "D:\\Portable\\Termius.exe" },
    listDir: listDirFrom({ [startMenu]: ["Termius.lnk"] }),
  });
  let resolved = await resolveWindowsApp("Termius", opts);
  assert.equal(resolved.path, "D:\\Portable\\Termius.exe");
  assert.equal(resolved.source, "learned");

  resolved = await resolveWindowsApp("termius", {
    ...opts,
    exists: () => false,
  });
  assert.equal(resolved.kind, "shortcut");
  assert.equal(resolved.source, "start-menu");

  resolved = await resolveWindowsApp("termius", {
    ...resolverOpts(),
    learned: { Termius: { aumid: "Crystalnix.Termius_abc123!App" } },
  });
  assert.equal(resolved.kind, "store");
  assert.equal(resolved.aumid, "Crystalnix.Termius_abc123!App");
});

test("portable exe on the Desktop is the last fallback", async () => {
  const opts = resolverOpts({
    listDir: listDirFrom({
      "C:\\Users\\Test\\Desktop": ["Termius.exe"],
      "C:\\Users\\Test\\Downloads": ["notes.txt"],
    }),
  });
  const resolved = await resolveWindowsApp("termius", opts);
  assert.equal(resolved.path, "C:\\Users\\Test\\Desktop\\Termius.exe");
  assert.equal(resolved.source, "portable");
});

test("not found says what was searched, never that it is unlisted", async () => {
  await assert.rejects(resolveWindowsApp("Termius", resolverOpts()), {
    message:
      "Termius was not found. Searched Start Menu, installed apps, Program Files, Store apps, Desktop and Downloads.",
  });
  const { run } = recorder();
  await assert.rejects(openAnyWindowsApp("Termius", resolverOpts({ run })), {
    message:
      "Termius was not found. Searched Start Menu, installed apps, Program Files, Store apps, Desktop and Downloads.",
  });
});

test("paths and unsafe learned values cannot become launch commands", async () => {
  for (const name of ["C:\\Apps\\Termius.exe", "termius; calc", "../termius"])
    await assert.rejects(
      openAnyWindowsApp(name, resolverOpts({ run: assert.fail })),
      /was not found/,
    );
  for (const learned of [
    { termius: "C:\\Apps\\..\\evil.exe" },
    { termius: "relative\\Termius.exe" },
    { termius: "C:\\Apps\\Termius.bat" },
    { termius: "\\\\server\\share\\Termius.exe" },
  ])
    await assert.rejects(
      resolveWindowsApp("termius", resolverOpts({ learned })),
      /was not found/,
    );
});

test("known apps keep their fixed launch, then fall back to search", async () => {
  const file = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const { calls, run } = recorder();
  const opened = await openAnyWindowsApp("Google Chrome", {
    ...resolverOpts({ run }),
  });
  assert.deepEqual(opened, {
    label: "Google Chrome",
    kind: "exe",
    exe: "chrome.exe",
    source: "known",
  });
  assert.equal(calls[0].file, file);

  // Chrome missing from the standard place: a Start Menu shortcut still opens.
  const fallback = recorder();
  const viaShortcut = await openAnyWindowsApp("chrome", {
    ...resolverOpts({
      exists: () => false,
      listDir: listDirFrom({ [startMenu]: ["Google Chrome.lnk"] }),
      run: fallback.run,
    }),
  });
  assert.equal(viaShortcut.kind, "shortcut");
  assert.equal(viaShortcut.path, startMenu + "\\Google Chrome.lnk");
  assert.deepEqual(fallback.calls[0].args, [startMenu + "\\Google Chrome.lnk"]);
});
