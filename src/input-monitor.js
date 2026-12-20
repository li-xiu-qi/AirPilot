// 用户物理键鼠介入检测纯逻辑：与 Win32 钩子/轮询解耦，直接消费统一格式事件，便于纯 Node 单测。
// 统一事件：
//   键盘 { kind: "key", vk: number, down?: boolean, flags?: number, extraInfo?: number|string|bigint }
//   鼠标 { kind: "mouse", type: "move"|"leftdown"|"rightdown"|"middledown"|"xdown"|"wheel", x?: number, y?: number, flags?: number, extraInfo?: number|string|bigint }
const { SYNTHETIC_EXTRA_INFO } = require("./input-control");

// LLKHF_INJECTED = 0x10（键盘），LLMHF_INJECTED = 0x01（鼠标）
const LLKHF_INJECTED = 0x10;
const LLMHF_INJECTED = 0x01;

// 纯修饰键与锁定键不视为「接管操作」，避免用户按住 Shift/Ctrl 或切换大小写误暂停任务
const NON_TYPING_VK = new Set([16, 17, 18, 20, 144, 145, 160, 161, 162, 163, 164, 165]);

function isInjectedEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  if (ev.injected === true) return true;
  const flags = Number(ev.flags) || 0;
  if (ev.kind === "key" && (flags & LLKHF_INJECTED)) return true;
  if (ev.kind === "mouse" && (flags & LLMHF_INJECTED)) return true;
  // dwExtraInfo 透传魔数双保险（钩子层即便某些链路未置 INJECTED 也能识别）
  if (Number(ev.extraInfo) === SYNTHETIC_EXTRA_INFO) return true;
  return false;
}

// createPhysicalInputMonitor：backend 形如 { start(emit), stop(), getCursorPos?() }，返回实例暴露 handleEvent 供测试直接喂事件。
function createPhysicalInputMonitor({
  backend,
  onIntervene,
  isSuppressed = () => false,
  moveThresholdPx = 12,
  onError = null,
} = {}) {
  let active = false;
  let notified = false;
  let anchor = null; // 最近已知的光标位置基准（合成移动与忽略的物理微动会更新或参考它）
  let startedBackend = false;

  function handleEvent(ev) {
    if (!active || notified || !ev || typeof ev !== "object") return false;
    const injected = isInjectedEvent(ev);
    if (injected) {
      // 自身合成移动刷新锚点，防止大跳后用户手轻搭微动或看门狗位移差把旧位置当基准误判
      if (ev.kind === "mouse" && ev.type === "move" && Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
        anchor = { x: ev.x, y: ev.y };
      }
      return false;
    }
    // 用户在 AirPilot 自己的悬浮条/确认卡上点击或输入时不触发让权（取消与拒绝由原有链路处理）
    if (isSuppressed()) return false;

    let reason = "";
    if (ev.kind === "key") {
      if (ev.down === false) return false;
      const vk = Number(ev.vk);
      if (!Number.isFinite(vk) || NON_TYPING_VK.has(vk)) return false;
      reason = "物理键盘按下";
    } else if (ev.kind === "mouse") {
      if (ev.type === "move") {
        if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return false;
        if (!anchor) {
          anchor = { x: ev.x, y: ev.y };
          return false;
        }
        if (Math.hypot(ev.x - anchor.x, ev.y - anchor.y) <= moveThresholdPx) {
          // 阈值内微动也更新锚点，避免累计慢漂移越过阈值造成误判
          anchor = { x: ev.x, y: ev.y };
          return false;
        }
        reason = "物理鼠标移动";
      } else if (["leftdown", "rightdown", "middledown", "xdown", "wheel"].includes(ev.type)) {
        reason = ev.type === "wheel" ? "物理滚轮" : "物理鼠标点击";
      } else {
        return false;
      }
    } else {
      return false;
    }

    notified = true;
    onIntervene?.({ reason, eventKind: ev.kind, eventType: ev.type || (ev.kind === "key" ? "key" : "") });
    return true;
  }

  function start() {
    if (active) return;
    active = true;
    notified = false;
    anchor = null;
    try {
      if (typeof backend?.getCursorPos === "function") anchor = backend.getCursorPos() || null;
    } catch {}
    if (typeof backend?.start === "function") {
      try {
        backend.start((ev) => handleEvent(ev));
        startedBackend = true;
      } catch (e) {
        // 后端启动失败时回滚到未激活态并清理可能的部分安装，避免残留可触发旧任务的活跃回调
        active = false;
        try { backend.stop?.(); } catch {}
        throw e;
      }
    }
  }

  function stop() {
    if (!active && !startedBackend) return;
    active = false;
    notified = false;
    anchor = null;
    if (startedBackend && typeof backend?.stop === "function") {
      try {
        backend.stop();
      } catch (e) {
        onError?.(e);
      }
    }
    startedBackend = false;
  }

  return {
    start,
    stop,
    handleEvent,
    isActive: () => active,
    hasIntervened: () => notified,
  };
}

module.exports = {
  LLKHF_INJECTED,
  LLMHF_INJECTED,
  NON_TYPING_VK,
  isInjectedEvent,
  createPhysicalInputMonitor,
};
