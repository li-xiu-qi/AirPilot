// 本地离线 ASR + Silero VAD 插话停声/改口/停声口令/执行入口 真 Electron 离屏端到端验收。
// 通过 --selftest --control-port=0 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream 运行：
//   AIRPILOT_SMOKE_RUNNER=eval/verify_offline_voice_barge.js \
//   AIRPILOT_OFFLINE_ASR_URL=http://127.0.0.1:18090/v1 \
//   AIRPILOT_SAMPLE_DIR=<存放 11.pcm/13.pcm/44.pcm/reply_long.wav 的目录> \
//   electron . --selftest --control-port=0 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream
// 隔离独立 AIRPILOT_USER_DATA；桌面 IO 全部 mock，不碰物理键鼠、真实前台窗口或正式 settings.json。
// ASR 走真实本地离线 HTTP 服务（MiniCPM-o-4.5），VAD 走真实 vad-child ONNX 子进程，播报走真实 Web Audio RtPlayer。
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  { nativeImage } = require("electron"),
  { execFile } = require("node:child_process"),
  { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const norm = (s) => String(s || "").replace(/[\s，。！、,.!？?“”"']/g, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function speechOnsetMs(pcm, sampleRate = 16000) {
  const frame = Math.round(sampleRate * 0.02) * 2;
  const rmsList = [];
  for (let off = 0; off + frame <= pcm.length; off += frame) {
    let sum = 0;
    for (let i = off; i < off + frame; i += 2) {
      const v = pcm.readInt16LE(i) / 32768;
      sum += v * v;
    }
    rmsList.push(Math.sqrt(sum / (frame / 2)));
  }
  const peak = Math.max(...rmsList, 1e-6);
  const idx = rmsList.findIndex((r) => r > peak * 0.15);
  return Math.max(0, (idx < 0 ? 0 : idx) * 20);
}

function extractUserText(body) {
  const parts = [];
  for (const m of body.messages || []) {
    if (m.role !== "user") continue;
    if (typeof m.content === "string") parts.push(m.content);
    else if (Array.isArray(m.content))
      for (const p of m.content) if (p && p.type === "text" && p.text) parts.push(String(p.text));
  }
  return parts.join("\n");
}

module.exports = async ({
  bar,
  session,
  getCfg,
  setCfg,
  normalizeSettings,
  wait,
  app,
  desktop,
  signalImage,
  control,
  vadService,
}) => {
  assert.equal(control?.enabled, true, "控制模式必须已开启");
  const srv = control.server();
  assert(srv && srv.server.listening, "控制服务器必须已启动");
  const base = srv.url;
  const token = srv.token;
  const userData = app.getPath("userData");
  const js = (code) => bar.webContents.executeJavaScript(code, true);

  const asrUrl = process.env.AIRPILOT_OFFLINE_ASR_URL || "http://127.0.0.1:18090/v1";
  const sampleDir = process.env.AIRPILOT_SAMPLE_DIR || path.join(__dirname, "samples");
  const pcm = (name) => fs.readFileSync(path.join(sampleDir, name + ".pcm"));
  const replyWavB64 = fs.readFileSync(path.join(sampleDir, "reply_long.wav")).toString("base64");

  async function httpCall(method, route, body) {
    const r = await fetch(base + route, {
      method,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  }
  const mustPost = async (route, body) => {
    const r = await httpCall("POST", route, body);
    assert.equal(r.status, 200, `${route} 应 200，实际 ${r.status}: ${r.text.slice(0, 300)}`);
    assert.equal(r.json?.ok, true, `${route} ok!=true: ${r.text.slice(0, 300)}`);
    return r.json;
  };
  const getStatus = async () => {
    const r = await httpCall("GET", "/status");
    assert.equal(r.status, 200);
    return r.json;
  };

  // 0. 前置检查：离线 ASR 服务健康、VAD 可用、隔离 userData
  const asrHealthUrl = new URL(asrUrl);
  asrHealthUrl.pathname = asrHealthUrl.pathname.replace(/\/v1\/?$/, "") + "/health";
  const hResp = await fetch(asrHealthUrl.toString());
  assert.equal(hResp.status, 200, `离线 ASR 服务未就绪：${asrHealthUrl}`);
  assert(!String(userData).includes("airpilot-skydive"), "userData 绝不能指向正在录制的目录");

  // 模拟目标窗口与桌面 IO
  const win = { h: 901, pid: 42, label: "Browser", title: "Demo" };
  const ops = [];
  Object.assign(desktop, {
    active: () => win.h,
    identify: () => win,
    check: (t) => {
      if (!t || t.h !== win.h) throw Error("操作目标发生变化");
    },
    focus: () => {},
    apply: (t, a) => { ops.push({ ...a }); },
    field: async () => "edit:demo",
    pointer: () => ({ x: 0, y: 0 }),
    busy: () => false,
    releaseAllInput: () => {},
    releaseHeld: () => {},
  });
  signalImage(nativeImage.createFromBuffer(Buffer.alloc(64 * 64 * 4, 180), { width: 64, height: 64 }));

  // 本机模拟视觉模型服务（OpenAI 兼容 JSON 协议，零外部网络调用）
  let responder = () => ({ action: "done" });
  const policyTexts = [];
  const modelServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "vl-offline" }] }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const userText = extractUserText(body);
        policyTexts.push(userText);
        const out = { ...responder(userText, body) };
        const delayMs = out.__delayMs || 0;
        delete out.__delayMs;
        const payload = {
          model: "vl-offline",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(out) } }],
        };
        if (delayMs) setTimeout(() => { if (!res.writableEnded) res.end(JSON.stringify(payload)); }, delayMs);
        else res.end(JSON.stringify(payload));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => modelServer.listen(0, "127.0.0.1", r));
  const localBase = `http://127.0.0.1:${modelServer.address().port}/v1`;

  const t0 = Date.now();
  const mark = (s) => console.log(`[offline-barge ${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  const report = { asrUrl, scenarios: {} };

  try {
    const baseCfg = getCfg();
    setCfg(
      normalizeSettings({
        ...baseCfg,
        mode: "full_duplex",
        strategy: "react",
        approval: "low_risk",
        takeMouse: false,
        showTranscript: true,
        roles: {
          ...baseCfg.roles,
          policy: "local-vision",
          asr: "local-asr",
        },
        profiles: {
          ...baseCfg.profiles,
          "local-vision": {
            ...baseCfg.profiles["local-vision"],
            url: localBase,
            model: "vl-offline",
            protocol: "json",
            coordinateSpace: "unit",
            timeoutMs: 20000,
          },
          "local-asr": {
            ...baseCfg.profiles["local-asr"],
            url: asrUrl,
            model: "minicpm-o45-local-asr",
            timeoutMs: 30000,
          },
        },
      })
    );
    assert.equal(getCfg().roles.asr, "local-asr");
    assert.equal(getCfg().profiles["local-asr"].url, asrUrl);

    // 开麦（假麦设备避免碰物理麦克风）
    const micStart = await mustPost("/mic", { action: "start" });
    assert.equal(micStart.mic, true, "HTTP /mic start 必须开麦");
    await sleep(400);

    // ---------- 场景 1：离线 ASR + 字幕/DOM 与口令逐字一致 + 动作落地 ----------
    mark("场景1 离线 ASR 转写与字幕一致性");
    responder = (text, body) => {
      const callCount = policyTexts.filter((t) => t.includes("红屋顶的小屋")).length;
      return callCount <= 1 ? { action: "click", x: 300, y: 400 } : { action: "done", message: "完成" };
    };
    const pcm11 = pcm("11");
    const s1Start = Date.now();
    await mustPost("/audio", { pcmBase64: pcm11.toString("base64"), tailSilenceMs: 1000, wait: true });
    const s1FedMs = Date.now() - s1Start;
    let st = await getStatus();
    const tHeardStart = Date.now();
    while (Date.now() - tHeardStart < 15000) {
      st = await getStatus();
      if (norm(st.heard).includes("红屋顶的小屋") && !st.activeTaskId && st.lastTask && !st.lastTask.running) break;
      await sleep(80);
    }
    const s1End = Date.now();
    const domHeard = await js("document.getElementById('heard')?.textContent || ''");
    assert.equal(norm(st.heard), "先画一座红屋顶的小屋", `session/heard 字幕与口令不一致：${st.heard}`);
    assert.equal(norm(domHeard), "先画一座红屋顶的小屋", `DOM #heard 与口令不一致：${domHeard}`);
    assert(policyTexts.some((t) => t.includes("先画一座红屋顶的小屋")), "视觉策略模型收到的用户指令必须是离线 ASR 原文");
    assert(ops.some((o) => o.action === "click"), "语音任务必须落地至少一个点击动作到沙盒");
    assert.equal(st.lastTask.ok, true, "场景1任务结果应为 ok：" + JSON.stringify(st.lastTask));
    report.scenarios.s1_asr_heard = {
      pcmDurationMs: Math.round((pcm11.length / 2 / 16000) * 1000),
      feedPlusTailMs: s1FedMs,
      heardTotalMs: s1End - s1Start,
      heard: st.heard,
      domHeard,
      clicks: ops.filter((o) => o.action === "click").length,
    };
    mark(`场景1 通过：heard="${st.heard}" DOM="${domHeard}" 总耗时 ${s1End - s1Start}ms`);

    // ---------- 场景 2：确认门禁 /allow + CLI 子进程入口 ----------
    mark("场景2 执行入口（/run + /allow 确认门禁 + cli.js status）");
    const cfgNow = getCfg();
    setCfg(normalizeSettings({ ...cfgNow, approval: "always" }));
    responder = (text) => (text.includes("蓝色直线") ? { action: "click", x: 200, y: 300 } : { action: "done" });
    const runRes = await mustPost("/run", { text: "画一条蓝色直线", wait: false });
    assert(runRes.taskId, "POST /run 必须返回 taskId");
    const tAllowStart = Date.now();
    while (Date.now() - tAllowStart < 10000) {
      st = await getStatus();
      if (st.confirm && st.state === "confirm") break;
      await sleep(60);
    }
    assert(st.confirm, "高风险审批模式下 click 必须先弹出确认卡");
    const clicksBeforeAllow = ops.filter((o) => o.action === "click").length;
    await sleep(300);
    const clicksStill = ops.filter((o) => o.action === "click").length;
    assert.equal(clicksStill, clicksBeforeAllow, "确认门禁未放行前动作绝不能落地");
    await mustPost("/allow", {});
    const tAllowEnd = Date.now();
    while (Date.now() - tAllowEnd < 10000) {
      st = await getStatus();
      if (!st.activeTaskId) break;
      await sleep(60);
    }
    assert(ops.filter((o) => o.action === "click").length > clicksBeforeAllow, "确认放行后动作必须落地");
    const nodeExe = process.env.NODE_EXE || process.execPath;
    const cliFile = path.join(__dirname, "..", "src", "cli.js");
    const { stdout } = await execFileAsync(
      nodeExe,
      [cliFile, "--user-data", userData, "status"],
      { timeout: 30000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "" } }
    );
    const cliStatus = JSON.parse(stdout);
    assert.equal(typeof cliStatus.paused, "boolean", "CLI status 必须含 paused 字段");
    assert("playback" in cliStatus, "CLI status 必须含 playback 字段");
    report.scenarios.s2_entrypoints = {
      confirmBlocked: clicksStill === clicksBeforeAllow,
      clickAfterAllow: true,
      cliStatusOk: cliStatus.ok === true,
    };
    setCfg(normalizeSettings({ ...getCfg(), approval: "low_risk" }));
    mark("场景2 通过：确认门禁拦截有效、/allow 放行落地、CLI status 正常");

    // ---------- 场景 3：女声播报 + VAD 插话真停声 + 语音改口合并语境 ----------
    mark("场景3 女声播报中插话（13 等一下，改成一条小河）");
    await js("rtPlayer.ensureContext(); rtPlayer.ctx.resume(); true");
    await sleep(300);
    const ctxState = await js("rtPlayer.ctx ? rtPlayer.ctx.state : 'none'");

    // 旧任务先落地 1 次点击，随后卡在慢模型响应（模拟长任务执行中）
    let slowCallSeen = false;
    responder = (text) => {
      if (text.includes("小河")) return { action: "done", message: "改画小河完成" };
      if (text.includes("红屋顶的小屋")) {
        const n = policyTexts.filter((t) => t.includes("红屋顶的小屋")).length;
        if (n <= 1) return { action: "click", x: 350, y: 350 };
        slowCallSeen = true;
        return { __delayMs: 15000, action: "done" };
      }
      return { action: "done" };
    };
    // 用干净前一句重新起任务：先清掉第一次点击计数影响，重新跑一轮 11 作为被改口的旧任务
    const clicksBeforeOld = ops.filter((o) => o.action === "click").length;
    policyTexts.length = 0; // 只按本场景内计数
    await mustPost("/audio", { pcmBase64: pcm11.toString("base64"), tailSilenceMs: 1000, wait: true });
    let tOld = Date.now();
    while (Date.now() - tOld < 12000) {
      st = await getStatus();
      if (slowCallSeen && ops.filter((o) => o.action === "click").length > clicksBeforeOld && st.paused === false)
        break;
      await sleep(50);
    }
    assert(slowCallSeen, "旧任务应先完成 1 次点击并进入下一轮模型请求");
    const opsAfterOldFirstAction = ops.length;

    // 女声播报（8 秒回复 WAV 经真实 RtPlayer 播放）
    const speakRes = await mustPost("/speak", { wavBase64: replyWavB64 });
    assert(speakRes.durationSec > 7.5, "女声长音频解码时长应约 8 秒，实际 " + speakRes.durationSec);
    // 在 gain 后挂 AnalyserNode 检验 Web Audio 真实音频输出非静音
    await js(`(() => {
      if (!window.__apAnalyser) {
        window.__apAnalyser = rtPlayer.ctx.createAnalyser();
        window.__apAnalyser.fftSize = 1024;
        rtPlayer.gain.connect(window.__apAnalyser);
      }
      return true;
    })()`);
    await sleep(250);
    st = await getStatus();
    assert.equal(st.playback && st.playback.playing, true, "speak 后 RtPlayer 必须处于播放状态，实际 " + JSON.stringify(st.playback));
    assert(st.playback.sources > 0, "speak 后 RtPlayer sources 必须非空");
    const maxRmsBefore = await js(`(() => {
      const b = new Float32Array(window.__apAnalyser.fftSize);
      let peak = 0;
      for (let k = 0; k < 6; k++) {
        window.__apAnalyser.getFloatTimeDomainData(b);
        for (let i = 0; i < b.length; i++) peak = Math.max(peak, Math.abs(b[i]));
      }
      return peak;
    })()`);
    assert(maxRmsBefore > 0.01, `播报期间真实音频电平必须非零，实际峰值 ${maxRmsBefore}`);
    const interruptBefore = st.playback.interruptCount || 0;
    const seqMark = st.lastSeq;

    // 播女声期间注入男声改口「等一下，改成一条小河」（非阻塞，持续高频采样）
    const pcm13 = pcm("13");
    const onset13 = speechOnsetMs(pcm13);
    const tAudioStart = Date.now();
    await mustPost("/audio", { pcmBase64: pcm13.toString("base64"), tailSilenceMs: 1200, wait: false });
    let stoppedAtMs = null;
    let vadStopEventTs = null;
    let sawPaused = false;
    let heard13AtMs = null;
    const eventsAll = [];
    const seenSeq = new Set();
    while (Date.now() - tAudioStart < 18000) {
      const evRes = await httpCall("GET", `/events?since=${seqMark}`);
      for (const ev of evRes.json.events || []) {
        if (seenSeq.has(ev.seq)) continue;
        seenSeq.add(ev.seq);
        eventsAll.push(ev);
        if (ev.type === "playback_stop" && vadStopEventTs === null) vadStopEventTs = ev.ts;
      }
      st = await getStatus();
      if (st.paused) sawPaused = true;
      if (stoppedAtMs === null && st.playback && st.playback.playing === false && st.playback.sources === 0)
        stoppedAtMs = Date.now();
      if (norm(st.heard).includes("改成一条小河") && heard13AtMs === null) heard13AtMs = Date.now();
      if (
        stoppedAtMs !== null &&
        heard13AtMs !== null &&
        st.lastTask &&
        st.lastTask.instruction.includes("小河") &&
        !st.lastTask.running &&
        !st.activeTaskId
      )
        break;
      await sleep(25);
    }
    const stAfter = await getStatus();
    assert(stoppedAtMs !== null, "插话后女声播报必须停止（playing=false 且 sources=0）");
    assert(vadStopEventTs !== null, "/events 必须记录 playback_stop 事件");
    assert(stoppedAtMs - tAudioStart < 2500, `女声必须在男声话没说完时提前停掉，实际插话后 ${stoppedAtMs - tAudioStart}ms 才停`);
    assert.equal(stAfter.paused, false, "改口新任务启动后暂停门必须解除");
    assert.equal(stAfter.mic, true, "改口后持续监听必须保持");
    assert(norm(stAfter.heard).includes("改成一条小河"), `改口字幕必须与口令一致，实际 ${stAfter.heard}`);
    assert(stAfter.playback.interruptCount > interruptBefore, "RtPlayer interrupt 必须真实被调用");
    assert(stAfter.playback.droppedSec > 0 || eventsAll.some((e) => e.type === "playback_stop"), "停播必须丢弃未播音频");
    assert(stAfter.lastTask && stAfter.lastTask.instruction.includes("小河") && stAfter.lastTask.ok, "改口新任务必须完成");

    const mergedPolicyText = [...policyTexts].reverse().find((t) => t.includes("小河"));
    assert(mergedPolicyText, `模型必须收到含「小河」的改口新任务指令，实际新任务=${stAfter.lastTask.instruction} policyTexts尾三条=${JSON.stringify(policyTexts.slice(-3))}`);
    assert(mergedPolicyText.includes("打断说明") && mergedPolicyText.includes("红屋顶"), "改口必须向模型传递被打断旧任务语境（当前实现未合并）：\n" + mergedPolicyText);
    assert(mergedPolicyText.includes("已经执行过的动作") && mergedPolicyText.includes("click"), "改口语境必须包含旧任务已完成动作列表：\n" + mergedPolicyText);
    assert.equal(ops.length, opsAfterOldFirstAction, "旧任务取消后不得再产生新动作落地（新任务为 done 无动作）");

    report.scenarios.s3_barge_revise = {
      audioCtxState: ctxState,
      speech13DurationMs: Math.round((pcm13.length / 32)),
      speechOnsetMs: onset13,
      stopMsFromAudioStart: stoppedAtMs - tAudioStart,
      vadStopEventFromOnsetMs: Math.round(vadStopEventTs - (tAudioStart + 10 + onset13)),
      stoppedSoundWhileSpeaking: stoppedAtMs - tAudioStart < Math.round((pcm13.length / 32) * 0.85),
      maxRmsBeforeInterrupt: Number(maxRmsBefore.toFixed(4)),
      sawPaused,
      interruptCountDelta: stAfter.playback.interruptCount - interruptBefore,
      heard: stAfter.heard,
      newTaskInstruction: stAfter.lastTask.instruction,
      mergedContextDeliveredToModel: true,
      oldTaskCancelledNoExtraOps: true,
    };
    mark(`场景3 通过：起声后约 ${Math.round(vadStopEventTs - (tAudioStart + 10 + onset13))}ms 停声，改口语境与已完成动作均已传给模型`);

    // ---------- 场景 4：「停，别再动了」取消任务 + 停播报 + 不关麦 ----------
    mark("场景4 语音「停，别再动了。」（44）");
    responder = (text) => {
      if (text.includes("蓝色方块长任务")) return { __delayMs: 20000, action: "done" };
      return { action: "done" };
    };
    await mustPost("/run", { text: "执行蓝色方块长任务", wait: false });
    let t44Pre = Date.now();
    while (Date.now() - t44Pre < 8000) {
      st = await getStatus();
      if (st.activeTaskId) break;
      await sleep(40);
    }
    assert(st.activeTaskId, "场景4 预置长任务必须在执行中");
    await mustPost("/speak", { wavBase64: replyWavB64 });
    await sleep(250);
    st = await getStatus();
    assert.equal(st.playback?.playing, true, "场景4 取消前女声必须在播报");

    const pcm44 = pcm("44");
    await mustPost("/audio", { pcmBase64: pcm44.toString("base64"), tailSilenceMs: 1200, wait: true });
    const tCancelStart = Date.now();
    while (Date.now() - tCancelStart < 15000) {
      st = await getStatus();
      if (st.status === "已取消任务" && !st.activeTaskId && st.mic === true && st.playback?.playing === false) break;
      await sleep(60);
    }
    assert.equal(st.status, "已取消任务", `说「停，别再动了」必须识别为取消而不是下发新任务，实际状态=${st.status} heard=${st.heard} instruction=${st.lastTask?.instruction}`);
    assert.equal(norm(st.heard), "停别再动了", `44 字幕转写应与口令一致，实际=${st.heard}`);
    assert.equal(st.activeTaskId, null, "取消后不得还有活动任务");
    assert.equal(st.paused, false, "取消后暂停门必须清空");
    assert.equal(st.mic, true, "语音取消后麦克风必须保持持续监听（不得关麦）");
    assert.equal(st.playback.playing, false, "语音取消后女声播报必须停止");
    assert.equal(st.playback.sources, 0, "语音取消后 RtPlayer sources 必须清零");
    report.scenarios.s4_voice_cancel = {
      heard: st.heard,
      status: st.status,
      activeTaskId: st.activeTaskId,
      paused: st.paused,
      micStillOpen: st.mic,
      playbackStopped: st.playback.playing === false && st.playback.sources === 0,
    };
    mark("场景4 通过：停声口令同时停任务、停女声播报，且麦克风持续监听");

    // ---------- 场景 5：HTTP /stopPlayback 手动停播入口 + 收尾关麦 ----------
    await mustPost("/speak", { wavBase64: replyWavB64 });
    await sleep(150);
    st = await getStatus();
    assert.equal(st.playback?.playing, true);
    await mustPost("/stopPlayback", { reason: "manual_test" });
    st = await getStatus();
    assert.equal(st.playback.playing, false);
    assert.equal(st.playback.sources, 0);
    await mustPost("/mic", { action: "stop" });
    st = await getStatus();
    assert.equal(st.mic, false, "测试结束关麦");
    report.scenarios.s5_stopPlayback_endpoint = { ok: true, playingAfter: st.playback.playing };

    console.log("OFFLINE_BARGE_REPORT=" + JSON.stringify(report, null, 2));
    console.log("verify_offline_voice_barge: 全部通过");
  } catch (e) {
    console.log("E2E_REPORT_PARTIAL=" + JSON.stringify(report, null, 2));
    console.error("E2E_FAIL=" + (e && e.stack || e));
    app.exit(1);
    return;
  } finally {
    modelServer.close();
  }
};
