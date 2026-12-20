// 失败与中断原因分类：把引擎/桌面抛出的错误码与结果统一映射成人话提示与恢复按钮策略。
// 纯数据与纯函数模块，不依赖 Electron，供 engine.js、duplex.js、main.js 与单元测试共用。

const TABLE = {
  screen_changed: { text: "画面动了一下，已暂停", short: "画面已暂停", offerTakeover: false, canRetry: true, retryLabel: "重试" },
  window_changed: { text: "窗口切走了，继续吗？", short: "窗口已切走", offerTakeover: false, canRetry: true, retryLabel: "继续" },
  frame_unhealthy: { text: "窗口画面暂时读不到，请确认窗口可见后重试", short: "画面读不到", offerTakeover: false, canRetry: true, retryLabel: "重试" },
  fresh_frame_timeout: { text: "等不到操作后的新画面，已暂停", short: "取帧超时", offerTakeover: false, canRetry: true, retryLabel: "重试" },
  max_steps: { text: "已达步数上限，未完成", short: "已达步数上限", offerTakeover: false, canRetry: true, retryLabel: "继续" },
  confirm_timeout: { text: "确认超时，已停止", short: "确认超时", offerTakeover: false, canRetry: true, retryLabel: "重试" },
  no_change: {
    text: "后台点击没反应，要不要接管鼠标？",
    textWhenTakeMouse: "点击后画面没变化，可重试",
    short: "点击没反应",
    offerTakeover: true,
    canRetry: true,
    retryLabel: "重试",
  },
  model_error: { text: "服务暂时没响应，可重试", short: "服务未响应", offerTakeover: false, canRetry: true, retryLabel: "重试" },
  field_blocked: { text: "密码框或输入受限，未自动输入", short: "输入已拦截", offerTakeover: false, canRetry: false, retryLabel: "重试" },
  unsafe_blocked: { text: "已拦截危险操作，未执行", short: "已安全拦截", offerTakeover: false, canRetry: false, retryLabel: "重试" },
  user_input: { text: "你正在操作键鼠，已暂停", short: "手动暂停", offerTakeover: false, canRetry: true, retryLabel: "继续" },
  user_denied: { text: "已拒绝操作", short: "已拒绝", offerTakeover: false, canRetry: false, retryLabel: "重试" },
  error: { text: "已暂停，可重试", short: "已暂停", offerTakeover: false, canRetry: true, retryLabel: "重试" },
};

// 返回 { failureKind, text, shortReason, offerTakeover, canRetry, retryLabel }
function describeFailure(kind, { takeMouse = false, fallbackText = "" } = {}) {
  const known = Object.hasOwn(TABLE, kind) && kind !== "error" ? kind : "error";
  const row = TABLE[known];
  const text =
    known === "error" && fallbackText
      ? String(fallbackText).slice(0, 120)
      : known === "no_change" && takeMouse
        ? row.textWhenTakeMouse
        : row.text;
  return {
    failureKind: known,
    text,
    shortReason: row.short,
    offerTakeover: !!row.offerTakeover && !takeMouse,
    canRetry: row.canRetry !== false,
    retryLabel: row.retryLabel || "重试",
  };
}

function failureKindForError(e) {
  if (!e) return "error";
  const m = String(e.message || "");
  if (e.code === "SCREEN_CHANGED") return "screen_changed";
  if (e.code === "WINDOW_CHANGED") return "window_changed";
  if (e.code === "FRAME_UNHEALTHY") return "frame_unhealthy";
  if (e.code === "FRESH_FRAME_TIMEOUT") return "fresh_frame_timeout";
  if (e.code === "CONFIRM_TIMEOUT") return "confirm_timeout";
  if (e.code === "USER_INPUT") return "user_input";
  if (e.code === "BG_CLICK_FAILED" || /应用拒绝后台操作|拒绝后台操作/.test(m)) return "no_change";
  if (e.modelService || e.code === "MODEL_SERVICE") return "model_error";
  if (/密码框|输入焦点/.test(m)) return "field_blocked";
  if (e.unsafe || e.kind === "UNSAFE") return "unsafe_blocked";
  if (e.code === "DENIED") return "user_denied";
  return "error";
}

module.exports = { describeFailure, failureKindForError };
