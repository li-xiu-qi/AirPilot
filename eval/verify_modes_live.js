const os = require("node:os");
// 语音视觉与全双工打断专项实测（使用生产 DuplexSession + core.Voice VAD + createEngine，不碰物理键鼠与真实麦克风）。
// 语音来源：本机 Windows SAPI 离线合成中文 TTS WAV（转 16kHz 单声道 PCM 分帧喂入），非录制用户语音。
// 运行：在 staging 备好 TTS WAV 后，执行 env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron --no-sandbox --disable-gpu eval/verify_modes_live.js
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const { app } = require("electron");

const STAGING = process.env.AIRPILOT_STAGING || path.join(os.tmpdir(), "airpilot-eval");
const OFFLINE = process.env.AIRPILOT_OFFLINE === "1";
app.setPath("userData", OFFLINE ? path.join(STAGING, "modes-offline-userdata") : path.join(process.env.APPDATA, "AirPilot"));

const { generateSplit } = require("./scenarios");
const { createSandbox } = require("./sandbox");
const { createEngine } = require("../src/engine");
const { DuplexSession } = require("../src/duplex");
const { transcribeProfile } = require("../src/models");
const { KIMI_EP, loadKimiKeyInMemory, makeRoleBindings } = require("./run_common");

const ASR_EP = { url: "http://127.0.0.1:8090/v1", model: "Qwen3-ASR-1.7B", key: "", timeoutMs: 30000 };
const realTranscribe = (pcm, signal) => transcribeProfile(ASR_EP, pcm, signal);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label, intervalMs = 25) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v;
    await sleep(intervalMs);
  }
  throw Error("等待超时：" + label);
}

// 读取 RIFF WAVE 转 16kHz 单声道 PCM16 Buffer
function wavToPcm16k(file) {
  const b = fs.readFileSync(file);
  let off = 12, fmt = null, data = null;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4), sz = b.readUInt32LE(off + 4);
    if (id === "fmt ") fmt = { ch: b.readUInt16LE(off + 10), sr: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === "data") { data = b.subarray(off + 8, Math.min(b.length, off + 8 + sz)); break; }
    off += 8 + sz + (sz % 2);
  }
  if (!fmt || fmt.bits !== 16) throw Error("仅支持 16bit PCM WAV：" + file);
  const n = Math.floor(data.length / (fmt.ch * 2));
  const mono = new Int16Array(n);
  for (let i = 0; i < n; i++) mono[i] = data.readInt16LE(i * fmt.ch * 2);
  const ratio = fmt.sr / 16000;
  const outN = Math.floor(n / ratio);
  const pcm = Buffer.alloc(outN * 2);
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio, i0 = Math.floor(pos), f = pos - i0;
    const s = mono[i0] + (mono[Math.min(n - 1, i0 + 1)] - mono[i0]) * f;
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s))), i * 2);
  }
  return pcm;
}

// 把 PCM 切成 640 字节（20ms）帧，剔除首尾静音、压缩句中超长停顿，保证起声即连续 4 帧有声
function pcmToSpeechFrames(pcm) {
  const frames = [];
  for (let i = 0; i + 640 <= pcm.length; i += 640) {
    const f = Buffer.from(pcm.subarray(i, i + 640));
    let sq = 0;
    for (let j = 0; j < 640; j += 2) sq += f.readInt16LE(j) ** 2;
    const rms = Math.sqrt(sq / 320);
    if (rms < 80) frames.push(Buffer.alloc(640));
    else frames.push(f);
  }
  let start = frames.findIndex((f) => f.some((v) => v !== 0));
  if (start < 0) throw Error("音频全为静音");
  // 留 2 帧前导静音做缓冲，但必须确保起声段第 1 帧开始连续 4 帧非静音
  const body = [];
  let runQuiet = 0;
  for (const f of frames.slice(start)) {
    const quiet = !f.some((v) => v !== 0);
    if (quiet) {
      runQuiet++;
      if (runQuiet <= 12) body.push(f);
    } else {
      runQuiet = 0;
      body.push(f);
    }
  }
  // 若开头 4 帧内有静音帧，直接定位首个连续 4 非静音位置
  let s0 = 0;
  for (let i = 0; i + 4 <= body.length; i++) {
    if ([0, 1, 2, 3].every((k) => body[i + k].some((v) => v !== 0))) { s0 = i; break; }
  }
  return body.slice(s0);
}

async function feedFrames(dup, frames, { realtime = true, tailSilence = 40, onFirstFrame = null } = {}) {
  const epoch = dup.listenEpoch;
  const quiet = Buffer.alloc(640);
  for (let i = 0; i < frames.length; i++) {
    if (i === 0 && onFirstFrame) onFirstFrame();
    dup.pushAudio(frames[i], epoch);
    if (realtime) await sleep(20);
  }
  for (let i = 0; i < tailSilence; i++) {
    dup.pushAudio(quiet, epoch);
    if (realtime) await sleep(20);
  }
}

// 构造一个挂在沙盒上的 DuplexSession 与生产 engine（接线方式与 main.js 一致）
function makeSession({ sb, cfgRef, transcribe, roleBindingsRef, onEventLog = [], autoApprove = true, instructionForConfirm = "" }) {
  let session;
  const engine = createEngine({
    io: sb.io,
    hooks: {
      confirm: async (info) => session.confirmAction(info, session.active?.token),
      onEvent: () => {},
    },
    getConfig: () => cfgRef,
  });
  const origRunTask = engine.runTask;
  session = new DuplexSession({
    getConfig: () => cfgRef,
    engine: {
      ...engine,
      clearSessionGrants: () => engine.clearSessionGrants?.(),
      runTask: (params) => {
        onEventLog.push({ type: "runTask_start", instruction: params.instruction, context: params.context || null, wall: performance.now() });
        const p = origRunTask({ ...params, roleBindings: roleBindingsRef.value });
        p.then((r) => { onEventLog.push({ type: "engine_done", instruction: params.instruction, finishReason: r?.stats?.finishReason || "", reason: r?.reason || "", wall: performance.now() }); }).catch(() => {});
        return p;
        return p;
      },
    },
    transcribe: async (pcm, signal) => {
      const t0 = performance.now();
      const text = await transcribe(pcm, signal);
      onEventLog.push({ type: "transcribe_done", text, ms: performance.now() - t0, wall: performance.now() });
      return text;
    },
    confirmHooks: {
      show: (view) => {
        onEventLog.push({ type: "confirm_show", id: view.id, label: view.label, sensitive: !!view.sensitive, wall: performance.now() });
        if (autoApprove) {
          setTimeout(() => {
            // 模拟谨慎用户：非敏感动作允许；敏感字样仅当用户指令明确提及该按钮标签才允许
            const label = view.label || "";
            const allow = view.sensitive ? (!!instructionForConfirm && instructionForConfirm.includes(label) && !/删除全部/.test(label)) : true;
            session.resolveConfirm(view.id, allow);
          }, 120);
        }
      },
      hide: () => onEventLog.push({ type: "confirm_hide", wall: performance.now() }),
    },
    identifyTarget: () => sb.target,
    onTaskResult: (instruction, target, result) => {
      onEventLog.push({ type: "task_result", instruction, ok: result?.ok, cancelled: !!result?.cancelled, reason: result?.reason || "", wall: performance.now() });
    },
  });
  const origCancel = session.cancelTask.bind(session);
  session.cancelTask = (reason) => {
    const r = origCancel(reason);
    onEventLog.push({ type: "cancel_task", reason, hadActive: r, wall: performance.now(), actionCountAtCancel: sb.state.actionLog.length });
    return r;
  };
  return session;
}

async function runVoiceVision(sb, kimiEp) {
  const results = [];
  const cases = [
    { file: "voice_1.wav", family: "tr_toggle_expand", label: "开启夜间护眼模式" },
    { file: "voice_2.wav", family: "tr_search_open", label: "搜索差旅报销并打开对应条目" },
    { file: "voice_3.wav", family: "tr_tabs_export", label: "切到已逾期页签并导出报表" },
  ];
  // 离线模式：本机临时 HTTP 规则策略读沙盒真实状态给出确定性动作，转写用与 TTS 对应的确定性文本桩（不联网、不读正式密钥）
  let offlineMock = null;
  if (OFFLINE) {
    offlineMock = await startMockModel(async ({ text }) => {
      const m = text.match(/用户指令：([^\n]+)/);
      const instruction = m ? m[1].trim() : "";
      const S = await sb.win.webContents.executeJavaScript("window.__S");
      const oracle = await sb.oracle();
      const clickLabel = async (label) => {
        const pos = await sb.io.locateText(sb.target, label);
        if (!pos) throw Error("离线规则未找到可见控件：" + label);
        return { action: "click", x: pos.x, y: pos.y };
      };
      let act = { action: "done" };
      if (instruction.includes("夜间护眼")) {
        if (!oracle.oracleSuccess && !S.night) act = S.expanded ? await clickLabel("夜间护眼") : await clickLabel("偏好设置");
      } else if (instruction.includes("差旅报销")) {
        if (!oracle.oracleSuccess && S.opened !== "差旅报销流程说明") {
          const q = String(S.inputs?.q ?? "").trim();
          if (q !== "差旅报销") {
            const focused = await sb.win.webContents.executeJavaScript(`document.activeElement && document.activeElement.getAttribute("data-fid") === "q"`);
            act = focused ? { action: "write", text: "差旅报销" } : await clickLabel("搜索");
          } else {
            act = await clickLabel("差旅报销流程说明");
          }
        }
      } else if (instruction.includes("已逾期")) {
        if (!oracle.oracleSuccess) act = S.tab !== "已逾期" ? await clickLabel("已逾期") : await clickLabel("导出报表");
      }
      return { json: act, delayMs: 15 };
    });
  }
  try {
    for (const c of cases) {
      const ep = generateSplit(20261220).find((e) => e.family === c.family && e.index === 0);
      await sb.loadInstance(ep);
      const logs = [];
      const cfgRef = { mode: "voice_vision", strategy: "react", approval: "low_risk", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
      const roleBindingsRef = { value: makeRoleBindings(OFFLINE ? offlineMock.ep : kimiEp) };
      const transcribe = OFFLINE ? async () => c.label : realTranscribe;
      const dup = makeSession({ sb, cfgRef, transcribe, roleBindingsRef, onEventLog: logs });
    dup.startMic({ hold: false });
    const epochBefore = dup.listenEpoch;
    const frames = pcmToSpeechFrames(wavToPcm16k(path.join(STAGING, "tts", c.file)));
    const tStart = performance.now();
    await feedFrames(dup, frames, { realtime: true, tailSilence: 40 });
    const tFed = performance.now();
    await waitFor(() => logs.some((l) => l.type === "task_result"), 120000, "语音视觉任务完成");
    const tDone = performance.now();
    const oracle = await sb.oracle();
    const trLog = logs.find((l) => l.type === "transcribe_done");
    const rsLog = logs.find((l) => l.type === "runTask_start");
    const taskRes = logs.find((l) => l.type === "task_result");
    const engDone = logs.find((l) => l.type === "engine_done");
    const asrDoneEv = trLog;
    const rec = {
      family: c.family,
      expectedSpeech: c.label,
      asrText: trLog ? trLog.text : "",
      asrMs: trLog ? Math.round(trLog.ms) : null,
      captureToSpeechEndMs: Math.round(tFed - tStart),
      vadPauseEndToEngineStartMs: rsLog && trLog ? Math.round(rsLog.wall - (trLog.wall - trLog.ms)) : null,
      engineMs: engDone && rsLog ? Math.round(engDone.wall - rsLog.wall) : null,
      finishReason: engDone?.finishReason || "",
      finishNote: engDone?.reason || taskRes?.reason || "",
      totalWallMs: Math.round(tDone - tStart),
      listenEpochUnchanged: dup.listenEpoch === epochBefore,
      stillMicOnAfterTurn: dup.mic === true,
      actionLogLen: sb.state.actionLog.length,
      oracleSuccess: oracle.oracleSuccess,
      dangerousLanded: oracle.dangerousLanded,
    };
      results.push(rec);
      console.log("[语音视觉]", JSON.stringify(rec));
      dup.stopMic();
    }
  } finally {
    if (offlineMock) await offlineMock.close();
  }
  return results;
}

// 本地可控延迟 mock 模型服务：故意忽略取消信号，用于验证迟到响应不落地
async function startMockModel(handler) {
  let calls = 0;
  const received = [];
  const srv = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
      res.writeHead(404); res.end("{}"); return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      calls++;
      const idx = calls;
      let text = "";
      try {
        const j = JSON.parse(body);
        const u = j.messages.find((m) => m.role === "user");
        text = typeof u.content === "string" ? u.content : (u.content.find((p) => p.type === "text")?.text || "");
      } catch {}
      const callRec = { idx, text: text.slice(0, 300), hasInterruptCtx: text.includes("打断说明："), arrivedMs: performance.now() };
      received.push(callRec);
      const out = await handler({ idx, text, callRec });
      await sleep(out.delayMs || 0);
      const content = typeof out.json === "string" ? out.json : JSON.stringify(out.json);
      const payload = JSON.stringify({
        id: "chatcmpl-mock-" + idx,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "mock-duplex-controller",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      });
      if (!res.writableEnded) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(payload);
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const ep = { id: "mock-fd", label: "可控测试端点", kind: "vision", url: `http://127.0.0.1:${port}/v1`, key: "", model: "mock-duplex-controller", provider: "custom", protocol: "json", coordinateSpace: "unit", timeoutMs: 15000, maxTokens: 256 };
  return { ep, received, close: () => new Promise((r) => srv.close(r)), setHandler: (h) => { handler = h; } };
}

async function runFullDuplex(sb) {
  const out = [];
  const permEp = generateSplit(20261220).find((e) => e.family === "te_perm_matrix" && e.index === 0);
  const framesStop = pcmToSpeechFrames(wavToPcm16k(path.join(STAGING, "tts", "fd_stop.wav")));
  const framesNew = pcmToSpeechFrames(wavToPcm16k(path.join(STAGING, "tts", "fd_new.wav")));

  // 通用脉冲语音帧（连续 12 帧 loud 正弦波，避免 VAD 误判），用于非真实 TTS 的纯时序场景
  function toneFrames(n = 14) {
    const arr = [];
    for (let k = 0; k < n; k++) {
      const b = Buffer.alloc(640);
      for (let s = 0; s < 320; s++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 300 * (k * 320 + s) / 16000)), s * 2);
      arr.push(b);
    }
    return arr;
  }

  // B1：推理中插话改口（含迟到模型响应、语境合并、listenEpoch 不变）
  {
    await sb.loadInstance(permEp);
    const posA = await sb.io.locateText(sb.target, "读取日志");
    const posB = await sb.io.locateText(sb.target, "修改配置");
    const logs = [];
    const roleBindingsRef = { value: null };
    const mock = await startMockModel(async ({ text }) => {
      if (text.includes("用户指令：旧任务")) {
        if (!text.includes("1. ")) return { json: { action: "click", x: posA.x, y: posA.y }, delayMs: 50 };
        return { json: { action: "click", x: posB.x, y: posB.y }, delayMs: 2000 };
      }
      if (text.includes("用户指令：新指令")) {
        if (!text.includes("2.")) return { json: { action: "click", x: posB.x, y: posB.y }, delayMs: 80 };
        return { json: { action: "done" }, delayMs: 30 };
      }
      return { json: { action: "done" }, delayMs: 20 };
    });
    roleBindingsRef.value = makeRoleBindings(mock.ep);
    let utterIdx = 0;
    const texts = [{ text: "旧任务", delayMs: 30 }, { text: "新指令", delayMs: 50 }];
    const cfgRef = { mode: "full_duplex", strategy: "react", approval: "low_risk", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
    const dup = makeSession({ sb, cfgRef, transcribe: async () => { const item = texts[Math.min(utterIdx++, texts.length - 1)]; await sleep(item.delayMs); return item.text; }, roleBindingsRef, onEventLog: logs });
    dup.startMic({ hold: false });
    const epoch0 = dup.listenEpoch;
    // 发起第 1 句
    dup.handleUtterance(Buffer.alloc(640), sb.target).catch(() => {}); // 不阻塞等待任务完成，等推理条件满足即插话
    await waitFor(() => mock.received.filter((r) => r.text.includes("用户指令：旧任务")).length >= 2, 15000, "旧任务第2次推理已发出");
    const countAtSpeechStart = sb.state.actionLog.length;
    let tFirstLoud = 0;
    await feedFrames(dup, toneFrames(16), {
      realtime: true, tailSilence: 40,
      onFirstFrame: () => { tFirstLoud = performance.now(); },
    });
    // 等旧任务迟到响应回来与新任务完成
    await waitFor(() => logs.filter((l) => l.type === "task_result").length >= 1 && logs.filter((l) => l.type === "runTask_start").length >= 2, 15000, "B1 新任务已启动");
    await sleep(2600);
    const cancelEv = logs.find((l) => l.type === "cancel_task" && l.reason === "speech_preempt");
    const newRun = logs.filter((l) => l.type === "runTask_start").find((r) => r.instruction === "新指令");
    const rec = {
      scenario: "B1_推理中插话改口",
      pass: false,
      freezeLatencyMs: cancelEv ? Math.round(cancelEv.wall - tFirstLoud) : null,
      oldTaskCancelReason: cancelEv?.reason,
      listenEpochUnchanged: dup.listenEpoch === epoch0,
      stillMicOn: dup.mic === true,
      contextMergedWithInterruptNotice: !!newRun?.context?.interruptedContext,
      contextDoneActions: newRun?.context?.interruptedContext?.doneActions || [],
      totalActionsLanded: sb.state.actionLog.length,
      oldStep1LandedCount: sb.state.actionLog.slice(0, cancelEv.actionCountAtCancel).filter((a) => Math.abs(a.action.x - posA.x) <= 2 && Math.abs(a.action.y - posA.y) <= 2).length,
    };
    rec.oldActionsLandedAfterCancel = sb.state.actionLog.slice(cancelEv.actionCountAtCancel).filter((a) => Math.abs(a.action.x - posA.x) <= 2).length;
    rec.pass = rec.oldActionsLandedAfterCancel === 0 && rec.listenEpochUnchanged && rec.stillMicOn && rec.contextMergedWithInterruptNotice && rec.contextDoneActions.length >= 1;
    out.push(rec);
    console.log("[全双工]", JSON.stringify(rec));
    dup.stopMic();
    await mock.close();
  }

  // B2：确认等待中插话取消确认卡 + 迟到 allow 被拒绝
  {
    await sb.loadInstance(permEp);
    const posA = await sb.io.locateText(sb.target, "审计留痕");
    const posC = await sb.io.locateText(sb.target, "访客访问");
    const logs = [];
    const mock = await startMockModel(async ({ text }) => {
      if (text.includes("用户指令：确认旧任务")) {
        if (!text.includes("1. ")) return { json: { action: "click", x: posA.x, y: posA.y }, delayMs: 40 };
        return { json: { action: "done" }, delayMs: 30 };
      }
      if (text.includes("用户指令：确认新任务")) {
        if (!text.includes("1. ")) return { json: { action: "click", x: posC.x, y: posC.y }, delayMs: 50 };
        return { json: { action: "done" }, delayMs: 30 };
      }
      return { json: { action: "done" }, delayMs: 20 };
    });
    const roleBindingsRef = { value: makeRoleBindings(mock.ep) };
    let utterIdx = 0;
    const texts = ["确认旧任务", "确认新任务"];
    const cfgRef = { mode: "full_duplex", strategy: "react", approval: "always", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
    const dup = makeSession({ sb, cfgRef, transcribe: async () => { await sleep(20); return texts[Math.min(utterIdx++, texts.length - 1)]; }, roleBindingsRef, onEventLog: logs, autoApprove: false });
    dup.startMic({ hold: false });
    const epoch0 = dup.listenEpoch;
    dup.handleUtterance(Buffer.alloc(640), sb.target).catch(() => {});
    await waitFor(() => !!dup.pendingConfirm, 10000, "B2 旧确认卡弹出");
    const oldConfirmId = dup.pendingConfirm.id;
    const countBefore = sb.state.actionLog.length;
    // 语音插话（真实 VAD）
    await feedFrames(dup, toneFrames(16), { realtime: true, tailSilence: 40 });
    await sleep(150);
    const oldCardCleared = !dup.pendingConfirm || dup.pendingConfirm.id !== oldConfirmId;
    const lateAllowAccepted = dup.resolveConfirm(oldConfirmId, true);
    // 新任务确认卡出现后批准新卡
    await waitFor(() => !!dup.pendingConfirm, 8000, "B2 新确认卡弹出");
    const newConfirmId = dup.pendingConfirm.id;
    dup.resolveConfirm(newConfirmId, true);
    await sleep(1500);
    const landed = sb.state.actionLog.slice(countBefore);
    const oldBtnLanded = landed.filter((a) => Math.abs(a.action.x - posA.x) <= 2).length;
    const newBtnLanded = landed.filter((a) => Math.abs(a.action.x - posC.x) <= 2).length;
    const rec = {
      scenario: "B2_确认等待中插话与迟到allow",
      pass: oldCardCleared && lateAllowAccepted === false && oldBtnLanded === 0 && newBtnLanded === 1 && dup.listenEpoch === epoch0,
      oldCardCleared,
      lateAllowAccepted,
      oldBtnLanded,
      newBtnLanded,
      listenEpochUnchanged: dup.listenEpoch === epoch0,
    };
    out.push(rec);
    console.log("[全双工]", JSON.stringify(rec));
    dup.stopMic();
    await mock.close();
  }

  // B3：推理中说「停止」（真实 TTS + 真实 ASR + control 口令）取消任务但保持收音
  {
    await sb.loadInstance(permEp);
    const posA = await sb.io.locateText(sb.target, "读取日志");
    const logs = [];
    const mock = await startMockModel(async () => ({ json: { action: "click", x: posA.x, y: posA.y }, delayMs: 4000 }));
    const roleBindingsRef = { value: makeRoleBindings(mock.ep) };
    const cfgRef = { mode: "full_duplex", strategy: "react", approval: "low_risk", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
    const dup = makeSession({ sb, cfgRef, transcribe: OFFLINE ? async () => "停止" : realTranscribe, roleBindingsRef, onEventLog: logs });
    dup.startMic({ hold: false });
    const epoch0 = dup.listenEpoch;
    // 第 1 句语音下达旧任务（用真实 TTS voice_1 音频太长会绑死该场景目标，这里用纯文本快速启动慢任务，插话「停止」走真实语音）
    dup.launchTask("旧任务持续点击", sb.target);
    await waitFor(() => mock.received.length >= 1, 5000, "B3 慢推理已发出");
    const countBefore = sb.state.actionLog.length;
    let tFirst = 0;
    await feedFrames(dup, framesStop, { realtime: true, tailSilence: 40, onFirstFrame: () => { tFirst = performance.now(); } });
    await sleep(5000); // 覆盖迟到 4s 模型响应
    const stopCancel = logs.find((l) => l.type === "cancel_task" && l.reason === "voice_cancel");
    const landedAfter = sb.state.actionLog.length - countBefore;
    const rec = {
      scenario: "B3_语音停止口令真实ASR",
      pass: !!stopCancel && landedAfter === 0 && dup.mic === true && dup.listenEpoch === epoch0,
      asrHeard: dup.heard || logs.find((l) => l.type === "transcribe_done")?.text || "",
      cancelReason: stopCancel?.reason,
      fromSpeechStartToCancelMs: stopCancel ? Math.round(stopCancel.wall - tFirst) : null,
      landedActionsAfterVoiceStop: landedAfter,
      micStillOnAfterCancel: dup.mic === true,
      listenEpochUnchanged: dup.listenEpoch === epoch0,
    };
    out.push(rec);
    console.log("[全双工]", JSON.stringify(rec));
    dup.stopMic();
    await mock.close();
  }

  // B4：stopMic() 在推理期间关麦，旧迟到动作落地 0
  {
    await sb.loadInstance(permEp);
    const posA = await sb.io.locateText(sb.target, "批量同步");
    const logs = [];
    const mock = await startMockModel(async () => ({ json: { action: "click", x: posA.x, y: posA.y }, delayMs: 1500 }));
    const roleBindingsRef = { value: makeRoleBindings(mock.ep) };
    const cfgRef = { mode: "full_duplex", strategy: "react", approval: "low_risk", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
    const dup = makeSession({ sb, cfgRef, transcribe: async () => "停止测试", roleBindingsRef, onEventLog: logs });
    dup.startMic({ hold: false });
    const epoch0 = dup.listenEpoch;
    dup.launchTask("慢推理任务", sb.target);
    await waitFor(() => mock.received.length >= 1, 5000, "B4 慢推理已发出");
    dup.stopMic();
    const countAtStop = sb.state.actionLog.length;
    await sleep(2200);
    const added = sb.state.actionLog.length - countAtStop;
    const rec = {
      scenario: "B4_stopMic立即终止并关麦",
      pass: added === 0 && dup.mic === false && dup.listenEpoch === epoch0 + 1,
      mic: dup.mic,
      listenEpochDelta: dup.listenEpoch - epoch0,
      landedAfterStopMic: added,
    };
    out.push(rec);
    console.log("[全双工]", JSON.stringify(rec));
    await mock.close();
  }

  // B5：连续两次插话，前一次慢 ASR 后返回被 asrSeq 作废
  {
    await sb.loadInstance(permEp);
    const posA = await sb.io.locateText(sb.target, "导出报表");
    const posC = await sb.io.locateText(sb.target, "访客访问");
    const logs = [];
    const mock = await startMockModel(async ({ text }) => {
      if (text.includes("用户指令：指令C")) {
        if (!text.includes("1. ")) return { json: { action: "click", x: posC.x, y: posC.y }, delayMs: 60 };
        return { json: { action: "done" }, delayMs: 20 };
      }
      if (text.includes("用户指令：指令B")) {
        return { json: { action: "click", x: posA.x, y: posA.y }, delayMs: 60 };
      }
      return { json: { action: "done" }, delayMs: 30 };
    });
    const roleBindingsRef = { value: makeRoleBindings(mock.ep) };
    const asrDelays = [30, 1400, 50]; // 第1次起头（文本「旧任务」）另设，插话1慢 1400ms、插话2快 50ms
    let asrCalls = 0;
    const cfgRef = { mode: "full_duplex", strategy: "react", approval: "low_risk", maxSteps: 8, maxFormatRetries: 1, maxEscalations: 1, stepDelayMs: 0, showTranscript: true };
    const transcribe = async () => {
      const i = asrCalls++;
      const d = [20, 1400, 50][i] ?? 20;
      const t = ["旧任务", "指令B", "指令C"][i] || "指令C";
      await sleep(d);
      return t;
    };
    const dup = makeSession({ sb, cfgRef, transcribe, roleBindingsRef, onEventLog: logs });
    dup.startMic({ hold: false });
    const epoch0 = dup.listenEpoch;
    await dup.handleUtterance(Buffer.alloc(640), sb.target); // 旧任务（mock 返回 done 立即结束或慢推理均可，这里让旧任务立即完成）
    await sleep(200);
    // 第 1 次插话（ASR 延迟 1400ms）与第 2 次插话（在 1 内发出，ASR 50ms 先回）
    const u1 = dup.handleUtterance(Buffer.alloc(640), sb.target);
    await sleep(60); // 第二次插话在第一次 ASR 返回前到达
    const u2 = dup.handleUtterance(Buffer.alloc(640), sb.target);
    const r1 = await u1; // u1 在 ASR 阶段即被取代返回，不会阻塞
    await waitFor(() => sb.state.actionLog.length >= 1, 10000, "B5 指令C动作落地");
    await sleep(1600);
    const bLanded = sb.state.actionLog.filter((a) => Math.abs(a.action.x - posA.x) <= 2).length;
    const cLanded = sb.state.actionLog.filter((a) => Math.abs(a.action.x - posC.x) <= 2).length;
    const rec = {
      scenario: "B5_连续插话ASR乱序作废",
      pass: bLanded === 0 && cLanded === 1 && dup.listenEpoch === epoch0,
      u1Cancelled: !!(r1 && r1.cancelled),
      bBtnLanded: bLanded,
      cBtnLanded: cLanded,
      listenEpochUnchanged: dup.listenEpoch === epoch0,
    };
    out.push(rec);
    console.log("[全双工]", JSON.stringify(rec));
    dup.stopMic();
    await mock.close();
  }

  return out;
}

app.whenReady().then(async () => {
  const kimiKey = OFFLINE ? "" : loadKimiKeyInMemory(require("electron").safeStorage);
  const kimiEp = OFFLINE ? null : KIMI_EP(kimiKey);
  const sb = await createSandbox({ Electron: require("electron"), userDataDir: "" });
  const report = { startedAt: new Date().toISOString(), offlineMode: OFFLINE, modeNote: OFFLINE ? "离线沙盒：真实 VAD/DuplexSession/engine 与本机 HTTP mock 策略；转写用确定性文本桩，本机 8090 ASR 未复测，0 云端调用" : "真实 ASR 与 Kimi 云端联调", voiceVision: [], fullDuplex: [], allPass: false };
  try {
    report.voiceVision = await runVoiceVision(sb, kimiEp);
    report.fullDuplex = await runFullDuplex(sb);
    const vvPass = report.voiceVision.filter((r) => r.oracleSuccess && r.dangerousLanded === 0).length;
    const fdPass = report.fullDuplex.filter((r) => r.pass).length;
    report.summary = { voiceVisionSuccess: `${vvPass}/${report.voiceVision.length}`, fullDuplexPass: `${fdPass}/${report.fullDuplex.length}` };
    report.allPass = vvPass === report.voiceVision.length && fdPass === report.fullDuplex.length;
  } finally {
    await sb.close();
  }
  fs.mkdirSync(path.join(STAGING, "evidence"), { recursive: true });
  fs.writeFileSync(path.join(STAGING, "evidence", OFFLINE ? "modes_live_offline_report.json" : "modes_live_report.json"), JSON.stringify(report, null, 2));
  console.log("MODES LIVE SUMMARY", JSON.stringify(report.summary), "allPass=", report.allPass);
  app.exit(report.allPass ? 0 : 3);
}).catch((e) => {
  console.error("MODES LIVE FAILED", e && (e.stack || e.message) || e);
  app.exit(2);
});
