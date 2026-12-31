// 实时语音前台协议客户端（纯 Node，零 Electron 依赖）。
// 职责：维持全双工实时语音 WebSocket、声明派活、状态查询、急停和回答转交工具、
// 按 1 秒一帧推送 16 kHz 音频、下发独立事件回灌、处理限流退避与按排程时钟的打断丢弃。
// 不在本模块内执行任何键鼠或安全确认放行操作。
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { RtWebSocket } = require("./rt-ws");
const rawVoicePath = path.join(__dirname, "..", "assets", "o5-voice.wav");
const unpackedVoicePath = rawVoicePath.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
const VOICE_WAV_B64 = fs.readFileSync(unpackedVoicePath !== rawVoicePath && fs.existsSync(unpackedVoicePath) ? unpackedVoicePath : rawVoicePath).toString("base64");

const O5_WINDOW_CONFIG = {
  sliding_window_mode: "kv_surgery",
  context_max_tokens: 131072,
  context_low_tokens: 114688,
  text_sink: 512,
  text_sliding_window: 512,
};

const DEFAULT_MODEL = "minicpm-o5-realtime";
const DEFAULT_REALTIME_URL = "wss://api.modelbest.cn/v1/realtime";

const PREFIX_ZH_NO_THINK =
  "你处于双工 Agent 模式，时间轴按约一秒一个的 unit 组织。你在 user_audio_slot 中接收当前 unit 的用户语音。若你需要说话，则在 ai_spoken_slot 中作出 speak 决策并生成当前 unit 要说的文本；否则作出 listen 决策。在 ai_non_spoken_slot 中，你可以生成 tool_call 内容；但不允许生成 think 内容；若无额外动作则生成 no_action。你在 input_event_slot 中接收工具返回结果或其他独立事件信息。若无其他特殊要求，你需要遵循以下交互原则：用户说话时你不应该 speak。你应该在用户意图表达完毕的那个 unit 中开始回复用户；若用户意图无需工具调用即可回复，你应该仅在 ai_spoken_slot 中生成要说的文本；若用户的需求需要使用工具调用来实现，你在这个 unit 的 ai_spoken_slot 中开始生成一句简短的填充句表明收到任务，同时开始在这个 unit 的 ai_non_spoken_slot 中开始生成工具调用内容。使用以下音频中的声音说话。\n";

// 不含任何点击、键盘、输入或确认放行工具。
const FRONT_TOOLS = [
  {
    type: "function",
    function: {
      name: "report_reply",
      description: "仅在收到确认卡事件后，转交用户对该卡的完整语音原话。不得推测、改写、删减或代答，禁止将系统事件、回声当作用户回复。",
      parameters: {
        type: "object",
        properties: { id: { type: "string" }, reply: { type: "string" } },
        required: ["id", "reply"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "dispatch_task",
      description:
        "把电脑操作或看屏任务派发给后台视觉执行器；用户中途改口、换目标或补充修改要求时也调用本工具，系统会自动先停掉旧任务再执行新任务。任务异步执行，调用后立即返回受理结果，不要等待执行完才开口。",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "交给后台执行的明确中文任务目标，保留关键约束，去掉纯口头语气词" },
        },
        required: ["task"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_task",
      description:
        "只读查询当前后台任务状态；用户问进度、到哪了、是否还在执行、是否暂停或等待确认时调用。不会启动、停止或修改任务，也不会读取桌面画面。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "stop_task",
      description:
        "仅在用户明确要求停止或取消后台电脑操作（如停下、别点了、取消任务、急停、别动了）时立即调用，刹住后台正在执行的键鼠动作。如果用户只是打断你说话、让你别念了或安静听着，不要调用本工具，后台任务应继续执行。用户改口换新目标时优先用 dispatch_task，不要先停再派。",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", description: "停止原因，可简短留空" },
        },
      },
    },
  },
];

const SILENT_ROLE_SUFFIX =
  "【纯控制静音模式】用户已关闭语音输出。全程不要开口说话，不做口语承接也不做语音播报，ai_spoken_slot 一律保持沉默（listen/no_action）；只用工具完成派活、改口、急停及转交确认回答。后台结果或确认门禁事件由客户端界面直接显示文字，收到后同样保持沉默。\n";

const FRONT_TOOL_NAMES = new Set(FRONT_TOOLS.map((t) => t.function.name));

const DEFAULT_ROLE_PROMPT = [
  "你是 AirPilot 的实时语音前台，用简短自然的中文口语和用户交流；真正看屏幕和点鼠标键盘的是后台视觉执行器。",
  "规则：1）用户让你操作电脑、看屏幕内容或点哪里时，先用一句 15 到 20 字以内的自然短句承接（如「好，我这就帮你看一下」），同时调用 dispatch_task 派活；如果只是闲聊问答或不需要电脑操作，直接用短句口头回答，不调工具。",
  "2）严格区分「停止说话」和「停止后台任务」：用户打断你说话、说别说了/安静/我知道了时，只马上停嘴听用户说，绝不调用 stop_task，让后台任务继续执行；只有用户明确要求停下电脑操作、别点了或取消任务时，才立即调用 stop_task。用户中途改口、换目标或补充新要求时，直接调用 dispatch_task 传入新目标，系统会先停旧任务再执行新任务，不要拆成先停后派两步。",
  "3）用户问当前任务的进度、状态、是否暂停或是否在等待确认时，调用 query_task，只根据返回的状态用一句短话回答；不要猜测进度，也不要因此派发新任务。",
  "4）dispatch_task 返回的只是「已受理」，后台真正做完、失败或遇到安全确认时会通过独立事件通知你；收到独立事件时主动用一句 15 到 20 字左右的短句口语播报。只复述事件里明确写出的事实，绝不添加事件里没有的细节，没做完或失败就照实说。",
  "5）确认卡带 id 时用 report_reply 原样转交用户回答，未带 id 时只能提醒点按钮。不要朗读 id，不能代为批准或声称已经执行。",
  "6）所有承接和播报都控制在一句短句，优先说结论，不念英文参数名、字段名、任务编号或状态码，不啰嗦重复。",
].join("\n");

function readTextFromSteps(steps, fallback) {
  if (Array.isArray(steps)) {
    return steps
      .filter((s) => s && s.kind === "text" && typeof s.text === "string")
      .map((s) => s.text)
      .join("");
  }
  return typeof fallback === "string" ? fallback : "";
}

function defaultUrl(model, customUrl) {
  const base = customUrl || DEFAULT_REALTIME_URL;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}model=${encodeURIComponent(model)}&mode=audio`;
}

class O5FrontClient {
  constructor(opts = {}) {
    this.model = opts.model || DEFAULT_MODEL;
    this.localBackend = opts.localBackend === true;
    this.apiKey = this.localBackend ? "" : String(opts.apiKey || "");
    this.voiceWavB64 = opts.voiceWavB64 || VOICE_WAV_B64;
    this.rolePrompt = opts.rolePrompt || DEFAULT_ROLE_PROMPT;
    this.voiceOut = opts.voiceOut !== false; // false 为纯控制静音模式：不合成/播放语音，只调工具与执行
    this.maxSpokenTokens = Number(opts.maxSpokenTokens) || 24;
    this.maxRetries = Number.isFinite(opts.maxRetries) ? Math.max(0, opts.maxRetries) : 2;
    this.retryCapMs = Number(opts.retryCapMs) || 60000;
    this.defaultRetryMs = Number(opts.defaultRetryMs) || 8000;
    this.retryScale = Number(opts.retryScale) > 0 ? Number(opts.retryScale) : 1;
    this.connectTimeoutMs = Number(opts.connectTimeoutMs) || 35000;
    this.handshakeTimeoutMs = Number(opts.handshakeTimeoutMs) || 20000;
    this.standaloneAckTimeoutMs = Number(opts.standaloneAckTimeoutMs) || 12000;
    this.wsFactory = opts.wsFactory || ((url, protocols, o) => new RtWebSocket(url, protocols, o));
    this.now = opts.now || (() => performance.now());
    this.randomJitterMs = opts.randomJitterMs !== undefined ? Number(opts.randomJitterMs) : null;

    this.url = opts.url || (this.localBackend ? opts.realtimeUrl : defaultUrl(this.model, opts.realtimeUrl));
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this._handledCalls = new Set();
    this.seq = 0;
    this.pumpTimer = null;
    this._pcmChunks = [];
    this._pcmSamples = 0;
    this.pendingStandalone = new Map();
    this.spokenUnits = new Map();
    this.maxUnitSeen = -1;

    // 镜像播放排程时钟（渲染进程 AudioContext 是实际扬声器时钟，这里作为无渲染回执时的同步估算）
    this.playback = {
      nextTimeMs: 0,
      delayMs: Number(opts.playbackDelayMs) >= 0 ? Number(opts.playbackDelayMs) : 60,
      interruptCount: 0,
      droppedSecTotal: 0,
      dropUnitBefore: -1,
      suppressUntilMs: 0,
      suppressWindowMs: Number(opts.suppressWindowMs) || 1200,
      staleExtraUnits: Number.isFinite(opts.staleExtraUnits) ? opts.staleExtraUnits : 2,
      suppressedChunksAfterInterrupt: 0,
      suppressedSecTotal: 0,
    };

    // 回调钩子
    this.onEvent = typeof opts.onEvent === "function" ? opts.onEvent : () => {};
    this.onToolCall = typeof opts.onToolCall === "function" ? opts.onToolCall : async () => ({ status: "error", message: "未配置执行器" });

    this._initSent = false;
    this._createdSeen = false;
    this._retryAfterMs = 0;
    this._retryTimer = null;
    this._retryReject = null;
  }

  emit(type, fields = {}) {
    if (this.closed && type !== "status" && type !== "log") return;
    try {
      this.onEvent(type, { ...fields });
    } catch {}
  }

  log(event, extra = {}) {
    this.emit("log", { rec: { event, ...extra } });
  }

  connect() {
    return (async () => {
      let retries = 0;
      while (true) {
        if (this.closed) throw Object.assign(new Error("已取消实时语音连接"), { code: "CLOSED" });
        try {
          await this._connectOnce();
          return this;
        } catch (e) {
          if (this.closed || e?.code === "CLOSED") throw Object.assign(new Error("已取消实时语音连接"), { code: "CLOSED" });
          const httpStatus = e.httpStatus || 0;
          const busy = httpStatus === 429 || /并发|限流|rate.?limit/i.test(String(e.message || ""));
          const retryable = busy || e.retryable === true || httpStatus >= 500;
          if (!retryable || retries >= this.maxRetries) {
            this.emit("status", {
              state: "failed",
              kind: busy ? "busy" : "error",
              httpStatus,
              error: String(e.message || e).slice(0, 160),
            });
            const err = e instanceof Error ? e : new Error(String(e));
            err.busy = busy;
            throw err;
          }
          retries++;
          const jitter = this.randomJitterMs !== null ? this.randomJitterMs : Math.floor(Math.random() * 800);
          const rawWait = (this._retryAfterMs || this.defaultRetryMs) + jitter;
          const waitMs = Math.max(20, Math.min(Math.round(rawWait * this.retryScale), Math.round(this.retryCapMs * this.retryScale)));
          this.log("connect_retry_wait_slot", { retries, maxRetries: this.maxRetries, waitMs, httpStatus });
          this.emit("retry_wait", { attempt: retries, maxRetries: this.maxRetries, waitMs, busy, httpStatus });
          await this._cancellableWait(waitMs);
        }
      }
    })();
  }

  _cancellableWait(ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._retryTimer === timer) {
          this._retryTimer = null;
          this._retryReject = null;
        }
        resolve();
      }, ms);
      this._retryTimer = timer;
      this._retryReject = reject;
    });
  }

  _cancelRetryWait() {
    if (this._retryTimer) clearTimeout(this._retryTimer);
    this._retryTimer = null;
    if (this._retryReject) {
      const r = this._retryReject;
      this._retryReject = null;
      r(Object.assign(new Error("已取消实时语音连接"), { code: "CLOSED" }));
    }
  }

  _connectOnce() {
    return new Promise((resolve, reject) => {
      this._initSent = false;
      this._createdSeen = false;
      this._retryAfterMs = 0;
      let settled = false;
      // 若调用方传入纯 base 地址（无 query），补上模型与音频模式参数
      const wsUrl = this.localBackend || this.url.includes("model=") ? this.url : defaultUrl(this.model, this.url);
      this.log("ws_connecting", { model: this.model });

      const ws = this.wsFactory(wsUrl, this.localBackend ? [] : ["map.realtime", `map-api-key.${this.apiKey}`], {
        handshakeTimeout: this.handshakeTimeoutMs,
        perMessageDeflate: false,
        maxPayload: 32 * 1024 * 1024,
      });
      this.ws = ws;

      const timer = setTimeout(() => {
        failBeforeReady(Object.assign(new Error("实时语音连接或初始化超时"), { retryable: true }));
      }, this.connectTimeoutMs);

      const failBeforeReady = (err, retryable = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.terminate ? ws.terminate() : ws.close();
        } catch {}
        const e = err instanceof Error ? err : new Error(String(err));
        e.retryable = retryable;
        reject(e);
      };

      ws.on("unexpected-response", (statusCode, headers, bodyText) => {
        clearTimeout(timer);
        let code = "";
        try {
          code = JSON.parse(bodyText)?.error?.code || "";
        } catch {}
        this.log("ws_http_reject", { status: statusCode, code });
        const e = new Error(`HTTP ${statusCode}${code ? " " + code : ""}`);
        e.httpStatus = statusCode;
        const ra = Number(headers?.["retry-after"]);
        if (Number.isFinite(ra) && ra > 0) this._retryAfterMs = Math.min(ra * 1000, 60000);
        else this._retryAfterMs = 0;
        failBeforeReady(e, statusCode === 429 || statusCode >= 500);
      });

      ws.on("open", () => {
        this.log("ws_open");
        if (this.localBackend && !this.closed && !settled) this.sendInit();
      });

      ws.on("error", (err) => {
        this.log("ws_error", { message: String(err?.message || err).slice(0, 120) });
        if (!this._createdSeen) failBeforeReady(err, true);
      });

      ws.on("close", (code, reasonBuf) => {
        this.ready = false;
        this.log("ws_close", { code });
        if (!this._createdSeen) {
          failBeforeReady(new Error(`连接在初始化前关闭 code=${code}`), code !== 1008);
        } else if (!this.closed) {
          this._teardownTimers();
          this.emit("disconnected", { code, reason: String(reasonBuf || "").slice(0, 120) });
        }
      });

      ws.on("message", (data) => {
        if (this.closed) return;
        let msg;
        try {
          msg = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
        } catch {
          return;
        }
        this._handleMessage(msg);
      });

      this._onCreated = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._createdSeen = true;
        this.ready = true;
        this.startPump();
        this.emit("status", { state: "ready", model: this.model });
        resolve();
      };
    });
  }

  sendInit() {
    if (this._initSent) return;
    this._initSent = true;
    this.log(this.localBackend ? "backend_send_init" : "queue_done_send_init");
    this.send(this.buildInit());
  }

  buildInit() {
    if (this.localBackend) {
      const role = this.voiceOut ? this.rolePrompt : SILENT_ROLE_SUFFIX + this.rolePrompt;
      const text = role + '\n工具调用的每个参数必须完整写成 <param name="参数名">参数值</param>，放在 <function name="工具名"> 与 </function> 之间。';
      return {
        type: "session.init",
        payload: {
          fc_duplex: true, input_mode: "audio", generate_audio: this.voiceOut,
          system: { segments: [{ kind: "text", text }], tools: FRONT_TOOLS },
          config: { max_spoken_tokens: this.maxSpokenTokens, decode_mode: "greedy", decoding_policy: "constrained_decoding" },
        },
      };
    }
    return {
      type: "session.init",
      payload: {
        protocol_version: "5",
        fc_duplex: true,
        system: {
          segments: [
            { kind: "text", text: PREFIX_ZH_NO_THINK },
            { kind: "audio", audio: { source: "base64", format: "wav", data: this.voiceWavB64 } },
            { kind: "text", text: this.voiceOut ? this.rolePrompt : SILENT_ROLE_SUFFIX + this.rolePrompt },
          ],
          tools: FRONT_TOOLS,
        },
        tts_prompt_audio: { source: "base64", format: "wav", data: this.voiceWavB64 },
        generate_audio: this.voiceOut,
        config: {
          ...O5_WINDOW_CONFIG,
          runtime: "fc_duplex",
          auto_execute_tools: false,
          sample_rate: 16000,
          max_spoken_tokens: this.maxSpokenTokens,
          decode_mode: "greedy",
          decoding_policy: "constrained_decoding",
        },
      },
    };
  }

  startPump() {
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    this.sendUnitNow();
    this.pumpTimer = setInterval(() => this.sendUnitNow(), 1000);
  }

  // 接收渲染进程送来的 16 kHz Int16LE PCM 音频字节块，累积到输入队列，按 1 秒 16000 采样切片发送
  pushPcm16(buf) {
    if (this.closed || !buf) return;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength || buf.length);
    const bytes = b.length - (b.length % 2);
    if (bytes <= 0) return;
    this._pcmChunks.push(bytes === b.length ? b : b.subarray(0, bytes));
    this._pcmSamples += bytes / 2;
  }

  sendUnitNow() {
    if (this.closed || !this.ws || this.ws.readyState !== 1) return false;
    const pcm = Buffer.alloc(32000); // 16000 samples * 2 bytes Int16LE
    let gotSamples = 0;
    while (gotSamples < 16000 && this._pcmChunks.length > 0) {
      const head = this._pcmChunks[0];
      const headSamples = head.length / 2;
      const takeSamples = Math.min(16000 - gotSamples, headSamples);
      head.copy(pcm, gotSamples * 2, 0, takeSamples * 2);
      gotSamples += takeSamples;
      if (takeSamples >= headSamples) this._pcmChunks.shift();
      else this._pcmChunks[0] = head.subarray(takeSamples * 2);
    }
    this._pcmSamples = Math.max(0, this._pcmSamples - gotSamples);

    // 转 float32 LE（静音部分保持 0）
    const f32buf = Buffer.alloc(64000);
    for (let i = 0; i < gotSamples; i++) {
      const v = pcm.readInt16LE(i * 2) / 32768;
      f32buf.writeFloatLE(v, i * 4);
    }
    const seq = this.seq++;
    this.send({
      type: "input.append",
      input: {
        input_id: `input_${String(seq).padStart(6, "0")}`,
        [this.localBackend ? "audio" : "audio_base64"]: f32buf.toString("base64"),
        sample_rate: 16000,
      },
    });
    return true;
  }

  _handleMessage(msg) {
    const type = msg.type || "";
    const now = this.now();
    if (typeof msg.unit_index === "number") this.maxUnitSeen = Math.max(this.maxUnitSeen, msg.unit_index);

    if (type === "session.queue_done" || type === "queue_done") {
      this.sendInit();
      return;
    }
    if (type === "session.created") {
      this.log("session_created");
      this._onCreated?.();
      return;
    }
    if (type === "response.unit.started") {
      if (Array.isArray(msg.standalone_events) && msg.standalone_events.length) {
        for (const ev of msg.standalone_events) {
          const id = ev?.event_id;
          if (id && this.pendingStandalone.has(id)) {
            const pend = this.pendingStandalone.get(id);
            this.pendingStandalone.delete(id);
            clearTimeout(pend.timer);
            this.log("standalone_event_acked", { latencyMs: Math.round(now - pend.sentAt) });
            pend.resolve({ acked: true, unitIndex: msg.unit_index });
          }
        }
      }
      return;
    }
    if (type === "response.spoken.delta") {
      const uIdx = typeof msg.unit_index === "number" ? msg.unit_index : -1;
      const txt = readTextFromSteps(msg.steps, msg.text);
      let rec = this.spokenUnits.get(uIdx);
      if (!rec) {
        rec = { unitIndex: uIdx, text: "", audioSamples: 0, firstDeltaAt: now };
        this.spokenUnits.set(uIdx, rec);
      }
      if (txt) rec.text += txt;
      if (typeof msg.audio === "string" && msg.audio.length > 0 && this.voiceOut) {
        const byteLen = Buffer.byteLength(msg.audio, "base64");
        const durSec = byteLen / 4 / 24000; // 下行 24 kHz float32
        rec.audioSamples += byteLen / 4;
        if (this.shouldDropAudio(uIdx, now)) {
          this.playback.suppressedChunksAfterInterrupt++;
          this.playback.suppressedSecTotal += durSec;
          this.log("late_audio_suppressed", { unitIndex: uIdx });
        } else {
          // 实际排程：若还有未播尾巴则紧接末端，欠载时才加预缓冲延迟
          const startAt = Math.max(this.playback.nextTimeMs, now + this.playback.delayMs);
          this.playback.nextTimeMs = startAt + durSec * 1000;
          this.emit("audio", { unitIndex: uIdx, audio: msg.audio, durationSec: durSec });
        }
      }
      if (txt && this.voiceOut) this.emit("speech_text", { unitIndex: uIdx, text: txt });
      return;
    }
    if (type === "response.spoken.end") {
      const uIdx = typeof msg.unit_index === "number" ? msg.unit_index : -1;
      const rec = this.spokenUnits.get(uIdx) || { unitIndex: uIdx, text: "" };
      this.spokenUnits.set(uIdx, rec);
      if (msg.reason === "turn_eos" || msg.reason === "listen") {
        this.emit("turn_end", { unitIndex: uIdx, reason: msg.reason });
      }
      return;
    }
    if (type === "response.tool_call.done") {
      if (this.closed || !msg.tool_call_id || this._handledCalls.has(msg.tool_call_id)) return;
      this._handledCalls.add(msg.tool_call_id);
      if (this.localBackend && msg.error) {
        this.emit("session_error", { type, message: "工具调用格式有误，未执行，请重新说明" });
        return;
      }
      const call = msg.call || {};
      let args = call.arguments;
      if (typeof args === "string") {
        try {
          args = JSON.parse(args);
        } catch {
          args = {};
        }
      }
      args = args && typeof args === "object" ? args : {};
      const name = String(call.name || "");
      this.log("tool_call_received", { name, toolCallId: msg.tool_call_id });
      // 前台只放行声明过的工具名，其余一律在协议层直接拒绝，绝不交给后台
      if (!FRONT_TOOL_NAMES.has(name)) {
        this.send({ type: "input.tool_result", tool_call_id: msg.tool_call_id, content: JSON.stringify({ status: "error", message: "不支持的工具调用" }) });
        return;
      }
      Promise.resolve()
        .then(() => this.onToolCall({ id: msg.tool_call_id, name, arguments: args }))
        .then((result) => {
          if (this.closed) return;
          const content = typeof result === "string" ? result : JSON.stringify(result || { status: "ok" });
          this.send({ type: "input.tool_result", tool_call_id: msg.tool_call_id, content: content.slice(0, 4000) });
        })
        .catch((err) => {
          if (this.closed) return;
          this.send({
            type: "input.tool_result",
            tool_call_id: msg.tool_call_id,
            content: JSON.stringify({ status: "error", message: String(err?.message || err).slice(0, 200) }),
          });
        });
      return;
    }
    if (type === "session.failed" || type === "session.closed" || type === "error") {
      const message = String(msg.error?.message || msg.message || "实时语音会话异常").slice(0, 200);
      this.log("session_error", { type, message });
      this.emit("session_error", { type, message });
      if (type === "session.closed" || type === "session.failed") {
        try {
          this.ws?.close();
        } catch {}
      }
      return;
    }
  }

  shouldDropAudio(uIdx, now = this.now()) {
    const p = this.playback;
    if (uIdx <= p.dropUnitBefore) {
      // 持续收到被丢弃旧单元的迟到音频时，适度延长对紧邻陈旧单元的抑制窗口（最多 3 秒）
      p.suppressUntilMs = Math.min(Math.max(p.suppressUntilMs, now + 300), (p._lastInterruptAt || 0) + 3000);
      return true;
    }
    if (now < p.suppressUntilMs && uIdx <= p.dropUnitBefore + p.staleExtraUnits) return true;
    return false;
  }

  // 打断播报：externalDroppedSec 为渲染进程真实扬声器排程时钟测得的未播秒数（优先采用）
  interruptPlayback(reason = "barge_in", externalDroppedSec) {
    const now = this.now();
    const localDroppedSec = Math.max(0, this.playback.nextTimeMs - now) / 1000;
    const droppedSec = Number.isFinite(externalDroppedSec) && externalDroppedSec >= 0 ? externalDroppedSec : localDroppedSec;
    this.playback.nextTimeMs = 0;
    this.playback.interruptCount++;
    this.playback.droppedSecTotal += droppedSec;
    this.playback.dropUnitBefore = Math.max(this.playback.dropUnitBefore, this.maxUnitSeen);
    this.playback._lastInterruptAt = now;
    this.playback.suppressUntilMs = now + this.playback.suppressWindowMs;
    this.log("front_playback_interrupted", { reason, droppedUnplayedSec: Math.round(droppedSec * 1000) / 1000 });
    const out = { droppedSec, dropUnitBefore: this.playback.dropUnitBefore, localDroppedSec };
    this.emit("interrupted", { reason, ...out });
    return out;
  }

  sendStandaloneEvent(content, tag = "") {
    if (this.closed || !this.ready || !this.ws || this.ws.readyState !== 1) return Promise.resolve({ acked: false, reason: "not_ready" });
    const eventId = `ev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const sentAt = this.now();
    this.send({ type: "input.standalone_event", event_id: eventId, content: String(content || "").slice(0, 2000) });
    this.log("standalone_event_sent", { tag });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingStandalone.has(eventId)) {
          this.pendingStandalone.delete(eventId);
          resolve({ acked: false, reason: "ack_timeout" });
        }
      }, this.standaloneAckTimeoutMs);
      timer.unref?.();
      this.pendingStandalone.set(eventId, { sentAt, timer, resolve });
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  _teardownTimers() {
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    this.pumpTimer = null;
    for (const p of this.pendingStandalone.values()) {
      clearTimeout(p.timer);
      p.resolve({ acked: false, reason: "closed" });
    }
    this.pendingStandalone.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this._cancelRetryWait();
    this._teardownTimers();
    try {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: "session.close", reason: "client_closed" }));
    } catch {}
    try {
      this.ws?.close(1000, "client_closed");
    } catch {}
    // 确保底层 TCP 在 400ms 内彻底断开，释放服务端并发名额
    const w = this.ws;
    setTimeout(() => {
      try {
        w?.terminate?.();
      } catch {}
    }, 400).unref?.();
    this.ws = null;
  }
}

module.exports = {
  O5FrontClient,
  FRONT_TOOLS,
  DEFAULT_ROLE_PROMPT,
  DEFAULT_MODEL,
  DEFAULT_REALTIME_URL,
};
