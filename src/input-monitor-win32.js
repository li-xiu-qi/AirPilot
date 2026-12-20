// Windows 低级键鼠钩子后端（koffi 懒加载）：只在任务执行期间安装 WH_KEYBOARD_LL / WH_MOUSE_LL，stop 立即卸载。
// 低级钩子的回调在 Electron 主进程消息循环内执行，回调只读取事件元数据并同步转发，随后必须 CallNextHookEx 放行，绝不拦截用户输入。
const { LLMHF_INJECTED } = require("./input-monitor");

// koffi 类型与 Win32 函数绑定在进程内只允许注册一次（koffi 对同名 struct/proto 重复注册会抛 Duplicate type name）
let sharedApi = null;

function createWin32InputBackend({ getCursorPos = null } = {}) {
  let koffi = null;
  let SetWindowsHookExW, UnhookWindowsHookEx, CallNextHookEx, GetModuleHandleW, GetAsyncKeyState;
  let KBDLLHOOKSTRUCT, MSLLHOOKSTRUCT, hookProtoPtr;
  let keyHook = null, mouseHook = null, keyCbPtr = null, mouseCbPtr = null;
  let pollTimer = null;
  let emitFn = null;
  let prevAsync = new Map();

  function ensureApi() {
    if (!sharedApi) {
      const k = require("koffi");
      const u32 = k.load("user32.dll");
      const k32 = k.load("kernel32.dll");
      const POINT = k.struct("AP_HOOK_POINT", { x: "int32", y: "int32" });
      const KBD = k.struct("AP_KBDLLHOOKSTRUCT", {
        vkCode: "uint32",
        scanCode: "uint32",
        flags: "uint32",
        time: "uint32",
        dwExtraInfo: "uint64",
      });
      const MS = k.struct("AP_MSLLHOOKSTRUCT", {
        pt: POINT,
        mouseData: "uint32",
        flags: "uint32",
        time: "uint32",
        dwExtraInfo: "uint64",
      });
      const HookProc = k.proto("AP_HookProc", "int64", ["int", "uintptr_t", "uintptr_t"]);
      sharedApi = {
        koffi: k,
        SetWindowsHookExW: u32.func("uintptr_t SetWindowsHookExW(int, void *, uintptr_t, uint32_t)"),
        UnhookWindowsHookEx: u32.func("int UnhookWindowsHookEx(uintptr_t)"),
        CallNextHookEx: u32.func("int64_t CallNextHookEx(uintptr_t, int, uintptr_t, intptr_t)"),
        GetModuleHandleW: k32.func("uintptr_t GetModuleHandleW(const char16_t *)"),
        GetAsyncKeyState: u32.func("int16_t GetAsyncKeyState(int)"),
        KBDLLHOOKSTRUCT: KBD,
        MSLLHOOKSTRUCT: MS,
        hookProtoPtr: k.pointer(HookProc),
      };
    }
    koffi = sharedApi.koffi;
    SetWindowsHookExW = sharedApi.SetWindowsHookExW;
    UnhookWindowsHookEx = sharedApi.UnhookWindowsHookEx;
    CallNextHookEx = sharedApi.CallNextHookEx;
    GetModuleHandleW = sharedApi.GetModuleHandleW;
    GetAsyncKeyState = sharedApi.GetAsyncKeyState;
    KBDLLHOOKSTRUCT = sharedApi.KBDLLHOOKSTRUCT;
    MSLLHOOKSTRUCT = sharedApi.MSLLHOOKSTRUCT;
    hookProtoPtr = sharedApi.hookProtoPtr;
  }

  const MOUSE_TYPE_MAP = new Map([
    [0x0200, "move"], // WM_MOUSEMOVE
    [0x0201, "leftdown"],
    [0x0204, "rightdown"],
    [0x0207, "middledown"],
    [0x020A, "wheel"],
    [0x020B, "xdown"],
  ]);

  // 钩子安装失败时的轻量降级：40ms 轮询 GetAsyncKeyState 非修饰键与鼠标键按下沿（不含光标微移）
  const FALLBACK_VKS = [
    0x01, 0x02, 0x04, 0x05, 0x06,
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39,
    0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x4B, 0x4C, 0x4D,
    0x4E, 0x4F, 0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5A,
    0x0D, 0x08, 0x09, 0x1B, 0x20,
  ];

  function pollFallback() {
    for (const vk of FALLBACK_VKS) {
      const state = GetAsyncKeyState(vk);
      const down = (state & 0x8000) !== 0;
      const was = prevAsync.get(vk) === true;
      prevAsync.set(vk, down);
      if (down && !was && emitFn) {
        const isMouse = vk <= 0x06;
        emitFn(
          isMouse
            ? { kind: "mouse", type: vk === 0x01 ? "leftdown" : vk === 0x02 ? "rightdown" : "middledown", flags: 0, extraInfo: 0 }
            : { kind: "key", vk, down: true, flags: 0, extraInfo: 0 },
        );
      }
    }
  }

  function start(onEvent) {
    if (process.platform !== "win32")
      throw Error("Win32 低级键鼠钩子仅在 Windows 平台可用");
    ensureApi();
    stop(); // 清理可能存在的上一次残留，确保幂等
    const hMod = GetModuleHandleW(null);
    // 先在局部变量完成注册与装钩子，全部成功后再提交到实例状态并接通 emitFn，失败不留下半启动的闭包
    const nextKeyCb = koffi.register(makeKeyCallback(), hookProtoPtr);
    let nextMouseCb = null, nextKeyHook = null, nextMouseHook = null;
    try {
      nextMouseCb = koffi.register(makeMouseCallback(), hookProtoPtr);
      nextKeyHook = SetWindowsHookExW(13, nextKeyCb, hMod, 0);
      nextMouseHook = SetWindowsHookExW(14, nextMouseCb, hMod, 0);
    } catch (e) {
      if (nextKeyHook) UnhookWindowsHookEx(nextKeyHook);
      if (nextMouseHook) UnhookWindowsHookEx(nextMouseHook);
      try { koffi.unregister(nextKeyCb); } catch {}
      if (nextMouseCb) { try { koffi.unregister(nextMouseCb); } catch {} }
      throw e;
    }
    keyCbPtr = nextKeyCb;
    mouseCbPtr = nextMouseCb;
    keyHook = nextKeyHook;
    mouseHook = nextMouseHook;
    if (!keyHook || !mouseHook) {
      // 轮询降级初值先填当前按键状态，避免把调用瞬间已按住的历史键当成刚按下
      prevAsync.clear();
      for (const vk of FALLBACK_VKS) prevAsync.set(vk, (GetAsyncKeyState(vk) & 0x8000) !== 0);
      pollTimer = setInterval(pollFallback, 40);
      pollTimer.unref?.();
    }
    emitFn = onEvent;
  }

  function makeKeyCallback() {
    return (nCode, wParam, lParam) => {
      if (nCode >= 0 && emitFn && (wParam === 0x0100 || wParam === 0x0104)) {
        const s = koffi.decode(lParam, KBDLLHOOKSTRUCT);
        emitFn({
          kind: "key",
          vk: s.vkCode,
          down: true,
          flags: s.flags,
          extraInfo: s.dwExtraInfo,
        });
      }
      return CallNextHookEx(0, nCode, wParam, lParam);
    };
  }

  function makeMouseCallback() {
    return (nCode, wParam, lParam) => {
      if (nCode >= 0 && emitFn) {
        const type = MOUSE_TYPE_MAP.get(Number(wParam));
        if (type) {
          const s = koffi.decode(lParam, MSLLHOOKSTRUCT);
          emitFn({
            kind: "mouse",
            type,
            x: s.pt.x,
            y: s.pt.y,
            flags: s.flags,
            extraInfo: s.dwExtraInfo,
          });
        }
      }
      return CallNextHookEx(0, nCode, wParam, lParam);
    };
  }

  function stop() {
    emitFn = null;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    prevAsync.clear();
    if (keyHook) {
      UnhookWindowsHookEx(keyHook);
      keyHook = null;
    }
    if (mouseHook) {
      UnhookWindowsHookEx(mouseHook);
      mouseHook = null;
    }
    if (keyCbPtr && koffi) {
      try { koffi.unregister(keyCbPtr); } catch {}
      keyCbPtr = null;
    }
    if (mouseCbPtr && koffi) {
      try { koffi.unregister(mouseCbPtr); } catch {}
      mouseCbPtr = null;
    }
  }

  return { start, stop, getCursorPos };
}

module.exports = { createWin32InputBackend };
