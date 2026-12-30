const { installedApps, openWindowsApp, browserUrl } = require("./windows-apps");

const processes = {
  chrome: ["chrome"], edge: ["msedge"], word: ["winword"], excel: ["excel"],
  explorer: ["explorer"], notepad: ["notepad"], calc: ["calculatorapp", "calculator"],
  vscode: ["code"], teams: ["ms-teams"], whatsapp: ["whatsapp"], wechat: ["wechat", "weixin"],
};
function matches(t, app) {
  return processes[app]?.includes(t.label.toLowerCase()) === true;
}

const system = [
  "选择 Windows 任务的起始工具。只输出一个 JSON 对象。只根据用户明确要求选择，不能从窗口推断额外操作。",
  '默认 {"action":"current"}，包括对当前画面操作、提问、讨论、否定、应用内的打开菜单等。',
  '指定浏览器访问网站时直接 {"action":"open_url","app":"chrome","url":"https://example.org/"}，即使浏览器已打开也优先用此工具。只用用户明确指定的网站，根据网站名称填入真实官网地址，不要照抄示例。禁止拼接额外数据、搜索词、凭证。浏览器只支持 chrome 或 edge。',
  '仅切换到已打开应用时 {"action":"focus_window","window":1}，使用 windows 中唯一对应的编号。',
  '启动应用或需要操作另一个尚未打开的应用时 {"action":"launch_app","app":"应用ID"}，文件传输助手用 filehelper。目录外应用用 {"action":"menu_app","name":"准确的开始菜单应用名"}。',
  "只做起始选择，后续任务由视觉模型继续完成。",
].join("\n");

function parseChoice(text, apps, windows) {
  const a = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  const keys = Object.keys(a).sort().join(",");
  if (a.action === "current" && keys === "action") return null;
  if (a.action === "focus_window" && keys === "action,window" && Number.isInteger(a.window)) {
    const w = windows[a.window - 1];
    if (w && windows.filter(t => t.label === w.label).length > 1) throw Error("该应用有多个窗口，请先选中目标窗口");
    if (w) return { action: a.action, target: w, detail: "切换到 " + w.label };
  }
  if (a.action === "menu_app" && keys === "action,name" && typeof a.name === "string" && a.name.length <= 65) {
    const file = require("./start-menu").menuApp(a.name);
    if (!file) throw Error("找不到可安全启动的应用");
    return { ...a, file, detail: "打开开始菜单应用 " + a.name };
  }
  if (apps.includes(a.app)) {
    if (a.action === "launch_app" && keys === "action,app") return { ...a, detail: "打开 " + a.app };
    if (a.action === "open_url" && keys === "action,app,url") {
      const url = browserUrl(a.app, a.url);
      return { ...a, url, detail: a.app + " 访问 " + url };
    }
  }
  throw Error("无法确认应用操作，请明确应用或网页");
}

function createAppTools(desktop, { launch = openWindowsApp, menu, wechat, list = installedApps } = {}) {
  return {
    async plan(instruction, ask) {
      const apps = [...list(), "filehelper"];
      const windows = desktop.appWindows().filter(t => apps.some(app => matches(t, app)));
      const content = JSON.stringify({ instruction, apps, windows: windows.map((t, i) => ({ window: i + 1, app: t.label })) });
      const text = await ask(system, content);
      return parseChoice(text, apps, windows);
    },
    async execute(a, token, sleep) {
      token.check();
      let expected = a.app;
      if (a.target) {
        const t = desktop.identify(a.target.h);
        if (t.pid !== a.target.pid || t.label !== a.target.label) throw Error("目标窗口已变化");
        desktop.focus(t.h);
      } else if (a.file) {
        if (require("./start-menu").menuApp(a.name) !== a.file) throw Error("启动项已变化");
        if (await menu(a.file)) throw Error("启动失败");
      } else if (["wechat", "filehelper"].includes(a.app)) {
        expected = "wechat";
        await wechat(token, a.app === "filehelper");
      } else {
        await launch(a.app, { url: a.url });
      }
      const exe = a.file && require("node:path").win32.basename(a.file).replace(/\.exe$/i, "").toLowerCase();
      for (let i = 0; i < 40; i++) {
        await sleep(i === 0 && a.url ? 800 : 150);
        token.check();
        let t;
        try { t = desktop.identify(); } catch { continue; }
        if (a.target ? t.h === a.target.h && t.pid === a.target.pid :
            exe ? t.label.toLowerCase() === exe : matches(t, expected)) return t;
      }
      throw Error("未能确认目标应用已在前台，已停止操作");
    },
  };
}

module.exports = { createAppTools, parseChoice };
