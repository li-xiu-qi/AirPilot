// 隔离 Electron 实时语音前台集成验证（本地假 WebSocket 服务，不访问外部模型、不碰真实桌面键鼠与正式配置）。
// 运行：env -u ELECTRON_RUN_AS_NODE AIRPILOT_USER_DATA=<临时目录> AIRPILOT_SMOKE_RUNNER=<本文件绝对路径> \
//   electron . --selftest --use-fake-device-for-media-stream --use-fake-ui-for-media-stream
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { encodeFrame } = require("../src/rt-ws");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, timeoutMs = 6000, label = "超时") {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(30);
  }
  throw new Error("等待超时：" + label);
}

module.exports = async function verifyRealtimeElectron({ bar, ui, session, realtimeManager, getCfg, app }) {
  const js = (code) => bar.webContents.executeJavaScript(code, true);
  const tmpUserData = app.getPath("userData");

  // 1. 主栏按钮红线与默认配置
  const barBtnIds = await js(`[...document.querySelectorAll("#barRow button")].map((b) => b.id).sort()`);
  assert.deepEqual(barBtnIds, ["go", "mic", "quit", "settings", "stopBtn"].sort(), "主栏不得新增按钮，仍保持原有按钮与输入框");
  assert.equal(getCfg().voiceFront, "asr", "默认仍为原语音识别模式");
  assert.equal(getCfg().rtVoiceOut, true, "默认勾选输出语音");

  // 2. 设置页切换显示、密钥加密保存、静音勾选持久化
  await ui("settings");
  await js(`document.querySelector('[data-tab="generalTab"]').click()`);
  await sleep(60);
  assert.equal(await js(`document.getElementById("rtKeyRow").checkVisibility()`), false);
  await js(`(() => {
    const sel = document.getElementById("voiceFront");
    sel.value = "realtime";
    sel.dispatchEvent(new Event("change"));
  })()`);
  assert.equal(await js(`document.getElementById("rtKeyRow").checkVisibility()`), true);
  assert.equal(await js(`document.getElementById("rtVoiceOutRow").checkVisibility()`), true);
  await ui("save", {
    voiceFront: "realtime",
    rtVoiceOut: true,
    secrets: { kimi: "k-test-only-for-validation", "realtime-o5": "rt-e2e-secret-key" },
  });
  await waitUntil(() => getCfg().voiceFront === "realtime", 3000, "设置保存生效");
  assert.equal(getCfg().profileKeys["realtime-o5"], "rt-e2e-secret-key");
  const diskText = fs.readFileSync(path.join(tmpUserData, "settings.json"), "utf8");
  assert(!diskText.includes("rt-e2e-secret-key"), "磁盘 settings.json 不得出现明文实时语音密钥");
  const disk = JSON.parse(diskText);
  assert(disk.encryptedProfileKeys && Object.keys(disk.encryptedProfileKeys).includes("realtime-o5"));
  console.log("1/5 主栏无新增按钮、默认 ASR、设置页切换与密钥加密落盘通过");

  // 3. 本地假实时语音服务：协议握手、2 工具初始化、真实渲染进程采音经子进程上行
  let conn = null;
  const appends = [];
  const toolResults = [];
  const standalones = [];
  const protocols = [];
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on("upgrade", (req, socket) => {
    protocols.push(String(req.headers["sec-websocket-protocol"] || ""));
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Protocol: map.realtime\r\n\r\n");
    const c = { socket, closed: false, _buf: Buffer.alloc(0) };
    c.send = (obj) => { if (!c.closed && !socket.destroyed) socket.write(encodeFrame(1, Buffer.from(JSON.stringify(obj)), false)); };
    conn = c;
    socket.on("data", (chunk) => {
      c._buf = Buffer.concat([c._buf, chunk]);
      while (true) {
        const b = c._buf;
        if (b.length < 2) return;
        const op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
        let len = b[1] & 0x7f, off = 2;
        if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
        const total = off + (masked ? 4 : 0) + len;
        if (b.length < total) return;
        let payload = Buffer.from(b.subarray(off + (masked ? 4 : 0), total));
        if (masked) { const k = b.subarray(off, off + 4); for (let i = 0; i < len; i++) payload[i] ^= k[i & 3]; }
        c._buf = b.subarray(total);
        if (op === 8) { socket.end(encodeFrame(8, payload, false)); }
        else if (op === 1) {
          try {
            const m = JSON.parse(payload.toString("utf8"));
            if (m.type === "session.init") c.send({ type: "session.created" });
            else if (m.type === "input.append") appends.push(m);
            else if (m.type === "input.tool_result") toolResults.push(m);
            else if (m.type === "input.standalone_event") {
              standalones.push(m);
              c.send({ type: "response.unit.started", unit_index: 30, standalone_events: [{ event_id: m.event_id }] });
            }
          } catch {}
        }
      }
    });
    socket.on("close", () => { c.closed = true; if (conn === c) conn = null; });
    socket.on("error", () => {});
    setTimeout(() => c.send({ type: "session.queue_done" }), 10);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `ws://127.0.0.1:${server.address().port}/v1/realtime`;

  realtimeManager.setConnectOverrides({ url, maxRetries: 0, randomJitterMs: 0 });
  const origEngine = session.deps.engine;
  const origSummarize = realtimeManager.deps.summarizeScreen;
  session.deps.engine = { runTask: async () => { await sleep(120); return { ok: true, reason: "完成", steps: [{}] }; } };
  realtimeManager.deps.summarizeScreen = async () => "沙盒里的按钮已经按下了";

  try {
    await ui("mic");
    assert.equal(realtimeManager.active, true);
    await waitUntil(() => realtimeManager.ready === true, 8000, "Electron 内纯 Node 子进程完成实时会话握手");
    assert(realtimeManager.child && realtimeManager.child.connected, "子进程存活且 IPC 连通");
    assert(protocols[0].includes("map-api-key.rt-e2e-secret-key"));

    // 渲染进程开麦（fake media device）-> 累积 -> rtAudio IPC -> 子进程 1 秒一帧上行
    await waitUntil(() => appends.length >= 1, 8000, "渲染进程采音经子进程向服务端发出 input.append");
    console.log("2/5 纯 Node 子进程握手与渲染进程采音上行通过，上行帧数=" + appends.length);

    // 下行音频 -> 渲染进程 RtPlayer 排程
    const f32b64 = Buffer.alloc(24000 * 4).toString("base64");
    conn.send({ type: "response.spoken.delta", unit_index: 7, steps: [{ kind: "text", text: "好" }], audio: f32b64 });
    await waitUntil(() => realtimeManager._playbackEndAt > performance.now() + 300, 3000, "主进程收到音频事件并推进排程估算");
    await waitUntil(() => js(`typeof rtPlayer !== "undefined" && rtPlayer.sources.size > 0`), 3000, "渲染进程 RtPlayer 实际排程音源");
    assert.equal(await js(`document.getElementById("status").textContent.length > 0 || !document.getElementById("status").hidden`), true);

    // 派活工具 -> 后台引擎 -> 真实摘要回灌为独立事件并获确认
    conn.send({ type: "response.tool_call.done", tool_call_id: "t1", call: { name: "dispatch_task", arguments: { task: "按下沙盒里的按钮" } } });
    await waitUntil(() => toolResults.some((r) => r.tool_call_id === "t1"), 4000, "dispatch_task 工具结果返回");
    await waitUntil(() => standalones.some((s) => s.content.includes("沙盒里的按钮已经按下了")), 6000, "任务结束真实摘要回灌独立事件");
    console.log("3/5 派活受理、后台结束真实屏幕摘要回灌与渲染排程播报通过");

    // 急停工具与挂断 0 残留
    conn.send({ type: "response.tool_call.done", tool_call_id: "t2", call: { name: "stop_task", arguments: {} } });
    await waitUntil(() => toolResults.some((r) => r.tool_call_id === "t2"), 3000);
    await ui("end");
    assert.equal(realtimeManager.active, false);
    assert.equal(realtimeManager.child, null);
    await waitUntil(() => server.listening && !conn, 3000, "挂断后服务端实时连接断开为 0");
    assert(!session.mic, "挂断后未误开普通 ASR 麦克风");
    console.log("4/5 急停工具与挂断后连接/子进程 0 残留通过");

    // 切回原 ASR 模式后麦克风按钮仍走原识别分支
    await ui("quick", { voiceFront: "asr" });
    assert.equal(getCfg().voiceFront, "asr");
    console.log("5/5 热切换回普通语音识别模式通过");
  } finally {
    realtimeManager.stop("测试结束");
    realtimeManager.setConnectOverrides({});
    session.deps.engine = origEngine;
    realtimeManager.deps.summarizeScreen = origSummarize;
    try { conn?.socket.destroy(); } catch {}
    await new Promise((r) => server.close(r));
  }
};
