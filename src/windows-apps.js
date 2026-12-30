const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { statSync, realpathSync } = require("node:fs");
const { win32: path } = require("node:path");

const office = (exe) => [
  "Microsoft Office/root/Office16/" + exe,
  "Microsoft Office/Office16/" + exe,
];
const apps = {
  wechat: {
    label: "微信",
    paths: ["Tencent/Weixin/Weixin.exe", "Tencent/WeChat/WeChat.exe"],
  },
  chrome: {
    label: "Chrome",
    paths: ["Google/Chrome/Application/chrome.exe"],
    user: "Google/Chrome/Application/chrome.exe",
  },
  notepad: { label: "记事本", system: "notepad.exe" },
  calc: { label: "计算器", system: "calc.exe" },
  explorer: { label: "文件资源管理器", system: "explorer.exe" },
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
function resolveApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
  } = {},
) {
  if (process.platform !== "win32")
    throw Error("openWindowsApp 仅支持 Windows；非 Windows 平台请使用平台驱动的 launchApp");
  if (!windowsApps.includes(name)) throw Error("Unsupported app");
  const app = apps[name];
  const candidates = [];
  const add = (root, relative) => {
    if (/^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes(".."))
      candidates.push(path.join(root, relative));
  };
  const args = [];
  if (app.system) add(env.SystemRoot, "System32/" + app.system);
  if (name === "explorer") add(env.SystemRoot, "explorer.exe");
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
      for (const relative of app.paths ?? []) add(root, relative);
    if (app.user) add(env.LOCALAPPDATA, app.user);
  }
  const file = candidates.find(exists);
  if (!file)
    throw Error(
      app.label + " was not found in a standard Windows installation.",
    );
  return { file, args };
}

function installedApps() {
  return windowsApps.filter(name => {
    try { resolveApp(name); return true; } catch { return false; }
  });
}

function browserUrl(name, value) {
  if (!["chrome", "edge"].includes(name) || typeof value !== "string" ||
      !/^https:\/\//i.test(value) || /[\s\\\x00-\x1f]/.test(value)) throw Error("仅允许浏览器打开 HTTPS 网页");
  const url = new URL(value);
  const host = url.hostname;
  if (url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ||
      host.endsWith(".localhost") || host.endsWith(".local") || url.href.length > 180)
    throw Error("请核对网站域名和地址");
  return url.href;
}

async function openWindowsApp(name, options = {}) {
  const { run = spawn, url } = options;
  const { file, args } = resolveApp(name, options);
  if (url !== undefined) args.push("--new-window", browserUrl(name, url));
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
  } catch {
    // A spawn error can contain the user's full installation path.
    throw Error("Could not open " + apps[name].label + ".");
  }
}

module.exports = { windowsApps, openWindowsApp, installedApps, browserUrl };
