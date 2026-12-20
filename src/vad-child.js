// Silero VAD 纯 Node 工作子进程（Electron 下以 ELECTRON_RUN_AS_NODE=1 fork）。
// 只加载本地 onnxruntime-node 与本地 ONNX 模型，CPU 推理，不访问网络、不外发音频。
// 协议（父进程 -> 子进程）：{ cmd: "pcm", streamId, buf } | { cmd: "reset", streamId } | { cmd: "close" }
// 协议（子进程 -> 父进程）：{ type: "ready" } | { type: "frames", streamId, frames: [{ frameSeq, endSample, prob, rms }] } | { type: "init_error", message }
const path = require("node:path");
const fs = require("node:fs");

const SAMPLE_RATE = 16000;
const WINDOW = 512; // 32ms @16kHz
const CONTEXT = 64; // Silero v6 要求前拼上一窗口末尾 64 采样
const FRAME_BYTES = WINDOW * 2;

let ort = null;
try {
  const ortModule = process.env.AIRPILOT_ORT_MODULE || "onnxruntime-node";
  ort = require(ortModule);
} catch (e) {
  process.send?.({ type: "init_error", message: "onnxruntime-node 加载失败：" + String(e.message || e).slice(0, 160) });
  process.exit(1);
}

function resolveUnpacked(p) {
  const unpacked = p.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
  return unpacked !== p && fs.existsSync(unpacked) ? unpacked : p;
}

const modelPath = resolveUnpacked(process.env.AIRPILOT_VAD_MODEL || path.join(__dirname, "..", "vendor", "silero_vad.onnx"));
if (!fs.existsSync(modelPath)) {
  process.send?.({ type: "init_error", message: "缺少 Silero VAD 模型文件" });
  process.exit(1);
}

let session = null;
const srTensorData = BigInt64Array.from([BigInt(SAMPLE_RATE)]);
let state = new Float32Array(2 * 1 * 128);
let context = new Float32Array(CONTEXT);
let leftover = Buffer.alloc(0);
let frameSeq = 0;

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.cmd === "close") {
    process.exit(0);
    return;
  }
  if (msg.cmd === "reset") {
    state = new Float32Array(2 * 1 * 128);
    context = new Float32Array(CONTEXT);
    leftover = Buffer.alloc(0);
    frameSeq = 0;
    process.send?.({ type: "reset_done", streamId: msg.streamId });
    return;
  }
  if (msg.cmd !== "pcm" || !msg.buf) return;
  const u8 = Buffer.isBuffer(msg.buf)
    ? msg.buf
    : Buffer.from(msg.buf.buffer || msg.buf, msg.buf.byteOffset || 0, msg.buf.byteLength ?? msg.buf.length);
  const joined = leftover.length ? Buffer.concat([leftover, u8]) : u8;
  const streamId = msg.streamId;
  const out = [];
  let off = 0;
  while (off + FRAME_BYTES <= joined.length) {
    const frameBuf = joined.subarray(off, off + FRAME_BYTES);
    off += FRAME_BYTES;
    const samples = new Float32Array(WINDOW);
    let sumSq = 0;
    for (let i = 0; i < WINDOW; i++) {
      const s = frameBuf.readInt16LE(i * 2) / 32768;
      samples[i] = s;
      sumSq += s * s;
    }
    const input = new Float32Array(CONTEXT + WINDOW);
    input.set(context, 0);
    input.set(samples, CONTEXT);
    context = samples.slice(WINDOW - CONTEXT);
    const feeds = {
      input: new ort.Tensor("float32", input, [1, CONTEXT + WINDOW]),
      state: new ort.Tensor("float32", state, [2, 1, 128]),
      sr: new ort.Tensor("int64", srTensorData, []),
    };
    const res = await session.run(feeds);
    const probName = session.outputNames[0];
    const stateName = session.outputNames.includes("stateN") ? "stateN" : session.outputNames[1];
    const prob = Number(res[probName].data[0]);
    state = Float32Array.from(res[stateName].data);
    frameSeq++;
    out.push({ frameSeq, endSample: frameSeq * WINDOW, prob, rms: Math.sqrt(sumSq / WINDOW) });
  }
  leftover = joined.subarray(off);
  if (out.length) process.send?.({ type: "frames", streamId, frames: out });
}

let chain = Promise.resolve();
process.on("message", (msg) => {
  chain = chain.then(() => handleMessage(msg)).catch((e) => {
    process.send?.({ type: "runtime_error", message: String(e?.message || e).slice(0, 160) });
  });
});
process.on("disconnect", () => process.exit(0));

ort.InferenceSession.create(modelPath, {
  executionProviders: ["cpu"],
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
})
  .then((s) => {
    session = s;
    process.send?.({ type: "ready" });
  })
  .catch((e) => {
    process.send?.({ type: "init_error", message: String(e?.message || e).slice(0, 160) });
    process.exit(1);
  });
