// OpenAI Realtime API 兼容协议客户端（纯 Node，零 Electron 依赖）。
// 适用于 OpenAI Realtime API、阿里云百炼 Qwen-Omni Realtime 及任意兼容 OpenAI Realtime 事件协议的本地/三方网关。
// 与 o5-front.js 暴露完全一致的 5 个生命周期接口（connect / pushPcm16 / interruptPlayback / sendStandaloneEvent / close），
// 严格沿用同一套工具安全收敛边界（dispatch_task / query_task / stop_task / report_reply），绝不暴露键鼠或确认放行工具。
const { resample, playbackFrame } = require("./rt-pcm");
const { RtWebSocket } = require("./rt-ws");
const { FRONT_TOOLS, DEFAULT_ROLE_PROMPT, SILENT_ROLE_SUFFIX } = require("./o5-front");
const FRONT_TOOL_NAMES = new Set(FRONT_TOOLS.map((t) => t.function.name));

const DEFAULT_OPENAI_RT_URL = "wss://api.openai.com/v1/realtime";
const DEFAULT_OPENAI_RT_MODEL = "gpt-4o-realtime-preview";
const DEFAULT_QWEN_RT_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/realtime";
const DEFAULT_QWEN_RT_MODEL = "qwen3.8-omni-flash-realtime";

function isLocalWsUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === "ws:" && (p.hostname === "127.0.0.1" || p.hostname === "localhost" || p.hostname === "[::1]");
  } catch {
    return false;
  }
}

function buildRealtimeWsUrl(baseUrl, model) {
  const raw = String(baseUrl || DEFAULT_OPENAI_RT_URL).trim();
  const u = new URL(raw);
  if (u.protocol !== "wss:" && !isLocalWsUrl(raw)) {
    throw Error("实时语音地址仅允许 wss:// 或本机 ws://127.0.0.1");
  }
  if (model && !u.searchParams.has("model")) {
    u.searchParams.set("model", String(model).trim());
  }
  return u.toString();
}

function toOpenAiFlatTools() {
  return FRONT_TOOLS.map((t) => ({
    type: "function",
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class OpenAIRealtimeClient {
  constructor(opts = {}) {
    this.apiKey = String(opts.apiKey || "").trim();
    this.model = String(opts.model || DEFAULT_OPENAI_RT_MODEL).trim() || DEFAULT_OPENAI_RT_MODEL;
    this.realtimeUrl = String(opts.url || opts.realtimeUrl || DEFAULT_OPENAI_RT_URL).trim();
    this.stepAudio = this.model === "stepaudio-3-realtime";
    this.voiceOut = opts.voiceOut !== false;
    this.maxRetries = Number.isFinite(Number(opts.maxRetries)) ? Math.max(0, Number(opts.maxRetries)) : 2;
    this.retryScale = Number.isFinite(Number(opts.retryScale)) ? Math.max(0.01, Number(opts.retryScale)) : 1;
    this.randomJitterMs = Number.isFinite(Number(opts.randomJitterMs)) ? Math.max(0, Number(opts.randomJitterMs)) : 800;
    this.onEvent = typeof opts.onEvent === "function" ? opts.onEvent : () => {};
    this.onToolCall = typeof opts.onToolCall === "function" ? opts.onToolCall : async () => ({ status: "ok" });

    this.ws = null;
    this.ready = false;
    this.closed = false;
    this._chunkSeq = 0;
    this._calls = new Set();
    // 官方端点要求 24 kHz，其他兼容网关保留原有 16 kHz 输入约定。
    this._inputRateState = null;
    this._suppressedRespIds = new Set();
    this._activeRespId = "";
    this._respCreating = false;
    this._pendingResponseCreate = false;
    this._readyResolve = null;
    this._readyReject = null;
  }

  _sendJson(obj) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  _requestResponseCreate() {
    if (!this.ready || this.closed) return false;
    if (this._activeRespId || this._respCreating) {
      this._pendingResponseCreate = true;
      return false;
    }
    this._pendingResponseCreate = false;
    this._respCreating = true;
    if (!this._sendJson({ type: "response.create" })) {
      this._respCreating = false;
      return false;
    }
    return true;
  }

  async connect() {
    const wsUrl = buildRealtimeWsUrl(this.realtimeUrl, this.model);
    this._inputRateState = new URL(wsUrl).origin === "wss://api.openai.com" ? { phase: 0 } : null;
    const headers = this.stepAudio ? {} : { "OpenAI-Beta": "realtime=v1" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    let lastErr = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.closed) throw Error("连接已取消");
      try {
        await this._connectOnce(wsUrl, headers);
        return;
      } catch (e) {
        lastErr = e;
        const is429 = e.statusCode === 429 || /429/.test(String(e.message || ""));
        if (is429) e.busy = true;
        if (attempt >= this.maxRetries || this.closed) throw e;
        const retrySec = Number(e.retryAfterSec) || 8;
        const baseWait = Math.min(60000, Math.max(1000, retrySec * 1000));
        const waitMs = Math.round((baseWait + Math.random() * this.randomJitterMs) * this.retryScale);
        this.onEvent("retry_wait", { busy: is429, attempt: attempt + 1, maxRetries: this.maxRetries, waitMs });
        await sleep(waitMs);
      }
    }
    throw lastErr || Error("实时语音连接失败");
  }

  _connectOnce(wsUrl, headers) {
    return new Promise((resolve, reject) => {
      const ws = new RtWebSocket(wsUrl, [], { headers, handshakeTimeout: 15000 });
      this.ws = ws;
      this.ready = false;
      this._activeRespId = "";
      this._respCreating = false;
      this._pendingResponseCreate = false;
      this._suppressedRespIds.clear();
      let settled = false;
      const timeout = setTimeout(() => doneErr(Error("实时语音初始化超时")), 20000);
      const doneOk = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.ready = true;
        this.onEvent("status", { state: "ready" });
        resolve();
      };
      const doneErr = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (this.ws === ws) this.ws = null;
        ws.close();
        reject(e);
      };
      this._readyResolve = doneOk;
      this._readyReject = doneErr;

      ws.on("open", () => {
        const instructions = this.voiceOut ? DEFAULT_ROLE_PROMPT : `${DEFAULT_ROLE_PROMPT}\n${SILENT_ROLE_SUFFIX}`;
        this._sendJson({
          type: "session.update",
          session: {
            modalities: this.voiceOut ? ["audio", "text"] : ["text"],
            instructions,
            input_audio_format: "pcm16",
            output_audio_format: "pcm16",
            turn_detection: this.stepAudio ? { type: "server_vad" } : { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
            tools: this.stepAudio ? FRONT_TOOLS : toOpenAiFlatTools(),
            ...(this.stepAudio ? {} : { tool_choice: "auto" }),
          },
        });
      });

      ws.on("message", (data) => {
        if (this.ws !== ws || this.closed) return;
        let ev;
        try {
          ev = JSON.parse(String(data));
        } catch {
          return;
        }
        if (ev?.type === "error" && !settled) return doneErr(Error("实时语音会话配置失败"));
        this._handleServerEvent(ev);
      });

      ws.on("unexpected-response", (statusCode, resHeaders) => {
        const err = Error(`实时语音握手失败（HTTP ${statusCode}）`);
        err.statusCode = statusCode;
        const ra = Number(resHeaders?.["retry-after"]);
        if (Number.isFinite(ra) && ra > 0) err.retryAfterSec = ra;
        if (!settled) doneErr(err);
      });

      ws.on("error", (err) => {
        if (!settled) doneErr(err);
        else if (!this.closed && this.ws === ws) this.onEvent("session_error", { message: String(err?.message || err).slice(0, 120) });
      });

      ws.on("close", () => {
        if (!settled) doneErr(Error("实时语音连接在就绪前关闭"));
        else if (!this.closed && this.ws === ws) this.onEvent("disconnected", {});
      });
    });
  }

  _handleServerEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    const t = String(ev.type || "");
    this.onEvent("log", { rec: { event: t } });

    if (this.stepAudio && t === "session.created") return;
    if (t === "session.updated" || t === "session.created") {
      if (t === "session.updated" || (t === "session.created" && !this.ready)) {
        // session.updated 确认工具与模式已生效；部分兼容网关只回 session.created，短暂兜底就绪
        if (t === "session.updated") this._readyResolve?.();
        else {
          const resolve = this._readyResolve;
          setTimeout(() => { if (!this.ready && !this.closed) resolve?.(); }, 120).unref?.();
        }
      }
      return;
    }

    if (t === "response.created") {
      this._activeRespId = String(ev.response?.id || "active");
      this._respCreating = false;
      return;
    }

    if (t === "response.audio.delta" || t === "response.output_audio.delta") {
      const rid = String(ev.response_id || this._activeRespId || "");
      if (!this.voiceOut || (rid && this._suppressedRespIds.has(rid))) return;
      const frame = playbackFrame(ev.delta);
      if (frame) this.onEvent("audio", { ...frame, unitIndex: ++this._chunkSeq });
      return;
    }

    if (t === "response.audio_transcript.delta" || t === "response.text.delta" || t === "response.output_text.delta") {
      const rid = String(ev.response_id || this._activeRespId || "");
      if (rid && this._suppressedRespIds.has(rid)) return;
      const delta = String(ev.delta || "");
      if (delta) this.onEvent("speech_text", { text: delta });
      return;
    }

    if (t === "response.function_call_arguments.done") {
      const name = String(ev.name || "");
      const callId = String(ev.call_id || "");
      if (!callId || this._calls.has(callId) || this.closed || !this.ready) return;
      this._calls.add(callId);
      if (!FRONT_TOOL_NAMES.has(name)) {
        this.onEvent("session_error", { message: `已拦截未授权实时语音工具：${name}` });
        if (callId) {
          this._sendJson({
            type: "conversation.item.create",
            item: { type: "function_call_output", call_id: callId, output: JSON.stringify({ status: "rejected", reason: "unauthorized_tool" }) },
          });
        }
        return;
      }
      let args = {};
      try {
        args = ev.arguments ? JSON.parse(String(ev.arguments)) : {};
      } catch {
        args = {};
      }
      Promise.resolve(this.onToolCall({ name, arguments: args }))
        .then((res) => {
          if (this.closed) return;
          if (callId) {
            this._sendJson({
              type: "conversation.item.create",
              item: { type: "function_call_output", call_id: callId, output: JSON.stringify(res || { status: "ok" }) },
            });
            this._requestResponseCreate();
          }
        })
        .catch(() => {});
      return;
    }

    if (t === "response.done") {
      this._activeRespId = "";
      this._respCreating = false;
      this.onEvent("turn_end", {});
      if (this._pendingResponseCreate) {
        this._pendingResponseCreate = false;
        this._requestResponseCreate();
      }
      return;
    }

    if (t === "error") {
      if (this._respCreating && !this._activeRespId) this._respCreating = false;
      const msg = String(ev.error?.message || ev.message || "实时语音服务返回错误");
      if (/no ongoing response to cancel|response_cancel_not_active/i.test(msg)) return;
      this.onEvent("session_error", { message: msg.slice(0, 120) });
    }
  }

  pushPcm16(buf) {
    if (!this.ready || this.closed || !buf || !buf.length) return;
    if (buf.length % 2) return;
    const pcm = this._inputRateState ? resample(buf, this._inputRateState) : buf;
    this._sendJson({ type: "input_audio_buffer.append", audio: pcm.toString("base64") });
  }

  interruptPlayback(reason = "barge_in", droppedSec = 0) {
    if (this._activeRespId) this._suppressedRespIds.add(this._activeRespId);
    this._pendingResponseCreate = false;
    if (!this.stepAudio || this._activeRespId || this._respCreating) {
      this._sendJson({ type: "response.cancel" });
    }
    return { reason, droppedSec: Number(droppedSec) || 0 };
  }

  async sendStandaloneEvent(content, tag = "") {
    if (!this.ready || this.closed) return { ok: false };
    const text = `[系统事件${tag ? ":" + tag : ""}] ${String(content || "").trim()}`;
    this._sendJson({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    });
    if (this.voiceOut) this._requestResponseCreate();
    return { ok: true };
  }

  close() {
    this.closed = true;
    this.ready = false;
    try {
      this.ws?.close?.();
    } catch {}
    this.ws = null;
  }
}

module.exports = {
  OpenAIRealtimeClient,
  DEFAULT_OPENAI_RT_URL,
  DEFAULT_OPENAI_RT_MODEL,
  DEFAULT_QWEN_RT_URL,
  DEFAULT_QWEN_RT_MODEL,
  buildRealtimeWsUrl,
  isLocalWsUrl,
};
