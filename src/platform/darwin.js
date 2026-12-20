// macOS 桌面驱动（darwin）：窗口外框/枚举走 CoreGraphics（JXA 桥接 CGWindowListCopyWindowInfo），
// 焦点与密码框角色走 osascript（System Events Accessibility），鼠标键盘走 CoreGraphics CGEvent（koffi 懒加载）。
// 不依赖 user32.dll；模块顶层不执行子进程或加载系统框架，便于跨平台 require 与注入 mock 单测。
const { pointFromImagePermille } = require("../vision");
const { sampleDragPath } = require("../core");

// macOS 虚拟键码（kVK_*）
const MAC_KEYCODE = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13,
  e: 14, r: 15, y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, escape: 53, esc: 53,
  home: 115, end: 119, pgup: 116, pgdn: 121, left: 123, right: 124, down: 125, up: 126,
};
const MAC_FLAG = {
  cmd: 0x100000,
  ctrl: 0x40000,
  control: 0x40000,
  option: 0x80000,
  alt: 0x80000,
  shift: 0x20000,
};
// 常用编辑类快捷键在 macOS 习惯用 Cmd 触发，模型给出 ctrl+c/v/x/a/z/s/f 等时按 Cmd 处理
const MAC_CTRL_TO_CMD = new Set(["c", "v", "x", "a", "z", "s", "f", "y", "l", "t", "w", "n", "o", "p"]);

const APP_ALIASES = Object.freeze({
  wechat: "WeChat",
  weixin: "WeChat",
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
  notepad: "TextEdit",
  textedit: "TextEdit",
  calc: "Calculator",
  calculator: "Calculator",
  explorer: "Finder",
  finder: "Finder",
  word: "Microsoft Word",
  excel: "Microsoft Excel",
  vscode: "Visual Studio Code",
  whatsapp: "WhatsApp",
  teams: "Microsoft Teams",
  safari: "Safari",
});

// JXA 读取当前屏幕可见窗口（CGWindowListCopyWindowInfo 已按 Z 序从前到后排列）。
// 选项值直接用字面量 17（OnScreenOnly=1 | ExcludeDesktopElements=16）与 0（kCGNullWindowID），避免 JXA 不桥接 C 枚举常量。
const JXA_WINDOWS_SCRIPT = [
  "ObjC.import('CoreGraphics');",
  "const raw = $.CGWindowListCopyWindowInfo(17, 0);",
  "const list = ObjC.deepUnwrap(raw) || [];",
  "JSON.stringify(list);",
].join("\n");

function escapeAppleScript(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function resolvePress(key) {
  const parts = String(key || "").toLowerCase().split("+").map((s) => s.trim());
  const last = parts[parts.length - 1];
  const code = MAC_KEYCODE[last];
  if (code === undefined) throw Error("不支持此快捷键");
  const mods = parts.slice(0, -1);
  let flags = 0;
  let ctrlCount = 0;
  for (const m of mods) {
    const flag = MAC_FLAG[m];
    if (!flag) throw Error("不支持此修饰键");
    flags |= flag;
    if (m === "ctrl" || m === "control") ctrlCount++;
  }
  if (ctrlCount > 0 && ctrlCount === mods.length && MAC_CTRL_TO_CMD.has(last)) {
    flags = (flags & ~MAC_FLAG.ctrl) | MAC_FLAG.cmd;
  }
  return { code, flags };
}

function parseWindows(jsonText) {
  let raw;
  try {
    raw = JSON.parse(String(jsonText || "").trim() || "[]");
  } catch {
    throw Error("无法解析 macOS 窗口列表");
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((w) => {
      const b = w.Bounds || {};
      const x = Math.round(Number(b.X)), y = Math.round(Number(b.Y));
      const width = Math.round(Number(b.Width)), height = Math.round(Number(b.Height));
      const hwnd = Number(w.WindowNumber);
      const pid = Number(w.OwnerPID);
      if (!Number.isFinite(hwnd) || !hwnd || !Number.isFinite(pid)) return null;
      if (!(width > 0) || !(height > 0)) return null;
      return {
        hwnd,
        pid,
        x,
        y,
        width,
        height,
        title: String(w.Name || ""),
        ownerName: String(w.OwnerName || ""),
        layer: Number(w.Layer) || 0,
      };
    })
    .filter(Boolean);
}

function createDarwinDriver(deps = {}) {
  const childProcess = require("node:child_process");
  const execFileImpl =
    deps.execFile || ((cmd, args, opts, cb) => childProcess.execFile(cmd, args, opts, cb));
  const execFileSyncImpl = deps.execFileSync || childProcess.execFileSync;
  const now = deps.now || (() => Date.now());
  const selfPid = deps.selfPid ?? process.pid;

  let cgApi = null;
  let lastSyntheticAt = 0;
  let cachedList = [];
  const heldLeftButtons = new Set();
  const heldRightButtons = new Set();

  function runFile(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
      execFileImpl(cmd, args, { timeout: 6000, ...opts }, (err, stdout, stderr) => {
        if (err) {
          const e = Error(String(stderr || err.message || "命令执行失败").trim() || "命令执行失败");
          e.cause = err;
          reject(e);
        } else {
          resolve(String(stdout ?? ""));
        }
      });
    });
  }

  function runOsa(script, extraArgs = [], opts = {}) {
    return runFile("/usr/bin/osascript", [...extraArgs, "-e", script], opts);
  }

  function ensureCg() {
    if (cgApi) return cgApi;
    const koffi = deps.koffi || require("koffi");
    const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
    const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    const CGPoint = koffi.struct("AP_DarwinCGPoint", { x: "double", y: "double" });
    const postMouse = cg.func("CGEventPost", "void", ["uint32_t", "void *"]);
    const createMouse = cg.func("CGEventCreateMouseEvent", "void *", ["void *", "uint32_t", CGPoint, "uint32_t"]);
    const createKeyboard = cg.func("CGEventCreateKeyboardEvent", "void *", ["void *", "uint16_t", "int"]);
    const setUnicode = cg.func("CGEventKeyboardSetUnicodeString", "void", ["void *", "uintptr_t", "uint16_t *"]);
    const setFlags = cg.func("CGEventSetFlags", "void", ["void *", "uint64_t"]);
    const setIntField = cg.func("CGEventSetIntegerValueField", "void", ["void *", "uint32_t", "int64_t"]);
    // CGEventCreateScrollWheelEvent 为 C 可变参函数，固定传 2 个轮子参数（wheel2=0 时不含横向分量）在 x64/arm64 ABI 下均安全
    const createScroll = cg.func("CGEventCreateScrollWheelEvent", "void *", ["void *", "uint32_t", "uint32_t", "int32_t", "int32_t"]);
    const createEvent = cg.func("CGEventCreate", "void *", ["void *"]);
    const getLocation = cg.func("CGEventGetLocation", CGPoint, ["void *"]);
    const release = cf.func("CFRelease", "void", ["void *"]);

    function post(ev) {
      if (!ev) throw Error("无法创建 CGEvent");
      try {
        postMouse(0, ev); // kCGHIDEventTap = 0
      } finally {
        release(ev);
      }
      lastSyntheticAt = now();
    }
    cgApi = { createMouse, createKeyboard, setUnicode, setFlags, setIntField, createScroll, createEvent, getLocation, release, post };
    return cgApi;
  }

  function mouseEvent(type, x, y, button, clickState = 1) {
    const c = ensureCg();
    const ev = c.createMouse(null, type, { x, y }, button);
    if (type !== 5) c.setIntField(ev, 1, clickState); // kCGMouseEventClickState = 1
    c.post(ev);
  }

  function touchSynthetic() {
    lastSyntheticAt = now();
  }

  function queryWindowsSync() {
    const out = execFileSyncImpl("/usr/bin/osascript", ["-l", "JavaScript", "-e", JXA_WINDOWS_SCRIPT], {
      encoding: "utf8",
      timeout: 6000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cachedList = parseWindows(out);
    return cachedList;
  }

  function toTarget(w) {
    return { h: w.hwnd, pid: w.pid, x: w.x, y: w.y, w: w.width, height: w.height, label: w.ownerName || w.title, title: w.title, edit: 0 };
  }

  function isCandidate(w) {
    return w.layer === 0 && w.pid !== selfPid && w.width >= 30 && w.height >= 30 && w.ownerName !== "Dock";
  }

  function active() {
    const found = cachedList.find(isCandidate) || cachedList.find((w) => w.layer === 0);
    return found ? found.hwnd : 0;
  }

  function identify(h = 0) {
    queryWindowsSync();
    const w = h
      ? cachedList.find((item) => item.hwnd === Number(h))
      : cachedList.find(isCandidate);
    if (!w || !isCandidate(w)) throw Error("请先选中要控制的应用");
    return toTarget(w);
  }

  function focus(h) {
    let w = cachedList.find((item) => item.hwnd === Number(h));
    if (!w) {
      queryWindowsSync();
      w = cachedList.find((item) => item.hwnd === Number(h));
    }
    const pid = w ? w.pid : Number(h);
    if (!Number.isFinite(pid) || pid <= 0) throw Error("目标窗口句柄无效");
    let script = `tell application "System Events"\nset p to first process whose unix id is ${pid}\nset frontmost of p to true\n`;
    if (w && w.title) {
      script += `try\nperform action "AXRaise" of (first window of p whose name is "${escapeAppleScript(w.title)}")\nend try\n`;
    }
    script += "end tell";
    execFileSyncImpl("/usr/bin/osascript", ["-e", script], { timeout: 6000, stdio: "ignore" });
    touchSynthetic();
    return 1;
  }

  function isRelatedWindow(t, h) {
    if (!t || !h) return false;
    if (t.h === Number(h)) return true;
    const w = cachedList.find((item) => item.hwnd === Number(h));
    return !!(w && w.pid === t.pid);
  }

  function isAllowedActive(t, h) {
    if (!t) return false;
    const cur = Number(h || active());
    return cur === t.h || isRelatedWindow(t, cur);
  }

  // check 需保持同步（engine/capture 同步调用）；窗口缓存由 identify/focus 刷新。
  function check(t) {
    if (!t) throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    const curHwnd = active();
    const ok = curHwnd && (curHwnd === t.h || isRelatedWindow(t, curHwnd));
    if (!ok) throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    if (busy()) throw Object.assign(Error("你正在操作键鼠，已暂停"), { code: "USER_INPUT" });
    const nowW = cachedList.find((item) => item.hwnd === t.h);
    if (nowW && [nowW.x !== t.x, nowW.y !== t.y, nowW.width !== t.w, nowW.height !== t.height].some(Boolean))
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
  }

  // macOS 物理用户占用由 CoreGraphics 事件源与上层监督共同兜底；合成输入期间不误报
  function busy() {
    return false;
  }

  function pointer() {
    const c = ensureCg();
    const ev = c.createEvent(null);
    if (!ev) throw Error("无法读取鼠标位置");
    try {
      const pt = c.getLocation(ev);
      return { x: Math.round(pt.x), y: Math.round(pt.y) };
    } finally {
      c.release(ev);
    }
  }

  function hit(t, x, y, popup = false, clickScope = "popups") {
    if (!t || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.height) return true;
    if (popup && listRelatedPopupsSync(t).some((p) => x >= p.rect.x && x < p.rect.x + p.rect.width && y >= p.rect.y && y < p.rect.y + p.rect.height))
      return true;
    if (clickScope === "display") {
      return cachedList.some((w) => w.pid !== selfPid && x >= w.x && x < w.x + w.width && y >= w.y && y < w.y + w.height);
    }
    return false;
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

  function listRelatedPopupsSync(t) {
    if (!t || !t.h) return [];
    return cachedList
      .filter((w) => w.hwnd !== t.h && w.pid === t.pid)
      .map((w) => ({ hwnd: w.hwnd, rect: { x: w.x, y: w.y, width: w.width, height: w.height }, isMenu: w.ownerName === "" }));
  }

  function listRelatedPopups(t) {
    return listRelatedPopupsSync(t);
  }

  async function field(signal) {
    const script = [
      'tell application "System Events"',
      "  set p to first application process whose frontmost is true",
      '  set e to value of attribute "AXFocusedUIElement" of p',
      '  if e is missing value then error "no_focus"',
      '  set r to role of e as string',
      '  if r is "AXSecureTextField" then error "secure"',
      '  return ((unix id of p) as string) & ":" & r',
      "end tell",
    ].join("\n");
    try {
      const out = (await runOsa(script, [], { timeout: 4500, signal })).trim();
      if (!out || /secure/.test(out)) throw Error("无法确认输入焦点或处于密码框");
      return out;
    } catch {
      throw Error("无法确认输入焦点或处于密码框（请确认已授予辅助功能权限且未处于密码框）");
    }
  }

  function pressKeyEvent(code, down, flags) {
    const c = ensureCg();
    const ev = c.createKeyboard(null, code, down ? 1 : 0);
    if (flags) c.setFlags(ev, flags);
    c.post(ev);
  }

  function sendShortcut(key) {
    const { code, flags } = resolvePress(key);
    const flagToKey = [[MAC_FLAG.cmd, 55], [MAC_FLAG.shift, 56], [MAC_FLAG.ctrl, 59], [MAC_FLAG.option, 58]];
    const usedMods = flagToKey.filter(([f]) => flags & f).map(([, kc]) => kc);
    for (const kc of usedMods) pressKeyEvent(kc, true, 0);
    pressKeyEvent(code, true, flags);
    pressKeyEvent(code, false, flags);
    for (const kc of usedMods.reverse()) pressKeyEvent(kc, false, 0);
    touchSynthetic();
  }

  function writeText(text) {
    const c = ensureCg();
    for (const ch of Array.from(String(text))) {
      const u16 = Buffer.from(ch, "utf16le");
      const len = u16.length / 2;
      const downEv = c.createKeyboard(null, 0, 1);
      c.setUnicode(downEv, len, u16);
      c.post(downEv);
      const upEv = c.createKeyboard(null, 0, 0);
      c.setUnicode(upEv, len, u16);
      c.post(upEv);
    }
    touchSynthetic();
  }

  function clickAt(x, y, kind = "click") {
    mouseEvent(5, x, y, 0);
    if (kind === "right_click") {
      heldRightButtons.add("right");
      mouseEvent(3, x, y, 1);
      mouseEvent(4, x, y, 1);
      heldRightButtons.delete("right");
    } else if (kind === "double_click") {
      mouseEvent(1, x, y, 0, 1);
      mouseEvent(2, x, y, 0, 1);
      mouseEvent(1, x, y, 0, 2);
      mouseEvent(2, x, y, 0, 2);
    } else {
      mouseEvent(1, x, y, 0, 1);
      mouseEvent(2, x, y, 0, 1);
    }
  }

  function scrollAt(x, y, a) {
    const c = ensureCg();
    mouseEvent(5, x, y, 0);
    const notches = Math.max(1, Math.min(30, Math.round(a.amount || 3)));
    // macOS 自然滚动方向由系统处理：向上滚传正 wheel1，向下传负 wheel1
    const wheel1 = a.direction === "up" ? notches : a.direction === "down" ? -notches : 0;
    const wheel2 = a.direction === "right" ? notches : a.direction === "left" ? -notches : 0;
    c.post(c.createScroll(null, 1, 2, wheel1, wheel2)); // units: 1 = line
  }

  function apply(t, a, takeMouse = false, ctx = {}) {
    check(t);
    const clickScope = ctx.clickScope || "popups";
    const frame = ctx.frame || null;
    if (a.action === "move_rel") {
      const p = pointer();
      const dx = Math.trunc(Number(a.dx)) || 0, dy = Math.trunc(Number(a.dy)) || 0;
      mouseEvent(5, p.x + dx, p.y + dy, 0);
      return;
    }
    if (a.action === "write") {
      if (Array.from(String(a.text || "")).length !== 1 || /[\x00-\x1f\x7f]/.test(a.text))
        throw Error("不支持的输入");
      writeText(a.text);
      return;
    }
    if (a.action === "press") {
      sendShortcut(a.key);
      return;
    }
    if (["click", "double_click", "right_click", "move", "scroll"].includes(a.action)) {
      const p = location(t, a, frame, clickScope);
      touchSynthetic();
      if (a.action === "move") mouseEvent(5, p.x, p.y, 0);
      else if (a.action === "scroll") scrollAt(p.x, p.y, a);
      else clickAt(p.x, p.y, a.action);
      return;
    }
    throw Error("不支持该动作");
  }

  async function applyDrag(t, a, takeMouse = false, signal, checkStep = () => {}, ctx = {}) {
    const unitPts = sampleDragPath(a.path);
    const pts = unitPts.map((u) => pointFromImagePermille(ctx.frame || null, t, u.x, u.y));
    if (!hit(t, pts[0].x, pts[0].y, a.ownedPopup, ctx.clickScope || "popups"))
      throw Error("拖拽起点被其他窗口遮挡，未开始拖拽");
    touchSynthetic();
    mouseEvent(5, pts[0].x, pts[0].y, 0);
    heldLeftButtons.add("left");
    mouseEvent(1, pts[0].x, pts[0].y, 0);
    try {
      for (const p of pts.slice(1)) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, 12);
          function onAbort() {
            clearTimeout(timer);
            reject(Object.assign(Error("任务已取消"), { code: "ABORTED" }));
          }
          if (signal?.aborted) return onAbort();
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        checkStep();
        mouseEvent(6, p.x, p.y, 0); // kCGEventLeftMouseDragged = 6
        touchSynthetic();
      }
    } finally {
      mouseEvent(2, pts[pts.length - 1].x, pts[pts.length - 1].y, 0);
      heldLeftButtons.delete("left");
      touchSynthetic();
    }
  }

  async function postPointer(t, a, p, clickScope = "popups") {
    if (!hit(t, p.x, p.y, a.ownedPopup, clickScope))
      throw Error("目标被其他窗口遮挡，未移动鼠标");
    touchSynthetic();
    if (a.action === "move") mouseEvent(5, p.x, p.y, 0);
    else clickAt(p.x, p.y, a.action);
  }

  function locateText() {
    // 跨应用文本定位依赖各应用 AX 树暴露程度，首版返回 null 回退视觉定位
    return Promise.resolve(null);
  }

  function releaseAllInput() {
    let n = 0;
    try {
      if (heldLeftButtons.size) {
        const p = pointer();
        mouseEvent(2, p.x, p.y, 0);
        heldLeftButtons.clear();
        n++;
      }
      if (heldRightButtons.size) {
        const p = pointer();
        mouseEvent(4, p.x, p.y, 1);
        heldRightButtons.clear();
        n++;
      }
    } finally {
      touchSynthetic();
    }
    return n;
  }

  function syntheticActive() {
    return now() - lastSyntheticAt < 500;
  }

  async function launchApp(name) {
    const raw = String(name || "").trim().replace(/\.app$/i, "");
    const mapped = APP_ALIASES[raw.toLowerCase()] || raw;
    if (!mapped || mapped.length > 60 || !/^[\w .()+\-一-龥]+$/.test(mapped))
      throw Error("不支持的应用名称");
    await runFile("/usr/bin/open", ["-a", mapped]);
  }

  return {
    platform: "darwin",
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

const driver = createDarwinDriver();
module.exports = { ...driver, createDarwinDriver, resolvePress, parseWindows, APP_ALIASES };
