// 实时语音前台纯 Node 子进程入口。
// 通过 Node IPC（serialization: "advanced"）与 Electron 主进程交换控制帧、工具结果与 PCM 音频。
// 密钥只经 IPC 消息进入内存，不写入 argv、不打印、不落盘；父进程断开时立即关闭连接并退出。
const { O5FrontClient } = require("./o5-front");
const { GPTLiveClient } = require("./gpt-live-front");
const { OpenAIRealtimeClient } = require("./openai-rt-front");

let client = null;
let closing = false;
let toolSeq = 0;
const toolWaiters = new Map();

function sendToParent(msg) {
  if (closing || !process.send || !process.connected) return;
  try {
    process.send(msg, () => {});
  } catch {}
}

function shutdown(code = 0, closeDelayMs = 0) {
  if (closing) return;
  closing = true;
  try {
    client?.close();
  } catch {}
  const exit = () => process.exit(code);
  if (closeDelayMs > 0) setTimeout(exit, closeDelayMs);
  else exit();
}

process.on("disconnect", () => shutdown(0, 300));
process.on("SIGTERM", () => shutdown(0, 0));
process.on("SIGINT", () => shutdown(0, 0));

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "tool_result") {
    const w = toolWaiters.get(msg.callId);
    if (w) {
      toolWaiters.delete(msg.callId);
      clearTimeout(w.timer);
      w.resolve(msg.result || { status: "ok" });
    }
    return;
  }
  if (msg.cmd === "start") {
    if (client) return;
    const ClientCtor = msg.protocol === "gpt_live" ? GPTLiveClient : msg.protocol === "openai_realtime" ? OpenAIRealtimeClient : O5FrontClient;
    client = new ClientCtor({
      localBackend: msg.protocol === "fc_backend",
      apiKey: msg.apiKey,
      model: msg.model,
      realtimeUrl: msg.realtimeUrl,
      url: msg.url, // 测试可指定本地 ws:// 地址
      voiceOut: msg.voiceOut !== false,
      maxRetries: msg.maxRetries,
      retryScale: msg.retryScale,
      randomJitterMs: msg.randomJitterMs,
      onEvent: (type, fields) => {
        if (type === "log") {
          // 只转发精简事件名与无敏感字段，不带音频或密钥
          sendToParent({ type: "log", event: fields.rec?.event || "" });
          return;
        }
        sendToParent({ type: "event", event: type, fields });
      },
      onToolCall: (call) =>
        new Promise((resolve) => {
          const callId = `tc_${++toolSeq}`;
          const timer = setTimeout(() => {
            toolWaiters.delete(callId);
            resolve({ status: "timeout", message: "后台处理超时，请稍后再试" });
          }, 25000);
          timer.unref?.();
          toolWaiters.set(callId, { resolve, timer });
          sendToParent({ type: "tool_call", callId, name: call.name, arguments: call.arguments });
        }),
    });
    try {
      await client.connect();
      sendToParent({ type: "connected", model: client.model });
    } catch (e) {
      if (!closing) {
        sendToParent({
          type: "connect_failed",
          busy: !!e.busy,
          code: e.code || "",
          message: String(e.message || e).slice(0, 160),
        });
      }
    }
    return;
  }
  if (!client) return;
  try {
    if (msg.cmd === "audio") {
      if (msg.buf) {
        const b = Buffer.isBuffer(msg.buf) ? msg.buf : Buffer.from(msg.buf.buffer || msg.buf, msg.buf.byteOffset || 0, msg.buf.byteLength || 0);
        client.pushPcm16(b);
      }
    } else if (msg.cmd === "interrupt") {
      const r = client.interruptPlayback(msg.reason || "barge_in", msg.droppedSec);
      sendToParent({ type: "interrupt_done", reqId: msg.reqId, droppedSec: r.droppedSec });
    } else if (msg.cmd === "confirm_card") {
      client.setConfirm?.(msg.id);
    } else if (msg.cmd === "standalone") {
      const r = await client.sendStandaloneEvent(msg.content, msg.tag || "");
      if (msg.reqId) sendToParent({ type: "standalone_result", reqId: msg.reqId, result: r });
    } else if (msg.cmd === "close") {
      sendToParent({ type: "closing_ack" });
      shutdown(0, 450); // 给 session.close 与 close 帧留出短发送窗口后立即退出，确保不残留
    }
  } catch (e) {
    sendToParent({ type: "child_error", message: String(e?.message || e).slice(0, 160) });
  }
}

process.on("message", (msg) => {
  handleMessage(msg);
});
