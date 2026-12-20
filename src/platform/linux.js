// Linux X11 桌面驱动：xdotool 负责窗口激活/几何/键鼠事件，xprop 负责 _NET_WM_PID/WM_NAME，xdg-open 负责应用打开。
// 不依赖 user32.dll / koffi；顶层 require 不执行外部命令。Wayland 会话给出明确的 X11 降级提示。
const { pointFromImagePermille } = require("../vision");
const { sampleDragPath } = require("../core");

const KEY_MAP = Object.freeze({
  "ctrl+c": "ctrl+c",
  "ctrl+v": "ctrl+v",
  "ctrl+x": "ctrl+x",
  "ctrl+a": "ctrl+a",
  "ctrl+z": "ctrl+z",
  "ctrl+y": "ctrl+y",
  "ctrl+f": "ctrl+f",
  "ctrl+s": "ctrl+s",
  tab: "Tab",
  "shift+tab": "shift+Tab",
  space: "space",
  enter: "Return",
  backspace: "BackSpace",
  delete: "Delete",
  escape: "Escape",
  pgup: "Prior",
  pgdn: "Next",
  end: "End",
  home: "Home",
  left: "Left",
  up: "Up",
  right: "Right",
  down: "Down",
  "win+ctrl+left": "super+ctrl+Left",
  "win+ctrl+right": "super+ctrl+Right",
});

// X11 滚动按钮号：4=上、5=下、6=左、7=右
const SCROLL_BUTTON = { up: 4, down: 5, left: 6, right: 7 };

const APP_COMMANDS = Object.freeze({
  chrome: ["google-chrome"],
  edge: ["microsoft-edge"],
  notepad: ["gedit"],
  calc: ["gnome-calculator"],
  explorer: ["xdg-open"],
  vscode: ["code"],
  firefox: ["firefox"],
  terminal: ["x-terminal-emulator"],
});

function isWaylandSession(env = process.env) {
  if (env.AIRPILOT_FORCE_X11 === "1") return false;
  return env.XDG_SESSION_TYPE === "wayland" || (!!env.WAYLAND_DISPLAY && !env.DISPLAY);
}

function parseShellGeometry(text) {
  const out = String(text || "");
  const num = (key) => {
    const m = out.match(new RegExp(`(?:^|\\n)${key}=(-?\\d+)`, "m"));
    return m ? Number(m[1]) : NaN;
  };
  const x = num("X"), y = num("Y"), w = num("WIDTH"), height = num("HEIGHT");
  if (![x, y, w, height].every(Number.isFinite) || w <= 0 || height <= 0)
    throw Error("无法解析 X11 窗口几何信息");
  return { x, y, w, height };
}

function parseXpropMeta(text) {
  const out = String(text || "");
  const pidMatch = out.match(/_NET_WM_PID(?:\([^)]*\))?\s*=\s*(\d+)/);
  const nameMatch =
    out.match(/_NET_WM_NAME(?:\([^)]*\))?\s*=\s*"([\s\S]*)"/) ||
    out.match(/WM_NAME(?:\([^)]*\))?\s*=\s*"([\s\S]*)"/);
  return { pid: pidMatch ? Number(pidMatch[1]) : 0, title: nameMatch ? nameMatch[1] : "" };
}

function createLinuxDriver(deps = {}) {
  const childProcess = require("node:child_process");
  const execFileImpl =
    deps.execFile || ((cmd, args, opts, cb) => childProcess.execFile(cmd, args, opts, cb));
  const execFileSyncImpl = deps.execFileSync || childProcess.execFileSync;
  const env = deps.env || process.env;
  const selfPid = deps.selfPid ?? process.pid;

  let lastSyntheticAt = 0;

  function assertX11() {
    if (isWaylandSession(env))
      throw Object.assign(
        Error("当前为 Wayland 会话，xdotool/xprop 仅支持 X11 窗口控制。请切换登录会话到 GNOME on Xorg / X11（或开启 XWayland 并设置 DISPLAY）后重试。"),
        { code: "WAYLAND_UNSUPPORTED" },
      );
    if (!env.DISPLAY)
      throw Object.assign(
        Error("未检测到 DISPLAY 环境变量，无法连接 X11 显示服务器。请在桌面图形会话中运行，或检查 X11 转发配置。"),
        { code: "X11_UNAVAILABLE" },
      );
  }

  function runSync(cmd, args) {
    assertX11();
    try {
      return String(execFileSyncImpl(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] }) || "");
    } catch (e) {
      throw Error(`X11 命令失败（${cmd}）：${String(e.stderr || e.message || e).trim().slice(0, 200)}`);
    }
  }

  function runAsync(cmd, args, opts = {}) {
    assertX11();
    return new Promise((resolve, reject) => {
      execFileImpl(cmd, args, { timeout: 6000, ...opts }, (err, stdout, stderr) => {
        if (err) reject(Error(String(stderr || err.message || "命令失败").trim()));
        else resolve(String(stdout || ""));
      });
    });
  }

  function touchSynthetic() {
    lastSyntheticAt = Date.now();
  }

  function active() {
    const out = runSync("xdotool", ["getactivewindow"]).trim();
    const id = Number(out);
    return Number.isSafeInteger(id) && id > 0 ? id : 0;
  }

  function identify(h = 0) {
    const wid = h ? String(h) : String(active());
    if (!wid || wid === "0") throw Error("请先选中要控制的应用");
    const geo = parseShellGeometry(runSync("xdotool", ["getwindowgeometry", "--shell", wid]));
    const meta = parseXpropMeta(runSync("xprop", ["-id", wid, "_NET_WM_PID", "_NET_WM_NAME", "WM_NAME"]));
    if (!meta.pid || meta.pid === selfPid) throw Error("请先选中其他应用");
    if (geo.w < 30 || geo.height < 30) throw Error("窗口太小");
    const title = meta.title;
    return { h: Number(wid), pid: meta.pid, x: geo.x, y: geo.y, w: geo.w, height: geo.height, label: title || `pid:${meta.pid}`, title, edit: 0 };
  }

  function focus(h) {
    const wid = Number(h);
    if (!Number.isSafeInteger(wid) || wid <= 0) throw Error("目标窗口句柄无效");
    runSync("xdotool", ["windowactivate", "--sync", String(wid)]);
    touchSynthetic();
    return 1;
  }

  function isRelatedWindow(t, h) {
    if (!t || !h) return false;
    if (t.h === Number(h)) return true;
    try {
      const meta = parseXpropMeta(runSync("xprop", ["-id", String(h), "_NET_WM_PID"]));
      return !!meta.pid && meta.pid === t.pid;
    } catch {
      return false;
    }
  }

  function isAllowedActive(t, h) {
    if (!t) return false;
    const cur = Number(h || active());
    return cur === t.h || isRelatedWindow(t, cur);
  }

  function busy() {
    return false;
  }

  function check(t) {
    if (!t) throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    const cur = active();
    if (!cur || !isAllowedActive(t, cur))
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    let now;
    try {
      now = identify(t.h);
    } catch {
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    }
    if (["pid", "x", "y", "w", "height"].some((k) => t[k] !== now[k]))
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
  }

  function pointer() {
    const out = runSync("xdotool", ["getmouselocation", "--shell"]);
    const x = out.match(/^X=(-?\d+)/m), y = out.match(/^Y=(-?\d+)/m);
    if (!x || !y) throw Error("无法读取鼠标位置");
    return { x: Number(x[1]), y: Number(y[1]) };
  }

  // X11 缺少跨桌面统一的 WindowFromPoint 语义，采用窗口外框包含 + 当前前台窗口归属双重判定
  function hit(t, x, y, popup = false, clickScope = "popups") {
    if (!t || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (x < t.x || x >= t.x + t.w || y < t.y || y >= t.y + t.height) {
      if (!(clickScope === "display" && x >= 0 && y >= 0)) return false;
    }
    try {
      const cur = active();
      if (!cur) return false;
      if (cur === t.h) return true;
      return isAllowedActive(t, cur);
    } catch {
      return false;
    }
  }

  function location(t, a, frame = null, clickScope = "popups") {
    const { x, y } = pointFromImagePermille(frame, t, a.x ?? 500, a.y ?? 500);
    if (a.action === "scroll") {
      const m = pointer();
      if (hit(t, m.x, m.y, false, clickScope)) return m;
    }
    if (!hit(t, x, y, a.ownedPopup, clickScope))
      throw Error("目标被其他窗口遮挡或超出允许点击范围，请移开后重试");
    return { x, y };
  }

  function postPointer(t, a, p, clickScope = "popups") {
    if (!hit(t, p.x, p.y, a.ownedPopup, clickScope))
      throw Error("目标被其他窗口遮挡，未移动鼠标");
    dispatchPointerAction(a, p);
  }

  function dispatchPointerAction(a, p) {
    touchSynthetic();
    runSync("xdotool", ["mousemove", "--sync", String(p.x), String(p.y)]);
    if (a.action === "move") return;
    if (a.action === "scroll") {
      const btn = SCROLL_BUTTON[a.direction] || 5;
      const amount = Math.max(1, Math.min(20, Math.round(a.amount || 3)));
      runSync("xdotool", ["click", "--repeat", String(amount), "--delay", "20", String(btn)]);
    } else if (a.action === "double_click") {
      runSync("xdotool", ["click", "--repeat", "2", "--delay", "80", "1"]);
    } else if (a.action === "right_click") {
      runSync("xdotool", ["click", "3"]);
    } else {
      runSync("xdotool", ["click", "1"]);
    }
    touchSynthetic();
  }

  function apply(t, a, takeMouse = false, ctx = {}) {
    check(t);
    const clickScope = ctx.clickScope || "popups";
    const frame = ctx.frame || null;
    if (a.action === "move_rel") {
      const dx = Math.trunc(Number(a.dx)), dy = Math.trunc(Number(a.dy));
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0))
        throw Error("相对位移 dx、dy 需为非零整数");
      runSync("xdotool", ["mousemove_relative", "--", String(dx), String(dy)]);
      touchSynthetic();
      return;
    }
    if (a.action === "write") {
      if (Array.from(String(a.text || "")).length !== 1 || /[\x00-\x1f\x7f]/.test(a.text))
        throw Error("不支持的输入");
      runSync("xdotool", ["type", "--clearmodifiers", "--delay", "12", "--", a.text]);
      touchSynthetic();
      return;
    }
    if (a.action === "press") {
      if (!Object.hasOwn(KEY_MAP, a.key)) throw Error("不支持此快捷键");
      runSync("xdotool", ["key", "--clearmodifiers", KEY_MAP[a.key]]);
      touchSynthetic();
      return;
    }
    if (["click", "double_click", "right_click", "move", "scroll"].includes(a.action)) {
      const p = location(t, a, frame, clickScope);
      dispatchPointerAction(a, p);
      return;
    }
    throw Error("不支持该动作");
  }

  async function applyDrag(t, a, takeMouse = false, signal, checkStep = () => {}, ctx = {}) {
    const unitPts = sampleDragPath(a.path);
    const pts = unitPts.map((u) => pointFromImagePermille(ctx.frame || null, t, u.x, u.y));
    if (!hit(t, pts[0].x, pts[0].y, a.ownedPopup, ctx.clickScope || "popups"))
      throw Error("拖拽起点被遮挡，未开始拖拽");
    touchSynthetic();
    runSync("xdotool", ["mousemove", "--sync", String(pts[0].x), String(pts[0].y)]);
    runSync("xdotool", ["mousedown", "1"]);
    let pressed = true;
    try {
      for (const p of pts.slice(1)) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, 16);
          function onAbort() {
            clearTimeout(timer);
            reject(Object.assign(Error("任务已取消"), { code: "ABORTED" }));
          }
          if (signal?.aborted) return onAbort();
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        checkStep();
        runSync("xdotool", ["mousemove", String(p.x), String(p.y)]);
        touchSynthetic();
      }
      runSync("xdotool", ["mouseup", "1"]);
      pressed = false;
    } finally {
      if (pressed) {
        try { runSync("xdotool", ["mouseup", "1"]); } catch { /* 会话异常时尽力松开 */ }
      }
      touchSynthetic();
    }
  }

  function field(signal) {
    // X11 原生不暴露输入控件 password 标志（需 AT-SPI 总线），这里校验焦点窗口存在并返回窗口句柄令牌
    return new Promise((resolve, reject) => {
      execFileImpl("xdotool", ["getwindowfocus"], { timeout: 2000, signal }, (err, stdout) => {
        const id = String(stdout || "").trim();
        if (err || !id || id === "0") reject(Error("无法确认输入焦点"));
        else resolve(`x11:${id}`);
      });
    });
  }

  function locateText() {
    return Promise.resolve(null);
  }

  function listRelatedPopups() {
    return [];
  }

  function releaseAllInput() {
    try {
      runSync("xdotool", ["mouseup", "1"]);
    } catch { /* 降级释放 */ }
    touchSynthetic();
    return 0;
  }

  function syntheticActive() {
    return Date.now() - lastSyntheticAt < 500;
  }

  // 应用打开：优先按别名解析 Linux 桌面文件经 xdg-open 启动，否则用固定白名单命令；再退化到 xdg-open <名称>
  async function launchApp(name) {
    const raw = String(name || "").trim();
    if (!raw || raw.length > 60 || /[\n\r\x00;"'`$]/.test(raw))
      throw Error("不支持的应用名称");
    const key = raw.toLowerCase();
    if (key === "wechat" || key === "filehelper") {
      throw Error("Linux 驱动暂不支持微信文件传输助手的内置定位流程，请手动打开微信后下达视觉任务");
    }
    if (APP_COMMANDS[key]) {
      const [cmd, ...rest] = APP_COMMANDS[key];
      await runAsync(cmd, key === "explorer" ? [env.HOME || "/home"] : rest);
      return;
    }
    const desktopFile = `/usr/share/applications/${raw.replace(/\.desktop$/i, "")}.desktop`;
    try {
      await runAsync("xdg-open", [desktopFile]);
    } catch {
      await runAsync("xdg-open", [raw]);
    }
  }

  return {
    platform: "linux",
    active,
    identify,
    focus,
    check,
    postPointer,
    apply,
    applyDrag,
    busy,
    pointer,
    field,
    location,
    locateText,
    hit,
    isRelatedWindow,
    isAllowedActive,
    releaseAllInput,
    syntheticActive,
    getCursorPos: pointer,
    listRelatedPopups,
    launchApp,
  };
}

const driver = createLinuxDriver();
module.exports = { ...driver, createLinuxDriver, isWaylandSession, parseShellGeometry, parseXpropMeta, KEY_MAP };
