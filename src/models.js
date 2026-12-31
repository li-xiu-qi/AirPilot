// 命名模型档案、环节角色绑定、配置迁移与统一模型请求。
// 档案存非敏感参数；密钥集中放 cfg.profileKeys，仅驻内存或经 safeStorage 加密落盘。
const fs = require("node:fs");
const path = require("node:path");
const { base, call } = require("./core");
const { PROTOCOLS, SPACES } = require("./protocols");
const { MODE_IDS, STRATEGY_IDS, APPROVAL_IDS, clampMaxBatchActions } = require("./modes");

const ROLES = ["asr", "policy"];
const KIMI_URL = "https://api.moonshot.cn/v1";
const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const DEFAULT_ASR = "http://127.0.0.1:8090/v1";
const DEFAULT_VISION = "http://127.0.0.1:8080/v1";
const EXAMPLE_CONFIG_PATH = path.join(__dirname, "..", "config.example.json");
const REALTIME_PROFILE_ID = "realtime-o5";
const REALTIME_DEFAULT_URL = "wss://api.modelbest.cn/v1/realtime";
const REALTIME_DEFAULT_MODEL = "minicpm-o5-realtime";
const REALTIME_PRESETS = {
  minicpm_local: { label: "MiniCPM-o 5.5 本地", url: "ws://127.0.0.1:19095/backend", model: "MiniCPM-o-5_5", protocol: "fc_backend" },
  modelbest: { label: "面壁实时语音", url: REALTIME_DEFAULT_URL, model: REALTIME_DEFAULT_MODEL, protocol: "fc_v5" },
  qwen_realtime: { label: "Qwen-Omni Realtime", url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", model: "qwen3.8-omni-flash-realtime", protocol: "openai_realtime" },
  stepfun_realtime: { label: "阶跃 StepAudio 3 Realtime", url: "wss://api.stepfun.com/v1/realtime", model: "stepaudio-3-realtime", protocol: "openai_realtime" },
  gpt_live: { label: "GPT-Live-1.2", url: "wss://api.openai.com/v1/live/sessions", model: "gpt-live-1.2", protocol: "gpt_live" },
  openai_realtime: { label: "OpenAI Realtime 兼容", url: "wss://api.openai.com/v1/realtime", model: "gpt-4o-realtime-preview", protocol: "openai_realtime" },
};

function cleanProfile(id, p) {
  if (p.kind === "realtime" || id === REALTIME_PROFILE_ID) {
    const provider = REALTIME_PRESETS[p.provider] ? p.provider : p.protocol === "openai_realtime" ? "openai_realtime" : "modelbest";
    const preset = REALTIME_PRESETS[provider];
    const apiKeyEnv = typeof p.apiKeyEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.apiKeyEnv.trim()) ? p.apiKeyEnv.trim() : "";
    return {
      id: REALTIME_PROFILE_ID,
      label: String(p.label || preset.label).slice(0, 40),
      kind: "realtime",
      provider,
      url: String(p.url || preset.url).trim() || preset.url,
      model: String(p.model || preset.model).trim() || preset.model,
      protocol: preset.protocol,
      coordinateSpace: "unit",
      timeoutMs: 20000,
      maxTokens: 24,
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
    };
  }
  const kind = p.kind === "asr" ? "asr" : "vision";
  const provider = kind === "asr" ? "custom" : p.provider === "kimi" ? "kimi" : "custom";
  const timeoutMs = Math.min(180000, Math.max(3000, Number(p.timeoutMs) || 30000));
  const maxTokens = Math.min(65536, Math.max(16, Number(p.maxTokens) || (provider === "kimi" ? 4096 : 512)));
  const apiKeyEnv = typeof p.apiKeyEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.apiKeyEnv.trim()) ? p.apiKeyEnv.trim() : "";
  const out = {
    id,
    label: String(p.label || id).slice(0, 40),
    kind,
    provider,
    url: provider === "kimi" ? KIMI_URL : base(String(p.url || (kind === "asr" ? DEFAULT_ASR : DEFAULT_VISION))),
    model: String(p.model || "").trim(),
    protocol: PROTOCOLS.includes(p.protocol) ? p.protocol : provider === "kimi" ? "assist" : "auto",
    coordinateSpace: SPACES.includes(p.coordinateSpace) ? p.coordinateSpace : "unit",
    timeoutMs,
    maxTokens,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
  };
  return out;
}

let _exampleTemplateCache = null;
function readExampleTemplate() {
  if (_exampleTemplateCache) return _exampleTemplateCache;
  try {
    _exampleTemplateCache = JSON.parse(fs.readFileSync(EXAMPLE_CONFIG_PATH, "utf8"));
  } catch {
    _exampleTemplateCache = { profiles: {} };
  }
  return _exampleTemplateCache;
}

function defaultProfiles(raw = {}) {
  const tplProfiles = readExampleTemplate().profiles || {};
  const out = {};
  for (const [id, p] of Object.entries(tplProfiles)) {
    if (!p || typeof p !== "object") continue;
    const override = id === "local-asr" ? { url: raw.asr || p.url, model: raw.asrModel || p.model } : {};
    out[id] = cleanProfile(id, { ...p, ...override });
  }
  if (!out["local-vision"]) {
    out["local-vision"] = cleanProfile("local-vision", {
      label: "本地视觉服务",
      kind: "vision",
      provider: "custom",
      url: raw.vision || DEFAULT_VISION,
      model: raw.visionModel || "",
      protocol: "assist",
      coordinateSpace: "unit",
    });
  }
  if (!out["local-asr"]) {
    out["local-asr"] = cleanProfile("local-asr", {
      label: "本地语音识别",
      kind: "asr",
      url: raw.asr || DEFAULT_ASR,
      model: raw.asrModel || "",
    });
  }
  if (raw.provider === "kimi" || raw.kimiKey || raw.kimiModel) {
    out.kimi = cleanProfile("kimi", {
      label: "Kimi 云端",
      kind: "vision",
      provider: "kimi",
      url: KIMI_URL,
      model: raw.kimiModel || "",
      protocol: "assist",
      coordinateSpace: "unit",
      timeoutMs: 90000,
      maxTokens: 4096,
    });
  }
  out[REALTIME_PROFILE_ID] = cleanProfile(REALTIME_PROFILE_ID, {
    label: "面壁实时语音",
    kind: "realtime",
    url: raw.realtimeUrl || REALTIME_DEFAULT_URL,
    model: raw.realtimeModel || REALTIME_DEFAULT_MODEL,
  });
  return out;
}

// 把旧版扁平配置或 0.1.0 档案配置统一归一化为内部 cfg（含明文 profileKeys，仅在内存）
function normalizeSettings(raw = {}) {
  const builtIn = defaultProfiles(raw);
  const profiles = {};
  if (raw.profiles && typeof raw.profiles === "object") {
    for (const [id, p] of Object.entries(raw.profiles)) {
      if (!/^[\w-]{1,32}$/.test(id) || !p || typeof p !== "object") continue;
      try {
        profiles[id] = cleanProfile(id, p);
      } catch {}
    }
  }
  for (const [id, p] of Object.entries(builtIn)) if (!profiles[id]) profiles[id] = p;

  const profileKeys = {};
  // 顶层字段在多档案配置中只是当前角色的兼容镜像，不属于默认档案。
  if (!raw.profiles || !raw.profileKeys) {
    if (raw.asrKey) profileKeys["local-asr"] = raw.asrKey;
    if (raw.visionKey) profileKeys["local-vision"] = raw.visionKey;
    if (raw.kimiKey) profileKeys.kimi = raw.kimiKey;
  }
  if (raw.profileKeys && typeof raw.profileKeys === "object")
    for (const [id, k] of Object.entries(raw.profileKeys))
      if (profiles[id] && typeof k === "string" && k) profileKeys[id] = k;

  // 默认看屏幕干活模型用 DeepSeek 档案；0.2.0 老配置（无 roles 对象）按原 provider / 密钥字段映射保持向后兼容
  const hasRolesIn = !!(raw.roles && typeof raw.roles === "object");
  const defaultPolicy =
    !hasRolesIn && raw.provider === "custom"
      ? "local-vision"
      : !hasRolesIn && (raw.provider === "kimi" || raw.kimiKey || raw.kimiModel)
        ? "kimi"
        : "deepseek";
  const rolesIn = hasRolesIn ? raw.roles : {};
  const pickRole = (role, fallback) => {
    const v = rolesIn[role];
    return typeof v === "string" && profiles[v] ? v : fallback;
  };
  const roles = {
    asr: pickRole("asr", "local-asr"),
    policy: pickRole("policy", profiles[defaultPolicy] ? defaultPolicy : Object.keys(profiles)[0]),
  };
  const intIn = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Math.round(Number(v)) : d));

  const cfg = {
    mode: MODE_IDS.includes(raw.mode) ? raw.mode : "full_duplex",
    voiceFront: raw.voiceFront === "realtime" ? "realtime" : "asr",
    rtVoiceOut: raw.rtVoiceOut !== false,
    strategy: "react",
    approval: APPROVAL_IDS.includes(raw.approval) ? raw.approval : "low_risk",
    maxSteps: intIn(raw.maxSteps, 60, 0, 200),
    maxBatchActions: clampMaxBatchActions(raw.maxBatchActions),
    maxFormatRetries: intIn(raw.maxFormatRetries, 1, 0, 3),
    stepDelayMs: intIn(raw.stepDelayMs, 220, 0, 2000),
    freshFrameTimeoutMs: intIn(raw.freshFrameTimeoutMs, 2500, 300, 10000),
    sleepMaxSingleMs: intIn(raw.sleepMaxSingleMs, 5000, 100, 10000),
    sleepTotalBudgetMs: intIn(raw.sleepTotalBudgetMs, 15000, 1000, 60000),
    compactHistoryItems: intIn(raw.compactHistoryItems, 12, 4, 64),
    recordTrajectories: raw.recordTrajectories === true,
    seenComposerHint: raw.seenComposerHint === true,
    seenMicHint: raw.seenMicHint === true,
    seenSetupWizard: raw.seenSetupWizard === true,
    profiles,
    profileKeys,
    roles,
    device: String(raw.device || ""),
    takeMouse: raw.takeMouse === true,
    opaqueDrawCanvas: raw.opaqueDrawCanvas === true,
    sessionDragOnce: raw.sessionDragOnce === true,
    ...require("./vision").normalizeViewConfig(raw),
    showTranscript: raw.showTranscript !== false,
    x: raw.x,
    y: raw.y,
  };
  return syncLegacy(cfg);
}

// 把当前主视觉策略与 ASR 档案回写到 0.2.0 顶层字段，保证旧版源码读取同一 settings.json 可直接运行
function syncLegacy(cfg) {
  const pol = cfg.profiles[cfg.roles.policy] || Object.values(cfg.profiles).find((p) => p.kind === "vision");
  const asr = cfg.profiles[cfg.roles.asr];
  const kimi = cfg.profiles.kimi || Object.values(cfg.profiles).find((p) => p.provider === "kimi");
  if (pol) {
    cfg.provider = pol.provider === "kimi" ? "kimi" : "custom";
    cfg.vision = pol.url;
    cfg.visionModel = pol.model;
    cfg.visionKey = cfg.profileKeys[pol.id] || "";
  }
  if (asr) {
    cfg.asr = asr.url;
    cfg.asrModel = asr.model;
    cfg.asrKey = cfg.profileKeys[asr.id] || "";
  }
  if (kimi) {
    cfg.kimiModel = kimi.model;
    cfg.kimiKey = cfg.profileKeys[kimi.id] || "";
  } else {
    cfg.kimiModel = "";
    cfg.kimiKey = "";
  }
  return cfg;
}

// 校验保存请求并生成新 cfg；secrets 形如 { [profileId]: 新密钥或空串清除 }
function buildSettings(current, v = {}, extraSecrets = {}) {
  const raw = { ...current, ...v };
  // 表单传来的 profiles 只含非敏感字段时，保留现有 profileKeys
  if (v.profiles) {
    const merged = { ...current.profiles, ...v.profiles };
    raw.profiles = merged;
  }
  const next = normalizeSettings(raw);
  // 保存和测试连接共用此边界；目标变更时不能把旧凭证交给新服务。
  for (const [id, profile] of Object.entries(next.profiles)) {
    const before = current.profiles?.[id];
    if (!before) continue;
    if (before.url !== profile.url || before.provider !== profile.provider || before.kind !== profile.kind) {
      delete next.profileKeys[id];
      if (profile.apiKeyEnv === before.apiKeyEnv) delete profile.apiKeyEnv;
    }
  }
  // 同一服务留空保留，用户显式填写的密钥属于新目标。
  if (v.secrets && typeof v.secrets === "object") {
    for (const [id, val] of Object.entries(v.secrets)) {
      if (!next.profiles[id]) continue;
      const s = String(val || "").trim();
      if (s) next.profileKeys[id] = s;
    }
  }
  for (const [id, val] of Object.entries(extraSecrets || {})) {
    if (next.profiles[id]) next.profileKeys[id] = val;
  }
  for (const role of ["asr", "policy"]) {
    const ep = next.profiles[next.roles[role]];
    if (!ep) throw Error("环节 " + role + " 未绑定模型档案");
    if ((role === "asr") !== (ep.kind === "asr")) throw Error("环节 " + role + " 的模型档案类型不匹配");
    if (!ep.model) throw Error("模型档案「" + ep.label + "」缺少模型 ID");
  }
  const pol = next.profiles[next.roles.policy];
  const polEnvKey = pol.apiKeyEnv ? process.env[pol.apiKeyEnv] : "";
  if (pol.provider === "kimi" && !next.profileKeys[pol.id] && !polEnvKey) throw Error("请填写 Kimi 模型档案的 API 密钥");
  return syncLegacy(next);
}

// 解析 CLI --config / AIRPILOT_CONFIG 显式配置文件路径（CLI 优先于环境变量）
function resolveConfigPath(argv = process.argv, env = process.env) {
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || "");
    if (a === "--config" && argv[i + 1] && !String(argv[i + 1]).startsWith("--")) return path.resolve(String(argv[i + 1]));
    if (a.startsWith("--config=") && a.slice("--config=".length).trim()) return path.resolve(a.slice("--config=".length).trim());
  }
  const fromEnv = env.AIRPILOT_CONFIG && String(env.AIRPILOT_CONFIG).trim();
  return fromEnv ? path.resolve(fromEnv) : null;
}

// 三级配置来源：① 显式配置文件 → ② 用户 settings.json → ③ 首次启动 config.example.json
function loadStartupConfig({ settingsPath, argv = process.argv, env = process.env, examplePath = EXAMPLE_CONFIG_PATH } = {}) {
  const explicit = resolveConfigPath(argv, env);
  if (explicit) return { raw: JSON.parse(fs.readFileSync(explicit, "utf8")), source: "external", path: explicit };
  if (settingsPath && fs.existsSync(settingsPath))
    return { raw: JSON.parse(fs.readFileSync(settingsPath, "utf8")), source: "user", path: settingsPath };
  return { raw: JSON.parse(fs.readFileSync(examplePath, "utf8")), source: "example", path: examplePath };
}

// 解析环节角色为一次调用可用的端点描述（环境变量密钥只驻内存，不写回 profileKeys / settings.json）
function resolveRole(cfg, role) {
  const id = cfg.roles[role];
  const p = cfg.profiles[id];
  if (!p) throw Error("环节 " + role + " 未绑定有效的模型档案");
  const envKey = p.apiKeyEnv && process.env[p.apiKeyEnv] ? String(process.env[p.apiKeyEnv]) : "";
  return {
    id: p.id,
    label: p.label,
    kind: p.kind,
    url: p.provider === "kimi" ? KIMI_URL : base(p.url),
    key: cfg.profileKeys?.[p.id] || envKey,
    model: p.model,
    provider: p.provider,
    protocol: p.protocol || "auto",
    coordinateSpace: p.coordinateSpace || "unit",
    timeoutMs: p.timeoutMs || 30000,
    maxTokens: p.maxTokens || 512,
  };
}

async function endpointFetch(ep, route, signal, body, timeoutMs) {
  const c = { endpoint: ep.url, endpointKey: ep.key };
  return call(c, "endpoint", route, signal, body, timeoutMs || ep.timeoutMs || 30000);
}

async function transcribeProfile(ep, pcm, signal) {
  return require("./core").transcribe(
    { asr: ep.url, asrModel: ep.model, asrKey: ep.key },
    pcm,
    signal,
    ep.timeoutMs,
  );
}

// draw_batch 基础积木单项的 JSON Schema（assist / computer_use 共用）
const DRAW_ITEM_SCHEMA = {
  type: "object",
  properties: {
    shape: { type: "string", enum: require("./overlay-art").BUILDING_SHAPES, description: "积木类型：circle圆/ellipse旋转椭圆/line线段/polyline折线或平滑线/pen平滑笔触/polygon多边形/rect矩形" },
    x: { type: "integer", minimum: 0, maximum: 999, description: "中心或起点横坐标千分（相对窗口宽度）" },
    y: { type: "integer", minimum: 0, maximum: 999, description: "中心或起点纵坐标千分（相对窗口高度）" },
    x2: { type: "integer", minimum: 0, maximum: 999, description: "line 终点 x" },
    y2: { type: "integer", minimum: 0, maximum: 999, description: "line 终点 y" },
    r: { type: "integer", minimum: 1, maximum: 450, description: "circle 半径千分（相对窗口短边，保证正圆）" },
    rx: { type: "integer", minimum: 1, maximum: 450, description: "ellipse 水平半径千分（相对窗口宽度，与 x 同刻度）" },
    ry: { type: "integer", minimum: 1, maximum: 450, description: "ellipse 垂直半径千分（相对窗口高度，与 y 同刻度）" },
    w: { type: "integer", minimum: 4, maximum: 900, description: "rect 宽千分（相对窗口宽度）" },
    h: { type: "integer", minimum: 4, maximum: 900, description: "rect 高千分（相对窗口高度）" },
    rotation: { type: "integer", minimum: -360, maximum: 360, description: "ellipse/rect 顺时针旋转角度" },
    points: {
      type: "array",
      minItems: 2,
      maxItems: 64,
      items: { type: "array", minItems: 2, maxItems: 2, items: { type: "integer", minimum: 0, maximum: 999 } },
      description: "polyline/pen/polygon 的 [[x,y],...] 千分点列",
    },
    color: { type: "string", description: "描边色：色名、中文色名或 #RRGGBB，默认 #2d3142" },
    fill: { type: "string", description: "填充色（可选，不填则不填充；填 none 也不填充）" },
    width: { type: "number", minimum: 0.5, maximum: 80, description: "线宽千分（相对窗口短边，默认 4）" },
    opacity: { type: "number", minimum: 0.05, maximum: 1, description: "描边透明度，默认 1" },
    fillOpacity: { type: "number", minimum: 0.05, maximum: 1, description: "填充透明度，有 fill 时默认 1" },
    close: { type: "boolean", description: "polyline/pen 是否闭合轮廓" },
    smooth: { type: "boolean", description: "polyline 是否按平滑曲线穿过控制点" },
  },
  required: ["shape"],
};

function assistTool({ allowDone = true, allowMeta = false, maxBatchActions = 1 } = {}) {
  const batchLimit = clampMaxBatchActions(maxBatchActions);
  const enumActions = allowDone
    ? ["scroll", "write", "click", "right_click", "double_click", "move", "move_rel", "drag", "press", "draw", "draw_batch", "clear_draw", "sleep", "inspect", "done"]
    : ["scroll", "write", "click", "right_click", "double_click", "move", "move_rel", "drag", "press", "sleep", "inspect"];
  const props = {
    action: { type: "string", enum: enumActions },
    ms: { type: "number", minimum: 0, description: "sleep 专用：等待毫秒数（非负有限数，页面加载或动画未完成时使用，免确认）" },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer", minimum: 1, maximum: 5 },
    text: { type: "string", description: "write 要输入的单行文字；action 为 done 时可放简短结果说明或只读清单（可换行，不超过 1200 字）" },
    dx: { type: "integer", minimum: -2000, maximum: 2000, description: "move_rel 专用水平相对位移物理像素（正向右、负向左，接管鼠标模式专用，适合 3D 视口转视角）" },
    dy: { type: "integer", minimum: -2000, maximum: 2000, description: "move_rel 专用垂直相对位移物理像素（正向下、负向上，不能和 dx 同时为 0）" },
    x: { type: "integer", minimum: 0, maximum: 999, description: "目标位置 x 千分坐标（draw 时 flower/circle/box/heart 为中心，line/arrow 为起点）" },
    y: { type: "integer", minimum: 0, maximum: 999, description: "目标位置 y 千分坐标" },
    x2: { type: "integer", minimum: 0, maximum: 999, description: "draw 的 line/arrow 终点 x 千分坐标" },
    y2: { type: "integer", minimum: 0, maximum: 999, description: "draw 的 line/arrow 终点 y 千分坐标" },
    shape: { type: "string", enum: ["flower", "circle", "box", "arrow", "line", "heart"], description: "draw 专用预设图案：flower 花朵、circle 圆圈、box 方框、arrow 箭头、line 直线、heart 爱心（自由创作请用 draw_batch）" },
    size: { type: "integer", minimum: 40, maximum: 500, description: "draw 专用尺寸千分（相对当前窗口短边），40 至 500，默认 240" },
    color: { type: "string", description: "draw/draw_batch 颜色：pink/red/orange/yellow/green/blue/purple/brown/cyan/gray/black、中文色名（如 粉色/蓝色/黄色）或 #RRGGBB" },
    petals: { type: "integer", minimum: 4, maximum: 12, description: "draw 花朵花瓣数，4 至 12，默认 7" },
    items: { type: "array", minItems: 1, maxItems: require("./overlay-art").MAX_BATCH_ITEMS, items: DRAW_ITEM_SCHEMA, description: "draw_batch 专用：1 至 240 个基础积木按叠放顺序排列，一轮画完整幅自由创作图案" },
    path: {
      type: "array",
      minItems: 2,
      maxItems: 16,
      items: { type: "array", items: { type: "integer", minimum: 0, maximum: 999 } },
      description: "drag 专用路径控制点数组 [[x1,y1],[x2,y2],...]，首尾为起终点",
    },
    key: { type: "string", enum: require("./core").KEYS },
  };
  if (allowMeta) {
    props.confidence = { type: "number", minimum: 0, maximum: 1 };
    props.goal = { type: "string" };
  }
  const baseDesc =
    "按用户明确指令在当前窗口提议下一步动作。move_rel 用 dx、dy 给相对鼠标位移像素（仅移动鼠标接管模式下可用，适合 3D 视口旋转视角）。支持在屏幕覆盖层画预设图案的 draw、用基础积木一轮自由组合创作的 draw_batch（items 放全部积木）与清除图案的 clear_draw（覆盖层不点击鼠标、不修改应用内容）。页面加载中、动画未完成或状态未稳定时用 sleep（ms 毫秒，免确认）等待或用 inspect（无参数，免确认，只重取新画面不点击不输入），不要无意义连点。";
  const description = batchLimit > 1
    ? baseDesc + `steps 按执行顺序包含 1 至 ${batchLimit} 个动作；仅当后续动作不依赖中间画面变化且均为非敏感低风险动作（scroll、move、普通 click）时才给多个，否则只给当前 1 步；任务已完成时 action 用 done。`
    : baseDesc + "steps 恰好包含 1 项，任务已完成时 action 用 done。";
  return {
    type: "function",
    function: {
      name: "assist",
      description,
      parameters: {
        type: "object",
        properties: { steps: { type: "array", minItems: 1, maxItems: batchLimit, items: { type: "object", properties: props, required: ["action"] } } },
        required: ["steps"],
      },
    },
  };
}

async function chatVision(ep, { system, content, signal, tools, maxTokens, extraBody } = {}) {
  const body = {
    model: ep.model,
    ...(ep.provider === "kimi"
      ? { max_tokens: maxTokens || ep.maxTokens || 4096, reasoning_effort: "high" }
      : { temperature: 0, max_tokens: maxTokens || ep.maxTokens || 512 }),
    ...(tools ? { tools } : {}),
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
    ...(extraBody || {}),
  };
  return endpointFetch(ep, "/chat/completions", signal, body);
}

async function checkProfile(cfg, profileId) {
  const p = cfg.profiles[profileId];
  if (!p) throw Error("找不到模型档案");
  const ep = resolveRole({ ...cfg, roles: { ...cfg.roles, [p.kind === "asr" ? "asr" : "policy"]: profileId } }, p.kind === "asr" ? "asr" : "policy");
  const sig = new AbortController().signal;
  if (p.kind === "asr") {
    await transcribeProfile(ep, Buffer.alloc(32000), sig);
    return { ok: true, text: "语音转写端点已响应" };
  }
  let listed = null;
  try {
    const r = await endpointFetch(ep, "/models", sig);
    if (Array.isArray(r.data)) listed = r.data.some(x => x.id === ep.model);
  } catch {
    // Some endpoints restrict the catalog independently from inference.
  }
  const directory = listed === null ? "未取得清单" : listed ? "清单已列出模型" : "清单未列出模型";
  try {
    const r = await chatVision(ep, { system: "只回复 OK", content: "这是一条连接检查指令。请只输出大写英文字母 OK，不添加其他字符。", maxTokens: 128, signal: sig });
    const choice = r?.choices?.[0];
    const ok = choice?.finish_reason !== "length" && choice?.message?.content?.trim?.().toUpperCase() === "OK";
    return { listed, ok, text: directory + (ok ? "，文本推理通过" : "，文本推理未返回预期结果") };
  } catch (e) {
    return { listed, ok: false, text: directory + "，推理请求失败：" + e.message };
  }
}

function isLocalEndpointUrl(u) {
  try {
    const h = new URL(String(u || "")).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

function shouldShowSetupWizard(cfg) {
  if (!cfg || cfg.seenSetupWizard === true) return false;
  const policyId = cfg.roles?.policy;
  const profile = policyId && cfg.profiles?.[policyId];
  if (!profile) return true;
  if (profile.provider !== "kimi" && isLocalEndpointUrl(profile.url)) return false;
  const hasSaved = !!(cfg.profileKeys?.[policyId] && String(cfg.profileKeys[policyId]).trim());
  const hasEnv = !!(profile.apiKeyEnv && process.env[profile.apiKeyEnv] && String(process.env[profile.apiKeyEnv]).trim());
  return !hasSaved && !hasEnv;
}

module.exports = {
  ROLES,
  KIMI_URL,
  DEEPSEEK_URL,
  EXAMPLE_CONFIG_PATH,
  REALTIME_PROFILE_ID,
  defaultProfiles,
  normalizeSettings,
  syncLegacy,
  buildSettings,
  resolveConfigPath,
  loadStartupConfig,
  resolveRole,
  endpointFetch,
  transcribeProfile,
  assistTool,
  DRAW_ITEM_SCHEMA,
  chatVision,
  checkProfile,
  shouldShowSetupWizard,
};
