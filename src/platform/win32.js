// Windows 平台驱动（由根目录 desktop.js 迁移而来，行为保持不变）。Input adapted from OpenSky (LICENSE-OpenSky.txt).
const ffi = require("koffi"),
  u = ffi.load("user32.dll"),
  k = ffi.load("kernel32.dll");
const active = u.func("uintptr_t GetForegroundWindow()"),
  held = u.func("int16_t GetAsyncKeyState(int)"),
  send = u.func("uint32_t SendInput(uint32_t,const void *,int)"),
  focus = u.func("int SetForegroundWindow(uintptr_t)"),
  thread = u.func("uint32_t GetWindowThreadProcessId(uintptr_t,void *)"),
  getRect = u.func("int GetWindowRect(uintptr_t,void *)"),
  info = u.func("int GetGUIThreadInfo(uint32_t,void *)"),
  cls = u.func("int GetClassNameW(uintptr_t,void *,int)"),
  child = u.func("int IsChild(uintptr_t,uintptr_t)"),
  at = u.func("uintptr_t WindowFromPoint(int64_t)"),
  pos = u.func("int SetCursorPos(int,int)"),
  cursor = u.func("int GetCursorPos(void *)"),
  getWindow = u.func("uintptr_t GetWindow(uintptr_t,uint32_t)"),
  topWindow = u.func("uintptr_t GetTopWindow(uintptr_t)");
const open = k.func("uintptr_t OpenProcess(uint32_t,int,uint32_t)"),
  path = k.func(
    "int QueryFullProcessImageNameW(uintptr_t,uint32_t,void *,void *)",
  ),
  close = k.func("int CloseHandle(uintptr_t)");
const { windowsTyping } = require("../input-guard");
const {
  createInputController,
  isRelatedWindow: relatedWindowPure,
  isAllowedActive: allowedActivePure,
  isAllowedHitWindow: allowedHitPure,
  buildKeyboardInput,
  buildMouseInput,
} = require("../input-control");
const { pointFromImagePermille } = require("../vision");
const pidOf = (h) => {
  if (!h) return 0;
  const p = Buffer.alloc(4);
  thread(h, p);
  return p.readUInt32LE();
};
const name = (h) => {
  const s = Buffer.alloc(256);
  return s.toString("utf16le", 0, cls(h, s, 128) * 2);
};

const ancestor = u.func("uintptr_t GetAncestor(uintptr_t,uint32_t)");
const visible = u.func("int IsWindowVisible(uintptr_t)");
const minimized = u.func("int IsIconic(uintptr_t)");
const title = u.func("int GetWindowTextW(uintptr_t,void *,int)");
const backend = {
  getForegroundWindow: () => active(),
  getWindowPid: pidOf,
  getWindowTid: (h) => {
    if (!h) return 0;
    const p = Buffer.alloc(4);
    return thread(h, p);
  },
  getAncestor: (h, f) => ancestor(h, f),
  getOwner: (h) => getWindow(h, 4), // GW_OWNER = 4
  className: (h) => name(h),
  isVisible: (h) => !!visible(h),
  isIconic: (h) => !!minimized(h),
  sendInput: (count, buf, size) => send(count, buf, size),
  setCursorPos: (x, y) => pos(x, y),
  getCursorPos: () => pointer(),
};
const inputCtl = createInputController({ backend, selfPid: process.pid });
function isRelatedWindow(t, h) {
  return relatedWindowPure(backend, t, h, { selfPid: process.pid });
}
function isAllowedActive(t, h) {
  return allowedActivePure(backend, t, h, { selfPid: process.pid });
}
const dwm = ffi
  .load("dwmapi.dll")
  .func("int DwmGetWindowAttribute(uintptr_t,uint32_t,void *,uint32_t)");
const { execFile } = require("node:child_process");
function identify(h = active()) {
  if (
    !h ||
    !visible(h) ||
    minimized(h) ||
    ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].includes(
      name(h),
    )
  )
    throw Error("请先选中要控制的应用");
  const p = Buffer.alloc(4),
    tid = thread(h, p),
    pid = p.readUInt32LE();
  if (!pid || pid === process.pid) throw Error("请先选中其他应用");
  const proc = open(4096, 0, pid);
  if (!proc) throw Error("无法读取前台应用，请使用普通权限窗口");
  const str = Buffer.alloc(4096),
    n = Buffer.alloc(4);
  n.writeUInt32LE(2048);
  let label;
  try {
    if (!path(proc, 0, str, n)) throw Error("不能确定目标应用");
    label = require("node:path")
      .win32.basename(str.toString("utf16le", 0, n.readUInt32LE() * 2))
      .replace(/\.exe$/i, "");
  } finally {
    close(proc);
  }
  const r = Buffer.alloc(16);
  if (dwm(h, 9, r, 16) !== 0 && !getRect(h, r)) throw Error("窗口不可见");
  const [x, y, right, bottom] = [0, 4, 8, 12].map((i) => r.readInt32LE(i));
  if (right - x < 30 || bottom - y < 30) throw Error("窗口太小");
  const gui = Buffer.alloc(72);
  gui.writeUInt32LE(72);
  if (!info(tid, gui)) throw Error("无法确认焦点");
  const edit = Number(gui.readBigUInt64LE(16));
  const b = Buffer.alloc(1024),
    len = title(h, b, 512);
  return {
    h,
    pid,
    edit,
    x,
    y,
    w: right - x,
    height: bottom - y,
    label,
    title: b.toString("utf16le", 0, len * 2),
  };
}
// 硬底线：目标窗口或其关联弹窗/右键菜单必须仍在前台，目标句柄/进程/几何位置未变；标题变化不误杀。
// 密码框保护由输入前 io.field() 独立硬拦截，不依赖 edit 句柄比对。
function check(t) {
  if (!t || !isAllowedActive(t, active()))
    throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
  if (busy())
    throw Object.assign(Error("你正在操作键鼠，已暂停"), { code: "USER_INPUT" });
  let now;
  try {
    now = identify(t.h);
  } catch {
    throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
  }
  if (["pid", "h", "x", "y", "w", "height"].some((k) => t[k] !== now[k]))
    throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
}
// 合成拖拽/移动期间，busy() 不误判为外部用户占用鼠标（由 inputCtl.syntheticActive 统一跟踪）
// 纯修饰键与锁定键不算手动打字接管，避免按住 Shift/Ctrl 或切换大小写被误判
const NON_TYPING_VK = new Set([16, 17, 18, 20, 144, 145, 160, 161, 162, 163, 164, 165]);
function busy() {
  const keyHeld = (vk) => (NON_TYPING_VK.has(vk) ? 0 : held(vk));
  const buttonsBusy = inputCtl.syntheticActive() ? held(2) < 0 || held(4) < 0 : held(1) < 0 || held(2) < 0 || held(4) < 0;
  return buttonsBusy || windowsTyping(keyHeld);
}
function pointer() {
  const b = Buffer.alloc(8);
  cursor(b);
  return { x: b.readInt32LE(), y: b.readInt32LE(4) };
}
function hit(t, x, y, popup = false, clickScope = "popups") {
  const h = at((BigInt(y) << 32n) | BigInt(x >>> 0));
  if (!h) return false;
  if (pidOf(h) === t.pid && popup && ancestor(h, 3) === t.h) return true;
  return allowedHitPure(backend, t, h, { clickScope, selfPid: process.pid });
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
// Never read a field value. Only inspect the focused element's identity and password flag.
function field(signal) {
  const script = String.raw`$ErrorActionPreference='Stop'
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
 $e=[System.Windows.Automation.AutomationElement]::FocusedElement
 if(!$e -or $e.Current.IsPassword -or !$e.Current.IsEnabled -or $e.Current.IsOffscreen){exit 2}
 [Console]::Write(($e.GetRuntimeId() -join ':'))`;
  return new Promise((resolve, reject) => {
    execFile(
      require("path").join(
        process.env.SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 4500, signal },
      (error, out) => {
        if (error || !out.trim()) reject(Error("无法确认输入焦点或处于密码框"));
        else resolve(out.trim());
      },
    );
  });
}
const keyMap = {
  "ctrl+c": 67,
  "ctrl+v": 86,
  "ctrl+x": 88,
  "ctrl+a": 65,
  "ctrl+z": 90,
  "ctrl+y": 89,
  "ctrl+f": 70,
  "ctrl+s": 83,
  tab: 9,
  "shift+tab": 9,
  space: 32,
  enter: 13,
  backspace: 8,
  delete: 46,
  escape: 27,
  pgup: 33,
  pgdn: 34,
  end: 35,
  home: 36,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
  "win+ctrl+left": 37,
  "win+ctrl+right": 39,
};
const keyModVk = { ctrl: 17, alt: 18, shift: 16, win: 91 };
const post = u.func("int PostMessageW(uintptr_t,uint32_t,uintptr_t,intptr_t)");
const toClient = u.func("int ScreenToClient(uintptr_t,void *)");
function postPointer(t, a, p, clickScope = "popups") {
  const h = a.wechatSearch ? t.h : at((BigInt(p.y) << 32n) | BigInt(p.x >>> 0));
  const pid = Buffer.alloc(4);
  thread(h, pid);
  if (
    !h ||
    pid.readUInt32LE() !== t.pid ||
    (!a.wechatSearch &&
      !a.verifiedWechatPopup &&
      !hit(t, p.x, p.y, a.ownedPopup, clickScope))
  )
    throw Error("目标被遮挡，未移动鼠标");
  const b = Buffer.alloc(8);
  b.writeInt32LE(p.x);
  b.writeInt32LE(p.y, 4);
  const wheel = a.action === "scroll";
  const moveOnly = a.action === "move" || a.action === "move_rel";
  if (!wheel && !toClient(h, b)) throw Error("无法定位窗口");
  const x = b.readInt32LE(),
    y = b.readInt32LE(4);
  if ([x, y].some((v) => Math.abs(v) > 32767)) throw Error("超出窗口坐标范围");
  const coords = (x & 65535) | (y << 16);
  if (a.verifiedWechatPopup || moveOnly) post(h, 0x200, 0, coords);
  const notches = a.amount || 3;
  // Windows 滚轮约定：垂直正 delta 向上、负向下；WM_MOUSEHWHEEL / MOUSEEVENTF_HWHEEL 正 delta 向右、负向左
  const delta = (wheel && (a.direction === "left" || a.direction === "right") ? (a.direction === "right" ? 1 : -1) : (a.direction === "up" ? 1 : -1)) * notches * 120;
  let ok = false;
  if (wheel && (a.direction === "left" || a.direction === "right")) ok = !!post(h, 0x20e, ((delta << 16) >>> 0), coords);
  else if (wheel) ok = !!post(h, 0x20a, ((delta << 16) >>> 0), coords);
  else if (moveOnly) ok = true;
  else if (a.action === "double_click")
    ok = !!(post(h, 0x201, 1, coords) && post(h, 0x202, 0, coords) && post(h, 0x203, 1, coords) && post(h, 0x202, 0, coords));
  else if (a.action === "right_click")
    ok = !!(post(h, 0x204, 2, coords) && post(h, 0x205, 0, coords)); // WM_RBUTTONDOWN/UP, wParam MK_RBUTTON=2
  else ok = !!(post(h, 0x201, 1, coords) && post(h, 0x202, 0, coords));
  if (!ok) throw Object.assign(Error("应用拒绝后台操作，未接管鼠标"), { code: "BG_CLICK_FAILED" });
}
function apply(t, a, takeMouse = false, ctx = {}) {
  check(t);
  const clickScope = ctx.clickScope || "popups";
  const frame = ctx.frame || null;
  if (a.action === "move_rel") {
    if (takeMouse !== true)
      throw Object.assign(Error("相对位移需要开启「移动鼠标」接管模式"), { code: "REL_MOVE_NEEDS_TAKEOVER" });
    inputCtl.moveRelative(a.dx, a.dy, t);
    return;
  }
  const items = [];
  function key(code, flags = 0) {
    items.push(buildKeyboardInput(code, flags));
  }
  function mouse(f, d = 0) {
    items.push(buildMouseInput({ flags: f, mouseData: d }));
  }
  if (a.action === "write") {
    if (Array.from(a.text).length !== 1 || /[\x00-\x1f\x7f]/.test(a.text))
      throw Error("不支持的输入");
    for (let i = 0; i < a.text.length; i++) {
      key(a.text.charCodeAt(i), 4);
      key(a.text.charCodeAt(i), 6);
    }
  } else if (a.action === "press") {
    if (!Object.hasOwn(keyMap, a.key)) throw Error("不支持此快捷键");
    const code = keyMap[a.key],
      parts = a.key.split("+"),
      mods = parts.slice(0, -1).map((m) => keyModVk[m]),
      ext = (code >= 33 && code <= 40) || code === 46 ? 1 : 0;
    if (mods.some((m) => !m)) throw Error("不支持此修饰键");
    for (const m of mods) key(m);
    key(code, ext);
    key(code, ext | 2);
    for (const m of mods.slice().reverse()) key(m, 2);
  } else if (a.action === "click" || a.action === "double_click" || a.action === "right_click" || a.action === "move" || a.action === "scroll") {
    const p = location(t, a, frame, clickScope);
    if (takeMouse !== true) return postPointer(t, a, p, clickScope);
    // 接管模式：移动到目标后用 GetCursorPos 读回确认光标确实到位（容差 2 像素，失败重试一次），不盲点
    inputCtl.alignPointerSync(p, { tolerance: 2 });
    const nowPt = pointer();
    if (!hit(t, nowPt.x, nowPt.y, a.ownedPopup, clickScope))
      throw Object.assign(Error("指针落点不在允许的点击范围内，已停止点击"), { code: "POINTER_UNCONFIRMED" });
    if (a.action === "move") return;
    if (a.action === "scroll") {
      const delta = ((a.direction === "up" || a.direction === "right") ? 1 : -1) * (a.amount || 3) * 120;
      if (a.direction === "left" || a.direction === "right") mouse(0x1000, delta); // MOUSEEVENTF_HWHEEL
      else mouse(0x0800, delta);
    } else if (a.action === "double_click") {
      mouse(2);
      mouse(4);
      mouse(2);
      mouse(4);
    } else if (a.action === "right_click") {
      mouse(0x08); // MOUSEEVENTF_RIGHTDOWN
      mouse(0x10); // MOUSEEVENTF_RIGHTUP
    } else {
      mouse(2);
      mouse(4);
    }
  } else throw Error("不支持该动作");
  if (
    !isAllowedActive(t, active())
  )
    throw Error("窗口切走了，未发送输入");
  inputCtl.sendBatch(items);
}
// 枚举与目标关联的可见顶层弹窗与菜单（物理像素外框），用于视野裁剪并集判断与外扩出界检测
function listRelatedPopups(t) {
  if (!t || !t.h) return [];
  const out = [];
  let cur = topWindow(0);
  for (let i = 0; cur && i < 400; i++) {
    if (cur !== t.h && visible(cur) && !minimized(cur) && pidOf(cur) === t.pid && isRelatedWindow(t, cur)) {
      const r = Buffer.alloc(16);
      if (dwm(cur, 9, r, 16) === 0 || getRect(cur, r)) {
        const x = r.readInt32LE(0), y = r.readInt32LE(4);
        const w = r.readInt32LE(8) - x, height = r.readInt32LE(12) - y;
        if (w > 0 && height > 0)
          out.push({ hwnd: cur, rect: { x, y, width: w, height }, isMenu: name(cur) === "#32768" });
      }
    }
    cur = getWindow(cur, 2); // GW_HWNDNEXT = 2，按 Z 序遍历顶层窗口
  }
  return out;
}
// 拖拽执行：后台路径走窗口消息；接管路径改走物理插值多步 SendInput 相对位移，finally 无条件松开左键。
async function applyDrag(t, a, takeMouse = false, signal, check = () => {}, ctx = {}) {
  const { sampleDragPath } = require("../core");
  const clickScope = ctx.clickScope || "popups";
  const frame = ctx.frame || null;
  const unitPts = sampleDragPath(a.path);
  const intervalMs = 12;
  const stepPause = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, intervalMs);
      function onAbort() {
        clearTimeout(timer);
        reject(Object.assign(Error("任务已取消"), { code: "ABORTED" }));
      }
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  if (takeMouse !== true) {
    const pts = unitPts.map((u) => pointFromImagePermille(frame, t, u.x, u.y));
    const clientCoords = (p) => {
      const b = Buffer.alloc(8);
      b.writeInt32LE(p.x);
      b.writeInt32LE(p.y, 4);
      if (!toClient(t.h, b)) throw Error("拖拽无法换算窗口客户区坐标");
      const cx = b.readInt32LE(), cy = b.readInt32LE(4);
      if (Math.abs(cx) > 32767 || Math.abs(cy) > 32767) throw Error("拖拽坐标超出窗口范围");
      return (cx & 65535) | (cy << 16);
    };
    let pressed = false;
    let lastC = 0;
    try {
      if (!hit(t, pts[0].x, pts[0].y, a.ownedPopup, clickScope)) throw Error("拖拽起点被遮挡，未开始拖拽");
      lastC = clientCoords(pts[0]);
      post(t.h, 0x200, 0, lastC);
      if (!post(t.h, 0x201, 1, lastC)) throw Error("应用拒绝拖拽按下消息");
      pressed = true;
      for (let i = 1; i < pts.length; i++) {
        await stepPause();
        if (signal?.aborted) throw Object.assign(Error("任务已取消"), { code: "ABORTED" });
        check();
        lastC = clientCoords(pts[i]);
        post(t.h, 0x200, 1, lastC); // wParam MK_LBUTTON = 1
      }
      if (!post(t.h, 0x202, 0, lastC)) throw Error("应用拒绝拖拽抬起消息");
      pressed = false;
    } finally {
      if (pressed) post(t.h, 0x202, 0, lastC);
    }
    return;
  }

  // 接管路径：控制点映射到桌面物理像素后按距离细分，多步相对 MOUSEEVENTF_MOVE 平滑推进
  const ctrlPts = a.path.map((pt) => pointFromImagePermille(frame, t, pt.x, pt.y));
  await inputCtl.smoothDrag(t, ctrlPts, {
    signal,
    intervalMs,
    checkStep: (p) => {
      check();
      if (!hit(t, p.x, p.y, a.ownedPopup, clickScope))
        throw Error("拖拽路径被其他窗口遮挡或超出允许点击范围，已中断拖拽");
    },
  });
}
// 本地 UIA 文本定位（用于流程模板回放，不调用大模型）。返回窗口内千分相对坐标与命中的控件文字。
function locateText(t, text) {
  if (!t || !text) return Promise.resolve(null);
  const want = String(text).slice(0, 80).replace(/'/g, "''");
  const maxW = Math.round(t.w * 0.85),
    maxH = Math.round(t.height * 0.35);
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes",
    "$root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]" + t.h + ")",
    "if(!$root){exit 3}",
    "$cond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)",
    "$els=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)",
    "$want='" + want + "'.ToLower()",
    "$bestScore=1e9; $best=$null",
    "foreach($e in $els){",
    "  $n=''; try{$n=$e.Current.Name}catch{}",
    "  if([string]::IsNullOrWhiteSpace($n)){continue}",
    "  $nl=$n.Trim().ToLower()",
    "  $ct=''; try{$ct=$e.Current.ControlType.ProgrammaticName}catch{}",
    "  $r=$e.Current.BoundingRectangle",
    "  if($r.Width -le 0 -or $r.Height -le 0){continue}",
    "  if($r.Width -gt " + maxW + " -and $r.Height -gt " + maxH + "){continue}",
    "  $base=0",
    "  if($nl -eq $want){$base=0}elseif($nl.Contains($want) -and $nl.Length -le [Math]::Max($want.Length*3, $want.Length+24)){$base=100}else{continue}",
    "  $pen=50; if($ct -match 'Button|MenuItem|TabItem|ListItem|Hyperlink|CheckBox|RadioButton|Edit'){$pen=0}",
    "  $score=$base + $pen + ($nl.Length * 0.05)",
    "  if($score -lt $bestScore){$bestScore=$score; $best=@($r.X,$r.Y,$r.Width,$r.Height,$n.Trim())}",
    "}",
    "if($null -eq $best){exit 4}",
    "[Console]::Write(($best -join '|'))",
  ].join("\n");
  const enc = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile(
      require("path").join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
      { windowsHide: true, timeout: 4000 },
      (error, out) => {
        if (error || !out.trim()) return resolve(null);
        const parts = out.trim().split("|");
        if (parts.length < 5) return resolve(null);
        const [x, y, w, h] = parts.slice(0, 4).map(Number);
        const cx = x + w / 2, cy = y + h / 2;
        if (cx < t.x || cx >= t.x + t.w || cy < t.y || cy >= t.y + t.height) return resolve(null);
        resolve({
          x: Math.max(0, Math.min(999, Math.round(((cx - t.x) / t.w) * 1000))),
          y: Math.max(0, Math.min(999, Math.round(((cy - t.y) / t.height) * 1000))),
          label: parts.slice(4).join("|"),
        });
      },
    );
  });
}
function appWindows() {
  const windows = [];
  const seen = new Set();
  for (let h = topWindow(0); h && !seen.has(h) && seen.size < 512; h = getWindow(h, 2)) {
    seen.add(h);
    if (!visible(h) || minimized(h) || pidOf(h) === process.pid) continue;
    try {
      const t = identify(h);
      if (t.title) windows.push(t);
    } catch { /* Skip inaccessible windows. */ }
  }
  return windows;
}

module.exports = {
  appWindows,
  verifyPage: require("../page-proof").verifyPage,
  active,
  postPointer,
  identify,
  focus,
  check,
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
  releaseAllInput: () => inputCtl.releaseAllInput(),
  syntheticActive: () => inputCtl.syntheticActive(),
  getCursorPos: () => pointer(),
  listRelatedPopups,
};

// 跨平台统一接口扩展：Windows 命名应用启动沿用既有安全白名单
async function launchApp(name) {
  const { openWindowsApp } = require("../windows-apps");
  return openWindowsApp(name);
}
module.exports.platform = "win32";
module.exports.launchApp = launchApp;
