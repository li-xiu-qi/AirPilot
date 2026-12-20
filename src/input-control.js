// 桌面输入控制与窗口归属判定模块。
// 窗口/句柄逻辑通过 backend 注入 Win32 原语，时间通过 sleep/now 注入，纯 Node 单测无需真实鼠标键盘即可验证全部行为。

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_ABSOLUTE = 0x8000; // 仅在调用方显式指定绝对坐标时使用；相对位移绝不携带此位
const GA_ROOT = 2;
const GA_ROOTOWNER = 3;
const GW_OWNER = 4;
const MENU_CLASS = "#32768";
// AirPilot 自身 SendInput 键鼠事件的附加魔数（"ARP1"），配合低级钩子 INJECTED 标志双保险区分自身注入与用户物理键鼠
const SYNTHETIC_EXTRA_INFO = 0x41525031;

const BUTTON_FLAGS = {
  left: [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP],
  right: [MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP],
  middle: [MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP],
};

// Win64 INPUT 结构共 40 字节：type(DWORD) 在 0，union 在偏移 8（8 字节对齐）。
// MOUSEINPUT: dx@8, dy@12, mouseData@16, dwFlags@20, time@24, 4 字节对齐填充@28, dwExtraInfo@32。
function buildMouseInput({ dx = 0, dy = 0, mouseData = 0, flags = 0 } = {}) {
  const b = Buffer.alloc(40);
  b.writeUInt32LE(0, 0); // INPUT_MOUSE
  b.writeInt32LE(Math.trunc(dx), 8);
  b.writeInt32LE(Math.trunc(dy), 12);
  b.writeInt32LE(Math.trunc(mouseData), 16);
  b.writeUInt32LE(flags >>> 0, 20);
  b.writeBigUInt64LE(BigInt(SYNTHETIC_EXTRA_INFO), 32);
  return b;
}

// KEYBDINPUT: wVk@8, wScan@10, dwFlags@12（Unicode 标志 0x0004 时字符码写在 wScan），dwExtraInfo@24
function buildKeyboardInput(code, flags = 0) {
  const b = Buffer.alloc(40);
  b.writeUInt32LE(1, 0); // INPUT_KEYBOARD
  b.writeUInt16LE(code & 0xffff, flags & 4 ? 10 : 8);
  b.writeUInt32LE(flags >>> 0, 12);
  b.writeBigUInt64LE(BigInt(SYNTHETIC_EXTRA_INFO), 24);
  return b;
}

// 判断句柄 h 是否属于目标窗口 t 的关联弹窗体系（同进程为前提，排除 AirPilot 自身进程窗口）。
// 覆盖：目标本身、子窗口（GA_ROOT）、GA_ROOTOWNER 链、GW_OWNER 属主链（最多 8 跳）、#32768 系统菜单。
function isRelatedWindow(backend, t, h, opts = {}) {
  if (!t || !h) return false;
  if (h === t.h) return true;
  const selfPid = opts.selfPid ?? process.pid;
  const pid = backend.getWindowPid(h);
  if (!pid || pid !== t.pid || pid === selfPid) return false;
  const tRoot = backend.getAncestor(t.h, GA_ROOTOWNER) || t.h;
  const hRoot = backend.getAncestor(h, GA_ROOTOWNER);
  if (hRoot && hRoot === tRoot) return true;
  const rootParent = backend.getAncestor(h, GA_ROOT) || h;
  if (rootParent === t.h) return true;
  const cls = backend.className(h);
  if (cls === MENU_CLASS) {
    // 右键/上下文菜单是独立顶层窗口，属主常为空或指向目标窗口，同进程即允许
    return true;
  }
  // WindowFromPoint 落在弹窗内的按钮等子控件时，子控件自身没有 GW_OWNER，需从顶层父窗口起沿属主链查找
  let cur = rootParent;
  for (let i = 0; i < 8; i++) {
    const owner = backend.getOwner(cur);
    if (!owner || owner === cur) break;
    if (owner === t.h || owner === tRoot) return true;
    cur = owner;
  }
  return false;
}

// 前台活性判定：目标窗口本身、其模态弹窗/属主弹窗、其右键菜单在前台时均不算「窗口切走」。
function isAllowedActive(backend, t, h, opts = {}) {
  if (!t) return false;
  if (!h) return false;
  if (!isRelatedWindow(backend, t, h, opts)) return false;
  if (h !== t.h && backend.isVisible && !backend.isVisible(h)) return false;
  return true;
}

// 点击落点判定：WindowFromPoint 命中的窗口必须在允许范围内。
// clickScope = "popups"（默认）：只允许目标及其关联弹窗/菜单；clickScope = "display"：额外允许显示器内非 AirPilot 自身窗口。
function isAllowedHitWindow(backend, t, h, opts = {}) {
  if (!t || !h) return false;
  const selfPid = opts.selfPid ?? process.pid;
  const pid = backend.getWindowPid(h);
  if (!pid || pid === selfPid) return false; // 绝不点到 AirPilot 自己的悬浮条、确认卡或覆盖层
  if (isRelatedWindow(backend, t, h, opts)) return true;
  if (opts.clickScope === "display") {
    const cls = backend.className(h);
    if (["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].includes(cls)) return false;
    return true;
  }
  return false;
}

// 物理像素路径按距离等距细分，保证拖拽小步平滑且不产生重复零位移点。
function planPhysicalPath(pts, { maxStepPx = 14, maxSteps = 120 } = {}) {
  const list = (pts || []).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (list.length < 2) return list;
  // 先估算按 maxStepPx 所需的总步数，超上限时自适应放大步距
  let needed = 0;
  for (let i = 1; i < list.length; i++) needed += Math.max(1, Math.ceil(Math.hypot(list[i].x - list[i - 1].x, list[i].y - list[i - 1].y) / maxStepPx));
  const scale = needed > maxSteps ? needed / maxSteps : 1;
  const effStep = maxStepPx * scale;
  const out = [{ ...list[0] }];
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / effStep));
    for (let k = 1; k <= steps; k++) {
      const p = { x: Math.round(a.x + ((b.x - a.x) * k) / steps), y: Math.round(a.y + ((b.y - a.y) * k) / steps) };
      const prev = out[out.length - 1];
      if (prev.x !== p.x || prev.y !== p.y) out.push(p);
    }
  }
  return out;
}

function abortError() {
  return Object.assign(Error("任务已取消"), { code: "ABORTED" });
}

function createInputController({ backend, sleep, now = () => Date.now(), selfPid = process.pid }) {
  const doSleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const heldButtons = new Set();
  const heldKeys = new Set();
  let syntheticDragActive = false;
  let lastSyntheticAt = 0;

  function touchSynthetic() {
    lastSyntheticAt = now();
  }

  function rawSend(buf) {
    return backend.sendInput(1, buf, 40);
  }

  function pressButton(button = "left") {
    const pair = BUTTON_FLAGS[button];
    if (!pair) throw Error("不支持的鼠标按键");
    if (rawSend(buildMouseInput({ flags: pair[0] })) !== 1) throw Error("Windows 未确认鼠标按下");
    heldButtons.add(button);
    touchSynthetic();
  }

  // 松键绝不检查前台窗口句柄：切窗、异常、取消时也必须能把左键松开
  function releaseButton(button = "left") {
    const pair = BUTTON_FLAGS[button];
    if (!pair) return false;
    heldButtons.delete(button);
    try {
      const ok = rawSend(buildMouseInput({ flags: pair[1] })) === 1;
      touchSynthetic();
      return ok;
    } catch {
      return false;
    }
  }

  function pressKey(vk) {
    if (rawSend(buildKeyboardInput(vk, 0)) !== 1) throw Error("Windows 未确认按键按下");
    heldKeys.add(vk);
    touchSynthetic();
  }

  function releaseKey(vk) {
    heldKeys.delete(vk);
    try {
      const ok = rawSend(buildKeyboardInput(vk, 2)) === 1;
      touchSynthetic();
      return ok;
    } catch {
      return false;
    }
  }

  // 批量 SendInput 统一入口：登记合成活动时间窗，供看门狗与输入监视器避开自身注入
  function sendBatch(items) {
    if (!Array.isArray(items) || !items.length) return 0;
    touchSynthetic();
    const sent = backend.sendInput(items.length, Buffer.concat(items), 40);
    touchSynthetic();
    if (sent !== items.length) throw Error("Windows 未确认输入，请手动检查");
    return sent;
  }

  // 只释放本控制器台账里由 AirPilot 自己按下的键与鼠标键，不碰用户物理按着的其它键
  function releaseAllInput() {
    syntheticDragActive = false;
    touchSynthetic();
    let released = 0;
    for (const btn of [...heldButtons]) {
      const upFlag = BUTTON_FLAGS[btn][1];
      heldButtons.delete(btn);
      try {
        rawSend(buildMouseInput({ flags: upFlag }));
      } catch {}
      released++;
    }
    for (const vk of [...heldKeys]) {
      heldKeys.delete(vk);
      try {
        rawSend(buildKeyboardInput(vk, 2));
      } catch {}
      released++;
    }
    touchSynthetic();
    return released;
  }

  function syntheticActive() {
    // 500ms 宽限覆盖 3D 视口模态算子异步处理合成位移并回中光标的延迟；期间看门狗同步刷新基准位置不误判抢鼠标
    return syntheticDragActive || now() - lastSyntheticAt < 500;
  }

  // 纯相对位移：SendInput MOUSEEVENTF_MOVE（仅置 MOVE 标志，绝不置 ABSOLUTE），不要求光标最终位置等于某点（兼容 3D 视口回中）
  function moveRelative(dx, dy, t = null) {
    dx = Math.trunc(Number(dx));
    dy = Math.trunc(Number(dy));
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0))
      throw Object.assign(Error("相对位移 dx、dy 需为非零整数"), { code: "FORMAT" });
    if (t && backend.getForegroundWindow && !isAllowedActive(backend, t, backend.getForegroundWindow(), { selfPid })) {
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    }
    const sent = rawSend(buildMouseInput({ dx, dy, flags: MOUSEEVENTF_MOVE }));
    touchSynthetic();
    if (sent !== 1) throw Error("Windows 未确认相对位移输入");
    return backend.getCursorPos ? backend.getCursorPos() : null;
  }

  // 移动光标并用 GetCursorPos 读回确认到位（容差 tolerance，默认 2 物理像素，最多重试一次）
  async function alignPointer(pt, { tolerance = 2, settleMs = 12 } = {}) {
    const tx = Math.round(pt.x), ty = Math.round(pt.y);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (typeof backend.setCursorPos !== "function" || !backend.setCursorPos(tx, ty)) {
        if (attempt === 1) break;
        continue;
      }
      touchSynthetic();
      if (settleMs > 0) await doSleep(settleMs);
      const nowPos = backend.getCursorPos();
      if (nowPos && Math.hypot(nowPos.x - tx, nowPos.y - ty) <= tolerance) return nowPos;
    }
    throw Object.assign(Error("指针未能移动到目标位置，已停止点击"), { code: "POINTER_UNCONFIRMED" });
  }

  // 接管模式平滑拖拽：对齐起点 -> 按下左键 -> 物理插值多步相对位移 -> 松开左键。
  // 无论中途抛错、信号取消还是切窗，finally 都会无条件发送 LEFTUP 释放左键。
  async function smoothDrag(t, pts, { signal, checkStep = () => {}, intervalMs = 12, maxStepPx = 14, maxSteps = 120 } = {}) {
    const path = planPhysicalPath(pts, { maxStepPx, maxSteps });
    if (path.length < 2) throw Error("拖拽路径至少需要两个不同位置");
    let movesSent = 0;
    try {
      if (signal?.aborted) throw abortError();
      await alignPointer(path[0]);
      if (t && backend.getForegroundWindow && !isAllowedActive(backend, t, backend.getForegroundWindow(), { selfPid }))
        throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
      syntheticDragActive = true;
      pressButton("left");
      let cur = backend.getCursorPos ? backend.getCursorPos() : { ...path[0] };
      for (let i = 1; i < path.length; i++) {
        if (intervalMs > 0) await doSleep(intervalMs, signal);
        if (signal?.aborted) throw abortError();
        checkStep(path[i], i, path.length);
        if (signal?.aborted) throw abortError();
        // 每步以真实光标读数为基准求相对位移，避免中间掉步累积误差
        const actual = backend.getCursorPos ? backend.getCursorPos() : cur;
        const dx = path[i].x - actual.x, dy = path[i].y - actual.y;
        if (dx !== 0 || dy !== 0) {
          moveRelative(dx, dy);
          movesSent++;
        }
        cur = path[i];
      }
      // 终点回执确认（仅非回中式桌面；若视口回中则由 checkStep 的落点允许判定兜底，此处不强杀）
      return { ok: true, points: path.length, moves: movesSent };
    } finally {
      syntheticDragActive = false;
      releaseButton("left");
      touchSynthetic();
    }
  }

  // SetCursorPos 在 Windows 上同步生效：同步版读回校验供同步 apply 路径使用
  function alignPointerSync(pt, { tolerance = 2 } = {}) {
    const tx = Math.round(pt.x), ty = Math.round(pt.y);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (typeof backend.setCursorPos === "function" && backend.setCursorPos(tx, ty)) {
        touchSynthetic();
        const nowPos = backend.getCursorPos();
        if (nowPos && Math.hypot(nowPos.x - tx, nowPos.y - ty) <= tolerance) return nowPos;
      }
    }
    throw Object.assign(Error("指针未能移动到目标位置，已停止点击"), { code: "POINTER_UNCONFIRMED" });
  }

  return {
    pressButton,
    releaseButton,
    pressKey,
    releaseKey,
    sendBatch,
    releaseAllInput,
    syntheticActive,
    moveRelative,
    alignPointer,
    alignPointerSync,
    smoothDrag,
    heldCount: () => heldButtons.size + heldKeys.size,
  };
}

module.exports = {
  MOUSEEVENTF_MOVE,
  MOUSEEVENTF_LEFTDOWN,
  MOUSEEVENTF_LEFTUP,
  MOUSEEVENTF_RIGHTDOWN,
  MOUSEEVENTF_RIGHTUP,
  MOUSEEVENTF_ABSOLUTE,
  GA_ROOT,
  GA_ROOTOWNER,
  GW_OWNER,
  MENU_CLASS,
  SYNTHETIC_EXTRA_INFO,
  buildMouseInput,
  buildKeyboardInput,
  isRelatedWindow,
  isAllowedActive,
  isAllowedHitWindow,
  planPhysicalPath,
  createInputController,
};
