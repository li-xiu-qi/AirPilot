const { randomUUID } = require("node:crypto");
const { RtWebSocket } = require("./rt-ws");
const { control } = require("./core");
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

const LIVE_INSTRUCTIONS = [
  "你是 AirPilot 的语音前台，用简短中文对话。只有明确的电脑操作、看屏、改口和任务控制请求才委派给客户端。",
  "闲聊、问题解释、操作示例和含糊指代不派发。缺少目标时询问用户。用户打断时立即停嘴。",
  "可简短承接，但收到后台核验结果之前不能声称完成。需要确认时只提醒用户在电脑上亲自处理，不能代为批准。",
].join("\n");

// 委派也可能来自普通问答。只把有明确操作和目标的用户原话送给执行器。
function isDesktopRequest(text) {
  if (!text || text.length > 300 || /[?？]|(?:吗|什么|如何|怎么|为什么|举例|假如|如果|不要|别再|不用|无需|别点|先别|取消|算了|暂停|等一下)/.test(text)) return false;
  const task = text.replace(/^(?:不对|改成|我是说|请你|请|麻烦你|帮我|给我|现在|再|[，,\s])+/u, "");
  if (/^(?:打开|点击|删除|发送|关闭)(?:这个|它|那个|一下|一下这个)[。！!]*$/.test(task)) return false;
  return /^(?:打开|启动|运行|关闭|切换到?|查找|查一下|搜索|输入|填写|点击|点开|选择|选中|复制|粘贴|移动|拖动|保存|新建|创建|删除|发送|整理|修改|更改|调整|设置|查看|看看|看一下|读出|总结|截取|访问|下载|播放|进入|返回|滚动|翻到|定位|安装|卸载|导出|导入|找到|写入|重命名|双击|右击|按下|扫描|检查|识别|分析|对比|提取|浏览|切到|关掉|关上|点一下|在.{1,25}(?:中|上|里)|(?:把|将).{1,30}(?:改为|改成|移到|复制到|保存到|发给))[^\s，。！？,.!]+/.test(task)
    || /^(?:看屏|截屏|截图|刷新页面|向[上下]滚动|返回桌面|显示桌面)[。！!]*$/.test(task)
    || /^(?:(?:please|can you) )?(?:open|close|click|type|search|launch|switch to|scroll|show me)\s+\S/i.test(task);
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
    this.ids = new Set();
    this.lastOffset = -1;
    this.consumed = -1;
    this.taskId = null;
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
        clearTimeout(this.timer);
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
          instructions: LIVE_INSTRUCTIONS +
            (this.voiceOut ? "" : "保持静音，仅委派任务。"),
          audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
          delegation: { type: "client" },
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
    } else if (ev.type === "session.input_transcript.delta") {
      this.receiveTranscript(ev);
    } else if (ev.type === "session.delegation.created") {
      this.receiveDelegation(ev);
    }
  }

  // 委派只有音频时间戳，不携带任务文本。只消费当前用户语段一次。
  receiveDelegation({ delegation, offset_ms: offset }) {
    const id = delegation?.id;
    if (delegation?.target !== "client" || typeof id !== "string" || !id ||
        !Number.isFinite(offset) || offset <= this.lastOffset || this.ids.has(id)) return;
    this.ids.add(id);
    this.lastOffset = offset;
    this.pending = { id, offset };
    this.schedule();
  }

  receiveTranscript({ start_ms: start, end_ms: end, delta }) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start ||
        typeof delta !== "string" || !delta || start < this.consumed || end <= this.consumed) return;
    if (this.turn && start - this.turn.end > 850) this.turn = null;
    // 同一短停顿内的改口或急停优先于先前尚未派出的目标。
    if (this.turn && /^(?:不对[，,]|我是说|停停|别点了|急停)/.test(delta.trim())) this.turn = null;
    const turn = this.turn ??= { start, end, text: "" };
    if (start < turn.start || end < turn.end) return;
    turn.end = end;
    turn.text = (turn.text + delta).slice(0, 301);
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    // 转录和委派可乱序到达。等待短暂静默，避免把一个词或半句话当成完整命令。
    const delay = this.pending && !this.turn ? 1200 : 350;
    this.timer = setTimeout(() => this.flush().catch(() => {
      if (!this.closed) this.onEvent("session_error", { message: "语音任务交接失败" });
    }), delay);
    this.timer.unref?.();
  }

  async flush() {
    if (!this.ready || this.closed) return;
    const turn = this.turn;
    const pending = this.pending;
    const text = turn?.text.trim() || "";
    const compact = text.replace(/[，,。！!\s]/g, "");
    const intent = control(text) || (/(?:停{2,}|别点了|急停|取消任务|停下来|停下|别动了|算了)$/.test(compact)
      || /(?:^|[，,。！!\s])(?:停|停止|取消)[。！!]*$/.test(text) ? "cancel" : "");
    const matched = pending && turn && turn.start <= pending.offset &&
      turn.end <= pending.offset + 350 && pending.offset - turn.end <= 3000;
    if (!pending && intent !== "cancel" && intent !== "pause") return;
    this.pending = null;
    if (turn && ((pending && turn.start <= pending.offset) || intent === "cancel" || intent === "pause")) {
      this.consumed = turn.end;
      this.turn = null;
    }
    const id = matched ? pending.id : null;
    if (intent === "cancel") {
      this.taskId = null;
      const result = await this.onToolCall({ name: "stop_task", arguments: {} });
      this.report(id, result?.message || "已请求停止。");
    } else if (intent === "pause" || (matched && intent === "resume")) {
      this.onEvent("voice_control", { intent });
      if (id) this.report(id, "已将控制请求交给客户端。", true);
    } else if (matched && isDesktopRequest(text)) {
      this.taskId = id;
      const result = await this.onToolCall({ name: "dispatch_task", arguments: { task: text } });
      if (this.taskId === id) this.report(id, result?.message || "未确认受理状态。", result?.status === "accepted");
    } else if (pending) {
      this.report(pending.id, "没有执行操作。如用户需要操作电脑，请让用户说完整的操作与目标。");
    }
  }

  report(id, content, silent = false) {
    return this.send(this.voiceOut && !silent ? "session.commentary.append" : "session.thinking.append",
      { delegation_id: id, content: String(content).slice(0, 220) });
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
    return { ok: this.report(this.taskId, text) };
  }

  close() {
    if (this.closed) return;
    clearTimeout(this.timer);
    if (this.ready) this.send("session.close");
    this.closed = true;
    this.ready = false;
    this.ws?.close();
  }
}

module.exports = { GPTLiveClient };
