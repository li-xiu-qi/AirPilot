const fs = require("node:fs");
const path = require("node:path");
function eligible(file) {
  return (
    /^[a-z]:\\.+\.exe$/i.test(file) &&
    !/(?:unins|uninstall|卸载|setup|installer|\\windows\\|\\(?:cmd|powershell|pwsh|bash|wscript|cscript|mshta|rundll32|regsvr32|wt|python|node)\.exe$)/i.test(
      file,
    )
  );
}
function menuApp(name) {
  if (process.platform !== "win32") return undefined;
  if (!name || /卸载|uninstall|[\\/:*?"<>|]/i.test(name)) return;
  const matches = new Set();
  function scan(dir, depth) {
    if (depth > 5) return;
    let list;
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) scan(file, depth + 1);
      else if (
        e.isFile() &&
        e.name.toLowerCase() === name.toLowerCase() + ".lnk"
      ) {
        try {
          const link = require("electron").shell.readShortcutLink(file);
          if (
            !link.args &&
            eligible(link.target) &&
            fs.realpathSync.native(link.target).toLowerCase() ===
              link.target.toLowerCase()
          )
            matches.add(link.target);
        } catch {}
      }
    }
  }
  for (const root of [process.env.APPDATA, process.env.ProgramData])
    if (root) scan(path.join(root, "Microsoft/Windows/Start Menu/Programs"), 0);
  if (matches.size > 1) throw Error("多个同名应用，请手动选择");
  return [...matches][0];
}
module.exports = { eligible, menuApp };
