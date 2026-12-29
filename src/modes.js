// 交互模式、执行策略与确认策略注册表，以及各环节模型角色的参与规则。
// 纯数据与纯函数模块，不依赖 Electron，便于主进程、设置页与测试共用。

const MODES = {
  push_to_talk: {
    id: "push_to_talk",
    label: "按住说话",
    short: "按住",
    micMode: "hold",
    fullDuplex: false,
    mergeContext: false,
    summary: "按住麦克风说话，松开关麦转写后执行；按住期间停顿不提交。半双工，执行时不收音。",
  },
  voice_vision: {
    id: "voice_vision",
    label: "语音视觉",
    short: "语视",
    micMode: "continuous",
    fullDuplex: false,
    mergeContext: false,
    summary: "单击持续开麦，语音控制当前窗口并结合视觉模型定位。起声时先暂停旧动作，断句转写后新指令替换旧任务。",
  },
  full_duplex: {
    id: "full_duplex",
    label: "全双工",
    short: "双工",
    micMode: "continuous",
    fullDuplex: true,
    mergeContext: true,
    summary: "收音与任务生命周期解耦：推理、确认、多步执行全程持续开麦。起声立即冻结旧任务，改口自动携带已执行步骤上下文，说“停止”立即终止。",
  },
  text: {
    id: "text",
    label: "纯文字",
    short: "文字",
    micMode: "none",
    fullDuplex: false,
    mergeContext: false,
    summary: "键盘文字下达指令，全程不申请麦克风权限。适合会议或精确文件名输入。",
  },
  hybrid: {
    id: "hybrid",
    label: "语音文字混合",
    short: "混合",
    micMode: "continuous",
    fullDuplex: true,
    mergeContext: true,
    summary: "语音与键盘文字共用同一任务上下文，可语音起头、文字补充，也可文字随时接管；后到的明确指令立即使旧计划失效。",
  },
};

const STRATEGIES = {
  react: {
    id: "react",
    label: "多步闭环 ReAct",
    short: "闭环",
    summary: "观察截图、执行一个动作、核验画面变化并记录历史，循环直到模型判断完成或达到步数上限。",
  },
};

const APPROVALS = {
  always: { id: "always", label: "逐次确认", summary: "点击、右键、双击、拖拽、输入文字、快捷键均需确认；滚动、纯指针移动与屏幕覆盖层图案（draw/draw_batch/clear_draw）可直接执行。" },
  low_risk: { id: "low_risk", label: "协作模式", summary: "开麦时可语音确认当前操作。普通点击、非敏感双击、滚动、指针移动与屏幕覆盖层图案直接执行；右键点击、拖拽、文字输入、快捷键（含回车、删除）及删除、发送、打印、支付等敏感字样动作仍需确认。" },
  session: { id: "session", label: "会话内同类授权", summary: "非敏感点击、双击、右键、文字输入与快捷键各自首次确认后，本次会话内同类免重复确认；拖拽与删除、发送、支付等敏感动作仍每次确认；滚动、指针移动与屏幕覆盖层图案免确认。" },
};

// 受控短批上限：默认 1（关闭短批），用户显式设置时夹紧在 1 至 5
function clampMaxBatchActions(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(5, Math.max(1, Math.round(n)));
}

const MODE_IDS = Object.keys(MODES);
const STRATEGY_IDS = Object.keys(STRATEGIES);
const APPROVAL_IDS = Object.keys(APPROVALS);

// 判断各模型角色在当前配置下是否参与，供设置页提示与灰显
function roleActivity(cfg, role) {
  const mode = MODES[cfg.mode] || MODES.voice_vision;
  if (role === "asr")
    return cfg.voiceFront === "realtime"
      ? { state: "fallback", text: "实时语音前台开启时仅作限流回落兜底" }
      : mode.micMode === "none"
        ? { state: "off", text: "当前为纯文字模式，不使用语音识别" }
        : { state: "on", text: "语音转写环节使用" };
  if (role === "policy") return { state: "on", text: "逐步动作决策使用" };
  return { state: "off", text: "预留槽位" };
}

module.exports = { MODES, STRATEGIES, APPROVALS, MODE_IDS, STRATEGY_IDS, APPROVAL_IDS, roleActivity, clampMaxBatchActions };
