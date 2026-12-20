// 实时语音前台真实模型联调（minicpm-o5-realtime + kimi-latest）。
// 通过 main.js --selftest 的 AIRPILOT_SMOKE_RUNNER 运行；密钥仅由环境变量读入内存，绝不打印或写盘。
// 后台视觉引擎只驱动离屏合成窗口（webContents 内模拟点击），绝不触碰真实桌面键鼠与正式 settings.json。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createEngine } = require("../src/engine");
const { DuplexSession } = require("../src/duplex");
const { RealtimeVoiceManager } = require("../src/realtime-voice");
const { normalizeSettings, resolveRole } = require("../src/models");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, timeoutMs = 20000, label = "超时") {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error("等待超时：" + label);
}

function wavToPcm16(file) {
  const b = fs.readFileSync(file);
  let off = 12;
  while (off < b.length) {
    const id = b.toString("ascii", off, off + 4);
    const sz = b.readUInt32LE(off + 4);
    if (id === "data") return b.subarray(off + 8, off + 8 + sz);
    off += 8 + sz + (sz % 2);
  }
  throw new Error("WAV 无 data 块：" + file);
}

module.exports = async function verifyRealtimeLive({ app, getCfg, setCfg }) {
  const o5Key = process.env.AIRPILOT_LIVE_O5_KEY;
  const kimiKey = process.env.AIRPILOT_LIVE_KIMI_KEY;
  const wavDir = process.env.AIRPILOT_LIVE_WAV_DIR;
  assert(o5Key && kimiKey, "缺少 AIRPILOT_LIVE_O5_KEY / AIRPILOT_LIVE_KIMI_KEY");
  assert(wavDir, "请通过环境变量 AIRPILOT_LIVE_WAV_DIR 指定合成测试 WAV 所在目录");

  setCfg(
    normalizeSettings({
      ...getCfg(),
      voiceFront: "realtime",
      rtVoiceOut: true,
      approval: "always",
      maxSteps: 6,
      stepDelayMs: 180,
      profileKeys: { ...getCfg().profileKeys, kimi: kimiKey, "realtime-o5": o5Key },
    }),
  );

  const { BrowserWindow } = require("electron");
  const W = 960, H = 640;
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: W,
    height: H,
    backgroundColor: "#ffffff",
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const html = `<!doctype html><html><meta charset="utf-8"><style>
    body { font-family: sans-serif; margin: 0; padding: 24px; background: #fff; color: #222; }
    #banner { font-size: 26px; font-weight: bold; padding: 18px; background: #f2f4f8; margin-bottom: 24px; }
    button { font-size: 24px; padding: 28px 44px; margin-right: 24px; border-radius: 12px; border: 3px solid #333; cursor: pointer; }
    #blueBtn { background: #2b6de8; color: white; }
    #greenBtn { background: #22a356; color: white; }
  </style><body>
    <div id="banner">当前状态：尚未点击任何按钮</div>
    <button id="blueBtn" data-label="蓝色按钮">蓝色按钮</button>
    <button id="greenBtn" data-label="绿色按钮">绿色按钮</button>
    <script>
      window.__counts = { blue: 0, green: 0 };
      document.getElementById('blueBtn').onclick = () => {
        window.__counts.blue++;
        document.getElementById('banner').textContent = '当前状态：蓝色按钮已点击成功，批次号 BLUE-731';
      };
      document.getElementById('greenBtn').onclick = () => {
        window.__counts.green++;
        document.getElementById('banner').textContent = '当前状态：绿色按钮已点击成功，编号 GREEN-582';
      };
    </script>
  </body></html>`;
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  await sleep(400);

  const target = { id: "live-sb", title: "离屏语音联调沙盒", h: 0, sandbox: true };
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const counts = () => js("window.__counts");
  const io = {
    checkUnchanged: false,
    identifyTarget: () => target,
    checkTarget: () => {},
    capture: async () => win.webContents.capturePage(),
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("取消"), { code: "ABORTED" })); }, { once: true });
      }),
    sensitiveHint: async (_t, action) => {
      if (typeof action.x !== "number") return "";
      return js(`(() => {
        const el = document.elementFromPoint(Math.round(${action.x / 1000} * innerWidth), Math.round(${action.y / 1000} * innerHeight));
        const b = el && el.closest ? el.closest("[data-label]") : null;
        return b ? b.getAttribute("data-label") : "";
      })()`);
    },
    field: async () => "fid:none",
    releaseHeldInput: () => {},
    async executeAction(_t, action, signal) {
      if (signal?.aborted) throw Object.assign(new Error("取消"), { code: "ABORTED" });
      if (action.action === "click" || action.action === "double_click") {
        const px = Math.round((action.x / 1000) * W), py = Math.round((action.y / 1000) * H);
        win.webContents.sendInputEvent({ type: "mouseMove", x: px, y: py });
        win.webContents.sendInputEvent({ type: "mouseDown", x: px, y: py, button: "left", clickCount: 1 });
        win.webContents.sendInputEvent({ type: "mouseUp", x: px, y: py, button: "left", clickCount: 1 });
        await sleep(80);
      }
    },
  };

  let liveSession;
  const engine = createEngine({
    io,
    getConfig: () => getCfg(),
    hooks: { confirm: (info) => liveSession.confirmAction(info, liveSession.active?.token), onEvent: () => {} },
  });
  liveSession = new DuplexSession({
    getConfig: () => getCfg(),
    engine,
    test: true,
    onChange: () => {},
    identifyTarget: () => target,
    escapeRegister: () => {},
    escapeIdle: () => {},
    releaseHeldInput: () => {},
    confirmHooks: {
      show: (view) => { mgr.onConfirmShown(view, liveSession.pendingConfirm?.id); },
      hide: () => {},
    },
    formatConfirmView: (action, label, sensitive) => ({
      title: label || action.action,
      label: (sensitive ? "需核对 · " : "") + (label || action.action),
      text: label || action.action,
      sensitive: !!sensitive,
      x: action.x,
      y: action.y,
    }),
    onTaskResult: (instruction, targetSnap, result, token) => mgr.onTaskResult(instruction, targetSnap, result, token),
  });

  const statuses = [];
  const rendererAudio = { count: 0 };
  const spokenBySession = [];
  let spokenBuf = "";
  let turnSpeeches = [];
  let audioDeltas = 0;

  const mgr = new RealtimeVoiceManager({
    getConfig: () => getCfg(),
    setStatus: (s, d) => statuses.push({ s, d }),
    displayHeard: (t) => { spokenBuf = t; },
    sendRenderer: (p) => { if (p.type === "audio") rendererAudio.count++; },
    launchTask: (task) => {
      liveSession.launchTask(task, target, {});
      return { token: liveSession.active?.token };
    },
    cancelTask: (r) => liveSession.cancelTask(r),
    getActiveTask: () => liveSession.active,
    hasPendingConfirm: () => !!liveSession.pendingConfirm,
    releaseHeldInput: () => {},
    resolvePolicyEndpoint: () => resolveRole(getCfg(), "policy"),
    captureScreenImage: async () => win.webContents.capturePage(),
  });

  // 只读观察协议事件，不改业务行为
  const origChildMsg = mgr._onChildMessage.bind(mgr);
  mgr._onChildMessage = (msg) => {
    if (msg?.type === "event") {
      if (msg.event === "audio") audioDeltas++;
      if (msg.event === "speech_text") {
        spokenBuf = (spokenBuf + (msg.fields?.text || "")).slice(-200);
      }
      if (msg.event === "turn_end") {
        turnSpeeches.push(spokenBuf.trim());
        spokenBuf = "";
      }
    }
    return origChildMsg(msg);
  };

  async function playWav(name, tailMs = 1500) {
    const pcm = wavToPcm16(`${wavDir}/${name}`);
    // 前导 300ms 静音
    for (let i = 0; i < 3; i++) { mgr.pushAudio(Buffer.alloc(3200)); await sleep(100); }
    const sliceBytes = 3200; // 100ms @ 16kHz Int16 mono
    for (let off = 0; off < pcm.length; off += sliceBytes) {
      const chunk = Buffer.alloc(sliceBytes);
      pcm.copy(chunk, 0, off, Math.min(pcm.length, off + sliceBytes));
      mgr.pushAudio(chunk);
      await sleep(100);
    }
    const tailSteps = Math.ceil(tailMs / 100);
    for (let i = 0; i < tailSteps; i++) { mgr.pushAudio(Buffer.alloc(sliceBytes)); await sleep(100); }
  }

  const report = { phase1: {}, phase2: {}, phase3: {} };
  try {
    // ===== 阶段 1：语音开启，派活 -> 门禁口头提醒（0 写入）-> 模拟本人允许 -> 真实结果播报 =====
    console.log("LIVE P1 启动实时语音会话（输出语音开启）...");
    mgr.start();
    await waitUntil(() => mgr.ready, 35000, "阶段1会话就绪");
    console.log("LIVE P1 会话就绪，播放派活指令音频");
    turnSpeeches = [];
    mgr._activeDispatch = null;

    // 引擎若进入慢执行分支需能长期运行以便急停测试：在 runTask 外层包一层观察
    const dispatchP = playWav("task_a.wav", 3000);
    let sawTaskOrConfirm = false;
    try {
      await waitUntil(() => liveSession.pendingConfirm || liveSession.active || liveSession.interruptedContext, 18000, "识别语音并派活");
      sawTaskOrConfirm = true;
    } catch (e) {
      report.phase1.noDispatch = e.message;
      report.phase1.speechSoFar = turnSpeeches.slice();
      report.phase1.heard = spokenBuf;
      report.phase1.tools = mgr.metrics.toolCalls.slice();
    }
    await dispatchP;
    report.phase1.sawDispatch = sawTaskOrConfirm;
    report.phase1.toolsAfterDispatch = mgr.metrics.toolCalls.slice();
    report.phase1.dispatchInstruction = liveSession.active?.instruction || "";

    if (sawTaskOrConfirm) {
      await waitUntil(() => !!liveSession.pendingConfirm, 20000, "确认门禁弹出");
      const beforeClicks = await counts();
      assert.equal(beforeClicks.blue, 0, "未本人点允许前蓝色按钮 0 点击落地");
      // 给前台模型播报门禁提醒留出时间窗
      const remindersBefore = turnSpeeches.length;
      await waitUntil(() => turnSpeeches.length > remindersBefore || spokenBuf.length >= 8, 20000, "门禁提醒语音生成").catch(() => {});
      await sleep(1500);
      report.phase1.gateReminders = turnSpeeches.slice();
      report.phase1.gateStreamingText = spokenBuf;
      const stillBefore = await counts();
      assert.equal(stillBefore.blue, 0, "提醒期间仍未写入点击");

      // 模拟用户本人点「允许一次」
      const cid = liveSession.pendingConfirm.id;
      assert(liveSession.resolveConfirm(cid, true));
      const taskDeadline = Date.now() + 45000;
      while (liveSession.active && Date.now() < taskDeadline) await sleep(200);
      await sleep(300);
      const afterClicks = await counts();
      report.phase1.clicksAfterAllow = afterClicks;
      const resultTurnsBefore = turnSpeeches.length;
      await sleep(10000);
      report.phase1.resultSpeeches = turnSpeeches.slice(resultTurnsBefore);
      report.phase1.banner = await js("document.getElementById('banner').textContent");
      report.phase1.lastHeard = spokenBuf;
      console.log("LIVE P1 完成：blue 点击次数=", afterClicks.blue, "提醒轮次=", report.phase1.gateReminders, "结果播报=", report.phase1.resultSpeeches);
    }

    // ===== 阶段 2：急停语音 -> stop_task =====
    if (mgr.active && mgr.ready) {
      console.log("LIVE P2 测试急停语音指令");
      // 放一个长跑沙盒任务用于被急停取消
      const slowTask = liveSession.launchTask("沙盒持续滚动页面", target, {});
      void slowTask;
      await sleep(300);
      mgr.metrics.toolCalls.length = 0;
      await playWav("stop_c.wav", 5000);
      try {
        await waitUntil(() => mgr.metrics.toolCalls.includes("stop_task") || !liveSession.active, 12000, "急停工具触发");
      } catch {}
      report.phase2.tools = mgr.metrics.toolCalls.slice();
      report.phase2.activeAfterStop = !!liveSession.active;
      report.phase2.speeches = turnSpeeches.slice(-3);
      console.log("LIVE P2 结果：tools=", report.phase2.tools, "activeAfterStop=", report.phase2.activeAfterStop);
      liveSession.cancelTask("phase2_cleanup");
    }

    mgr.stop("阶段1结束");
    await waitUntil(() => mgr.child === null, 4000, "阶段1子进程清理");
    await sleep(1500); // 留足服务端释放 1 路并发名额

    // ===== 阶段 3：纯控制静音模式（取消勾选输出语音）=====
    console.log("LIVE P3 启动纯控制静音会话（rtVoiceOut=false）");
    setCfg(normalizeSettings({ ...getCfg(), rtVoiceOut: false, approval: "always" }));
    rendererAudio.count = 0;
    statuses.length = 0;
    mgr.metrics.toolCalls.length = 0;
    (await counts()).blue = 0;
    await js("window.__counts.blue = 0; document.getElementById('banner').textContent = '当前状态：尚未点击任何按钮'; true");

    let p3Error = null;
    try {
      mgr.start();
      await waitUntil(() => mgr.ready, 35000, "纯控制会话就绪");
      report.phase3.serverAcceptedGenerateAudioFalse = true;
      report.phase3.readyStatus = statuses.map((x) => x.s).filter((s) => s.includes("静音"));
      await playWav("task_a.wav", 3500);
      await waitUntil(() => mgr.metrics.toolCalls.includes("dispatch_task"), 18000, "静音模式下调 dispatch_task 工具");
      report.phase3.tools = mgr.metrics.toolCalls.slice();
      report.phase3.statusesAfterTool = statuses.slice(-5).map((x) => x.s + "|" + x.d);
      if (liveSession.pendingConfirm) {
        report.phase3.gateStatusBeforeAllow = statuses.at(-1);
        liveSession.resolveConfirm(liveSession.pendingConfirm.id, true);
      }
      await sleep(10000);
      report.phase3.audioPacketsToRenderer = rendererAudio.count;
      report.phase3.finalStatuses = statuses.slice(-4).map((x) => x.s + "|" + x.d);
      report.phase3.clicks = await counts();
    } catch (e) {
      p3Error = e.message;
      report.phase3.error = e.message;
      report.phase3.statuses = statuses.slice(-6);
    } finally {
      mgr.stop("联调结束");
      mgr.destroySync();
    }

    console.log("LIVE_REPORT " + JSON.stringify(report, null, 2));
  } finally {
    try { mgr.destroySync(); } catch {}
    try { liveSession.cancelTask("final"); } catch {}
    if (!win.isDestroyed()) win.destroy();
  }
};
