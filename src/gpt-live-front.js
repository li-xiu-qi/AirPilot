const { randomUUID } = require("node:crypto");
const { RtWebSocket } = require("./rt-ws");
const { FRONT_TOOLS, DEFAULT_ROLE_PROMPT } = require("./o5-front");
const { isLocalWsUrl } = require("./openai-rt-front");

const LIVE_URL = "wss://api.openai.com/v1/live/sessions";

// 麦克风为 16 kHz。跨块保留上一个采样点和相位，按 3:2 插值到 Live 的 24 kHz。
function resample(pcm, state) {
  const out = Buffer.allocUnsafe(Math.ceil(pcm.length / 4 * 3) * 2);
  let pos = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    const prev = state.prev ?? sample;
    while (state.phase < 3) {
      out.writeInt16LE(Math.round(prev + (sample - prev) * state.phase / 3), pos);
      pos += 2;
      state.phase += 2;
    }
    state.phase -= 3;
    state.prev = sample;
  }
  return out.subarray(0, pos);
}

class GPTLiveClient {
  constructor(opts = {}) {
    this.url = opts.url || opts.realtimeUrl || LIVE_URL;
    this.model = opts.model || "gpt-live-1.2";
    this.apiKey = String(opts.apiKey || "").trim();
    this.voiceOut = opts.voiceOut !== false;
    this.onEvent = opts.onEvent || (() => {});
    this.onToolCall = opts.onToolCall;
    this.ready = false;
    this.closed = false;
    this.seq = 0;
    this.input = { phase: 0 };
    this.responses = new Map();
    this.calls = new Set();
  }

  send(type, fields = {}) {
    if (this.closed || !this.ws || (!this.ready && type !== "session.start")) return false;
    return this.ws.send(JSON.stringify({ type, event_id: randomUUID(), ...fields }));
  }

  async connect() {
    if (this.closed || this.ws) throw Error("不可重复启动 Live 会话");
    const url = new URL(this.url);
    if (url.protocol !== "wss:" && !isLocalWsUrl(this.url)) throw Error("Live 需要安全的 WebSocket 地址");
    if (!this.apiKey && !isLocalWsUrl(this.url)) throw Error("请填写 OpenAI API Key");
    const headers = this.apiKey ? { Authorization: "Bearer " + this.apiKey } : {};
    const ws = this.ws = new RtWebSocket(url.href, [], { headers, handshakeTimeout: 15000 });
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        clearTimeout(timer);
        if (err.statusCode === 429) err.busy = true;
        if (this.ready && !this.closed) this.onEvent("disconnected", {});
        this.ready = false;
        this.closed = true;
        ws.close();
        reject(err);
      };
      const timer = setTimeout(() => fail(Error("Live 会话启动超时")), 20000);
      ws.on("error", fail);
      ws.once("close", () => fail(Error("Live 连接已关闭")));
      ws.on("open", () => {
        const session = {
          model: this.model,
          instructions: DEFAULT_ROLE_PROMPT + "\n收到电脑操作、改口或停止要求时立即委派给后台处理。" +
            (this.voiceOut ? "" : "保持静音，仅委派任务。"),
          audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
          delegation: {
            type: "responses",
            responses: {
              model: "gpt-6-luna",
              instructions: DEFAULT_ROLE_PROMPT,
              tools: FRONT_TOOLS.map((tool) => ({ type: "function", ...tool.function, strict: false })),
            },
          },
        };
        if (!this.send("session.start", { session })) fail(Error("Live 初始化失败"));
      });
      ws.on("message", (data) => {
        if (this.closed) return;
        let ev;
        try { ev = JSON.parse(String(data)); } catch { return; }
        if (!ev?.type) return;
        if (ev.type === "session.started" && !this.ready) {
          clearTimeout(timer);
          this.ready = true;
          this.onEvent("status", { state: "ready" });
          resolve();
        } else if (ev.type === "session.error" || ev.type === "error") {
          const code = String(ev.error?.code || "session_error").slice(0, 48);
          if (!this.ready) fail(Error("Live: " + code));
          else this.onEvent("session_error", { message: "Live: " + code });
        } else if (ev.type === "session.closed") {
          fail(Error("Live 会话结束"));
        } else if (this.ready) {
          this.handle(ev);
        }
      });
    });
  }

  handle(ev) {
    if (ev.type === "session.output_audio.delta" && this.voiceOut && typeof ev.delta === "string") {
      const pcm = Buffer.from(ev.delta, "base64");
      if (!pcm.length || pcm.length % 2) return;
      const out = Buffer.allocUnsafe(pcm.length * 2);
      for (let i = 0; i < pcm.length; i += 2) out.writeFloatLE(pcm.readInt16LE(i) / 32768, i * 2);
      this.onEvent("audio", { audio: out.toString("base64"), durationSec: pcm.length / 48000, unitIndex: ++this.seq });
    } else if (ev.type === "session.output_transcript.delta" && this.voiceOut && ev.delta) {
      this.onEvent("speech_text", { text: ev.delta });
    } else if (ev.type === "session.output_transcript.done") {
      this.onEvent("turn_end", {});
    } else if (ev.type === "response.event" && ev.event) {
      this.handleResponse(ev.delegation_id, ev.event);
    }
  }

  handleResponse(id, event) {
    if (!id) return;
    if (event.type === "response.created" && event.response?.id) {
      this.responses.set(id, { responseId: event.response.id, items: [] });
      return;
    }
    const batch = this.responses.get(id);
    if (!batch || (event.response?.id && event.response.id !== batch.responseId)) return;
    if (event.type === "response.output_item.done" && event.item?.type === "function_call") {
      const item = event.item;
      if (!item.call_id || this.calls.has(item.call_id)) return;
      this.calls.add(item.call_id);
      batch.items.push(item);
    } else if (event.type === "response.completed") {
      this.responses.delete(id);
      if (batch.items.length) this.submit(batch.items).catch(() =>
        this.onEvent("session_error", { message: "Live 工具结果发送失败" }));
    } else if (["response.failed", "response.incomplete", "response.cancelled", "error"].includes(event.type)) {
      this.responses.delete(id);
      this.onEvent("session_error", { message: "Live 任务委派未完成" });
    }
  }

  async submit(items) {
    for (const item of items) {
      if (this.closed) return;
      let result = { status: "rejected" };
      try {
        const args = JSON.parse(item.arguments);
        const valid = item.name === "dispatch_task" ? typeof args?.task === "string" && args.task.trim()
          : item.name === "stop_task" && args && typeof args === "object" && !Array.isArray(args)
            && (args.reason === undefined || typeof args.reason === "string");
        if (valid) result = await this.onToolCall({ name: item.name, arguments: args });
      } catch {
        result = { status: "error" };
      }
      if (!this.send("response.item.create", {
        item: { type: "function_call_output", call_id: item.call_id, output: JSON.stringify(result) },
      })) return;
    }
    this.send("response.create");
  }

  pushPcm16(buf) {
    if (this.ready && buf?.length && !(buf.length % 2)) {
      this.send("session.input_audio.append", { audio: resample(buf, this.input).toString("base64") });
    }
  }

  interruptPlayback(reason = "barge_in", droppedSec = 0) {
    // 本地播放器清空队列，Live 持续监听插话，后台任务只经 stop_task 停止。
    return { reason, droppedSec: Number(droppedSec) || 0 };
  }

  async sendStandaloneEvent(content, tag = "") {
    const text = ("[系统事件 " + tag + "] " + content).slice(0, 220);
    const ok = this.send(this.voiceOut ? "session.commentary.append" : "session.thinking.append",
      { delegation_id: null, content: text });
    return { ok };
  }

  close() {
    if (this.closed) return;
    if (this.ready) this.send("session.close");
    this.closed = true;
    this.ready = false;
    this.ws?.close();
  }
}

module.exports = { GPTLiveClient };
