// Build marker so Miko can confirm the new exe is running, not an old
// extracted folder. Release workflow writes build-info.json with the
// commit SHA and date before packaging; dev builds say "dev".
const fs = require("fs");
const path = require("path");

function buildInfo() {
  let injected = {};
  try {
    injected = JSON.parse(
      fs.readFileSync(path.join(__dirname, "build-info.json"), "utf8"),
    );
  } catch {}
  let version = injected.version || "";
  if (!version) {
    try {
      version = require("../package.json").version;
    } catch {
      version = "0.0.0";
    }
  }
  const sha = String(injected.sha || "dev").slice(0, 7);
  const date = injected.date || "";
  return {
    version,
    sha,
    date,
    label: `build ${version}+${sha}${date ? " · " + date : ""}`,
  };
}
module.exports = { buildInfo };
