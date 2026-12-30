// 本地受控 CLI 控制模式：默认关闭，显式传 --control-port 才启动。
// 只监听 127.0.0.1 回环地址并做 Bearer token 鉴权；所有命令桥接到真实会话与主进程 ui() 路径，
// 不绕过确认策略、确认超时、密码框保护或动作白名单。本文件不依赖 Electron，可独立做纯 Node 单测。
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { MODES, STRATEGIES, APPROVALS } = require("./modes");

const LOOPBACK = "127.0.0.1";
const MAX_BODY = 2 * 1024 * 1024;

function argValue(argv, name) {
  const prefix = name + "=";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith(prefix)) return argv[i].slice(prefix.length);
    if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
  }
  return undefined;
}

// 解析启动开关：未显式开启时返回 null（不监听任何端口）
function parseControlOptions(argv = process.argv, env = process.env) {
  const rawPort = argValue(argv, "--control-port") ?? env.AIRPILOT_CONTROL_PORT;
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") return null;
  if (["off", "false", "no"].includes(String(rawPort).toLowerCase())) return null;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw Error("--control-port 必须是 0 到 65535 的整数（0 表示随机端口）");
  const rawToken = argValue(argv, "--control-token") ?? env.AIRPILOT_CONTROL_TOKEN;
  // 未指定 token 时生成随机 token；显式传 --control-token= 或环境变量设为空字符串才关闭鉴权
  const token = rawToken === undefined ? crypto.randomBytes(24).toString("base64url") : String(rawToken);
  return { port, token };
}

function isLoopbackAddress(addr) {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function tokenMatches(expected, header) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 启动只监听 127.0.0.1 的 HTTP 控制服务；handle(action, params) 返回的对象即响应 JSON
function startControlServer({ port = 0, token = "", handle }) {
  const server = http.createServer((req, res) => {
    const sendJson = (code, obj) => {
      if (res.writableEnded) return;
      const body = JSON.stringify(obj);
      res.writeHead(code, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
      });
      res.end(body);
    };

    (async () => {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(403, { ok: false, error: "仅允许本机回环访问" });
        return;
      }
      // 防浏览器跨站网页伪造请求与 DNS rebinding：拒绝外部 Origin，Host 必须是本机回环
      const origin = req.headers.origin;
      if (origin) {
        try {
          const u = new URL(origin);
          if (!["127.0.0.1", "localhost"].includes(u.hostname)) {
            sendJson(403, { ok: false, error: "拒绝外部网页来源请求" });
            return;
          }
        } catch {
          sendJson(403, { ok: false, error: "非法 Origin" });
          return;
        }
      }
      const host = String(req.headers.host || "").split(":")[0];
      if (host !== "127.0.0.1" && host !== "localhost") {
        sendJson(403, { ok: false, error: "Host 必须是本机回环地址" });
        return;
      }
      if (token && !tokenMatches(token, req.headers.authorization)) {
        sendJson(401, { ok: false, error: "缺少或错误的 Bearer token" });
        return;
      }

      const u = new URL(req.url || "/", "http://127.0.0.1");
      const route = u.pathname;
      let params = {};
      if (req.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BODY) {
            sendJson(413, { ok: false, error: "请求体过大" });
            return;
          }
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("body");
            params = parsed;
          } catch {
            sendJson(400, { ok: false, error: "请求体必须是 JSON 对象" });
            return;
          }
        }
      }

      try {
        if (req.method === "GET" && route === "/status") {
          sendJson(200, await handle("status", {}));
        } else if (req.method === "GET" && route === "/events") {
          sendJson(
            200,
            await handle("events", {
              since: Number(u.searchParams.get("since") || 0),
              timeoutMs: Math.min(60000, Math.max(0, Number(u.searchParams.get("timeoutMs") || 0))),
            }),
          );
        } else if (req.method === "POST") {
          const map = {
            "/run": "run",
            "/heard": "heard",
            "/stop": "stop",
            "/cancel": "cancel",
            "/allow": "allow",
            "/deny": "deny",
            "/mic": "mic",
            "/speak": "speak",
            "/stopPlayback": "stopPlayback",
            "/audio": "audio",
            "/config": "config",
            "/wait": "wait",
            "/quit": "quit",
          };
          const action = map[route];
          if (!action) {
            sendJson(404, { ok: false, error: "未知控制端点：" + route });
            return;
          }
          sendJson(200, await handle(action, params));
        } else {
          sendJson(404, { ok: false, error: "未知控制端点：" + route });
        }
      } catch (e) {
        const code = Number.isInteger(e?.statusCode) ? e.statusCode : 500;
        sendJson(code, { ok: false, error: e?.message || "控制命令执行失败" });
      }
    })();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        port: actualPort,
        token,
        url: `http://${LOOPBACK}:${actualPort}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function writeControlInfo(file, info) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(info, null, 2), { encoding: "utf8", mode: 0o600 });
}

function removeControlInfo(file, pid) {
  try {
    const cur = JSON.parse(fs.readFileSync(file, "utf8"));
    if (cur && cur.pid === pid) fs.unlinkSync(file);
  } catch {}
}

function cleanConfirm(c) {
  if (!c) return null;
  const { image, ...rest } = c;
  return { ...rest, hasImage: !!image };
}

function httpError(statusCode, message) {
  return Object.assign(Error(message), { statusCode });
}

// 桥接真实 DuplexSession、引擎事件与主进程 ui() 操作
function createControlBridge(deps) {
  const { session, ui, getBar, getCfg, publicSettings } = deps;
  const events = [];
  const eventWaiters = new Set();
  let seq = 0;
  let lastStateSig = "";

  let nextTaskId = 1;
  const tasks = [];
  const taskByRecord = new WeakMap();
  let lastError = null;

  function pushEvent(type, data) {
    seq++;
    const ev = { seq, ts: Date.now(), type, ...data };
    events.push(ev);
    if (events.length > 500) events.splice(0, events.length - 500);
    for (const fn of [...eventWaiters]) fn();
    return ev;
  }

  function summarizeTask(t) {
    if (!t) return null;
    const base = {
      id: t.id,
      instruction: t.instruction,
      running: t.running,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
    };
    if (t.running || !t.result) return base;
    return { ...base, ...t.result };
  }

  function trackTask(rec) {
    if (!rec || taskByRecord.has(rec)) return taskByRecord.get(rec) || null;
    const entry = {
      id: nextTaskId++,
      instruction: rec.instruction,
      startedAt: rec.startedAt || Date.now(),
      endedAt: null,
      running: true,
      record: rec,
      stepEvents: [],
      result: null,
      donePromise: null,
    };
    taskByRecord.set(rec, entry);
    tasks.push(entry);
    if (tasks.length > 50) tasks.splice(0, tasks.length - 50);
    pushEvent("task_started", { taskId: entry.id, instruction: entry.instruction });
    // launchTask 内 setStatus 早于 taskRecord.promise 赋值，延后到微任务再挂接完成 Promise
    Promise.resolve().then(() => {
      entry.donePromise = Promise.resolve(rec.promise).then(
        (res) => finishTask(entry, res),
        (e) => finishTask(entry, { ok: false, reason: e?.message || "任务异常" }),
      );
    });
    return entry;
  }

  function finishTask(entry, res) {
    if (!entry.running) return;
    entry.running = false;
    entry.endedAt = Date.now();
    res = res || {};
    const rawSteps = res.steps || res.stats?.executedSteps || [];
    const doneEvs = entry.stepEvents.filter((e) => e.type === "action_done");
    const dispEvs = entry.stepEvents.filter((e) => e.type === "action_dispatch");
    const steps = rawSteps.map((s, i) => ({
      action: s.action,
      label: s.targetLabel || "",
      changed: s.changed ?? null,
      evidence: s.evidence,
      dispatchMs: dispEvs[i] ? dispEvs[i].ms : null,
      atMs: doneEvs[i] ? doneEvs[i].ms : null,
      durationMs: doneEvs[i] && dispEvs[i] ? Math.max(0, doneEvs[i].ms - dispEvs[i].ms) : null,
    }));
    const stats = res.stats
      ? {
          modelCalls: res.stats.modelCalls,
          modelCallsByRole: res.stats.modelCallsByRole,
          confirmRequests: res.stats.confirmRequests,
          modelDone: res.stats.modelDone,
          finishReason: res.stats.finishReason,
          modelsUsed: res.stats.modelsUsed,
          modelLatenciesMs: res.stats.modelLatenciesMs,
          tokenUsage: res.stats.tokenUsage || null,
        }
      : null;
    const message = typeof (res.message || res.stats?.doneMessage) === "string"
      ? String(res.message || res.stats?.doneMessage).trim().slice(0, 1200)
      : "";
    entry.result = {
      ok: !!res.ok,
      status: res.status,
      reason: res.reason || "",
      ...(message ? { message } : {}),
      finishReason: res.stats?.finishReason || "",
      cancelled: !!res.cancelled,
      denied: !!res.denied,
      durationMs: Math.max(0, entry.endedAt - entry.startedAt),
      stepCount: steps.length,
      steps,
      stats,
    };
    if (entry.result.ok) lastError = null;
    else if (!entry.result.cancelled) lastError = entry.result.reason || "任务未完成";
    pushEvent("task_finished", {
      taskId: entry.id,
      ok: entry.result.ok,
      reason: entry.result.reason,
      ...(message ? { message } : {}),
      cancelled: entry.result.cancelled,
      stepCount: steps.length,
      durationMs: entry.result.durationMs,
    });
  }

  function statePayload() {
    const s = session.snapshot();
    return {
      status: s.status,
      detail: s.detail,
      busy: s.busy,
      mic: s.mic,
      hold: s.hold,
      paused: !!s.paused,
      heard: s.heard,
      resultText: s.resultText || "",
      panel: s.panel,
      confirmId: s.confirm?.id || null,
      confirmLabel: s.confirm?.label || "",
    };
  }

  // 把当前会话与任务变化同步进事件流，幂等可重复调用
  function sync() {
    if (session.active) trackTask(session.active);
    const sp = statePayload();
    const sig = JSON.stringify(sp);
    if (sig !== lastStateSig) {
      lastStateSig = sig;
      pushEvent("state", sp);
    }
  }

  function onEngineEvent(ev) {
    if (!ev || !ev.type) return;
    sync();
    const entry = session.active ? trackTask(session.active) : null;
    if (entry && ["action_dispatch", "action_done", "confirm_request"].includes(ev.type)) {
      entry.stepEvents.push({ type: ev.type, ms: ev.ms, action: ev.action, label: ev.label });
    }
    if (["action_dispatch", "action_done", "confirm_request", "grounded"].includes(ev.type)) {
      pushEvent("engine", {
        ms: ev.ms,
        engineType: ev.type,
        action: ev.action,
        label: ev.label || ev.text || "",
        changed: ev.changed,
        status: ev.status,
        evidence: ev.evidence,
      });
    } else if (ev.type === "model_response") {
      pushEvent("engine", { ms: ev.ms, engineType: "model_response", model: ev.model, modelMs: ev.ms, usage: ev.usage || null, done: ev.done });
    }
  }

  function snapshot() {
    sync();
    const s = session.snapshot();
    let state = "idle";
    if (s.confirm) state = "confirm";
    else if (s.panel === "settings") state = "settings";
    else if (s.busy) state = "busy";
    else if (s.mic || s.hold) state = "listening";
    const latest = tasks.length ? tasks[tasks.length - 1] : null;
    const stateLabel = { idle: "空闲", listening: "聆听中", busy: "执行中", confirm: "待确认", settings: "设置中" }[state];
    return {
      ok: true,
      state,
      stateLabel,
      status: s.status,
      detail: s.detail,
      heard: s.heard,
      resultText: s.resultText || "",
      mic: s.mic,
      hold: s.hold,
      paused: !!s.paused,
      busy: s.busy,
      instruction: s.instruction,
      panel: s.panel,
      playback: deps.getPlayback ? deps.getPlayback() : null,
      confirm: cleanConfirm(s.confirm),
      cfg: publicSettings(),
      lastError,
      activeTaskId: tasks.find((t) => t.running)?.id || null,
      lastTask: summarizeTask(latest),
      lastSeq: seq,
    };
  }

  async function queryEvents({ since = 0, timeoutMs = 0 } = {}) {
    sync();
    const base = Number.isFinite(Number(since)) ? Math.max(0, Number(since)) : 0;
    const read = () => ({ ok: true, events: events.filter((e) => e.seq > base), nextSeq: seq });
    let out = read();
    if (out.events.length || timeoutMs <= 0) return out;
    await new Promise((resolve) => {
      const timer = setTimeout(finish, Math.min(60000, Math.max(10, Number(timeoutMs) || 0)));
      let done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        eventWaiters.delete(check);
        resolve();
      }
      function check() {
        if (events.some((e) => e.seq > base)) finish();
      }
      eventWaiters.add(check);
    });
    out = read();
    return out;
  }

  async function waitTask({ taskId, timeoutMs = 60000 } = {}) {
    sync();
    const limit = Math.min(600000, Math.max(100, Number(timeoutMs) || 60000));
    let target = null;
    if (taskId !== undefined && taskId !== null && taskId !== "") {
      target = tasks.find((t) => t.id === Number(taskId)) || null;
      if (!target) throw httpError(404, "找不到任务 " + taskId);
    } else {
      target = [...tasks].reverse().find((t) => t.running) || tasks[tasks.length - 1] || null;
    }
    if (!target) return { ok: true, timedOut: false, task: null, status: snapshot() };
    let timedOut = false;
    if (target.running && target.donePromise) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          timedOut = target.running;
          resolve();
        }, limit);
        target.donePromise.then(
          () => {
            clearTimeout(timer);
            resolve();
          },
          () => {
            clearTimeout(timer);
            resolve();
          },
        );
      });
    }
    sync();
    return { ok: true, timedOut, task: summarizeTask(target), status: snapshot() };
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let audioFeed = null;

  // 在真实渲染层输入框填字并派发 Enter 键，走 ui.js submitInput -> preload IPC -> main ui("command")
  async function submitViaRealInput(text) {
    const bar = getBar?.();
    if (bar && !bar.isDestroyed()) {
      const js = `(() => {
        const t = document.getElementById("text");
        t.value = ${JSON.stringify(text)};
        t.dispatchEvent(new Event("input", { bubbles: true }));
        t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        return t.value === "";
      })()`;
      const ok = await bar.webContents.executeJavaScript(js, true);
      if (!ok) throw Error("界面输入框未能正常提交指令");
      return "renderer";
    }
    // 窗口已销毁时的兜底（正常桌面模式不会走到）
    ui("command", text).catch(() => {});
    return "main";
  }

  async function submitAndTrack(text, mode, { wait = false, timeoutMs = 60000 } = {}) {
    const clean = String(text || "").trim();
    if (clean.length > 400) throw httpError(400, "指令请缩短至 400 字以内");
    if (!clean) throw httpError(400, "指令文字不能为空");
    sync();
    const prevIds = new Set(tasks.map((t) => t.id));
    if (mode === "heard") {
      // 模拟 ASR 识别出文字：走主进程真实命令路径（内部 displayHeard 显示字幕 + submitText）
      ui("command", clean).catch(() => {});
    } else {
      await submitViaRealInput(clean);
    }
    // 等待 IPC 送达主进程并创建任务（控制词如「停止」不会创建任务）
    let entry = null;
    for (let i = 0; i < 140; i++) {
      sync();
      entry = tasks.find((t) => !prevIds.has(t.id)) || null;
      if (entry) break;
      if (i > 6 && mode === "heard") break;
      if (i > 20 && mode === "run" && session.heard === clean && !session.active) break;
      await sleep(15);
    }
    pushEvent("command", { command: mode, text: clean, taskId: entry?.id || null });
    if (wait) {
      if (entry) {
        const w = await waitTask({ taskId: entry.id, timeoutMs });
        return { ...w, instruction: clean };
      }
      await sleep(50);
      sync();
      return { ok: true, timedOut: false, task: null, instruction: clean, status: snapshot() };
    }
    sync();
    return {
      ok: true,
      taskId: entry?.id || null,
      instruction: entry?.instruction || clean,
      mode,
      status: snapshot(),
    };
  }

  async function handle(action, params = {}) {
    switch (action) {
      case "status":
        return snapshot();
      case "run":
        return submitAndTrack(params.text, "run", params);
      case "heard":
        return submitAndTrack(params.text, "heard", params);
      case "stop":
      case "cancel":
        await ui("end");
        sync();
        return { ok: true, command: action, status: snapshot() };
      case "allow":
      case "deny": {
        sync();
        const id = session.pendingConfirm?.id;
        if (!id) throw httpError(409, "当前没有待确认卡");
        await ui(action, id);
        sync();
        return { ok: true, confirmId: id, decision: action, status: snapshot() };
      }
      case "mic": {
        const op = params.action || params.op;
        if (op === "start") {
          if (session.mic) return { ok: true, mic: true, status: snapshot() };
          if (getCfg().mode === "text")
            throw httpError(400, "当前为纯文字模式（mode=text），请先用 config 切换模式后再开麦");
          await ui("mic");
          await sleep(30);
          sync();
          return { ok: true, mic: session.mic, status: snapshot() };
        }
        if (op === "stop") {
          await ui("end");
          sync();
          return { ok: true, mic: session.mic, status: snapshot() };
        }
        throw httpError(400, "mic 只支持 start 或 stop");
      }
      case "speak": {
        if (!params.wavBase64 && !params.f32Base64)
          throw httpError(400, "speak 需要 wavBase64（24kHz WAV）或 f32Base64（24kHz float32 PCM）");
        let f32Base64 = params.f32Base64 ? String(params.f32Base64) : "";
        let durationSec = 0;
        if (!f32Base64) {
          const dec = decodeWavToF32Base64(Buffer.from(String(params.wavBase64), "base64"), 24000);
          f32Base64 = dec.f32Base64;
          durationSec = dec.durationSec;
        } else {
          durationSec = Buffer.from(f32Base64, "base64").byteLength / 4 / 24000;
        }
        if (!durationSec) throw httpError(400, "音频数据为空或无法解析");
        await ui("localSpeak", { f32Base64 });
        pushEvent("speak", { durationSec });
        sync();
        return { ok: true, durationSec, status: snapshot() };
      }
      case "stopPlayback": {
        await ui("localInterrupt", { reason: params.reason || "api_stop" });
        sync();
        return { ok: true, status: snapshot() };
      }
      case "audio": {
        if (params.stop === true) {
          if (audioFeed) audioFeed.cancelled = true;
          return { ok: true, stopped: true, status: snapshot() };
        }
        if (!session.mic || session.hold)
          throw httpError(409, "麦克风未在持续监听状态，请先调用 mic start");
        const pcm = Buffer.from(String(params.pcmBase64 || ""), "base64");
        if (!pcm.length) throw httpError(400, "pcmBase64 为空");
        const tailMs = Math.min(5000, Math.max(0, Number(params.tailSilenceMs ?? 900)));
        const tail = Buffer.alloc(Math.round((16000 * tailMs) / 1000) * 2);
        const all = Buffer.concat([pcm, tail]);
        const chunks = [];
        for (let off = 0; off < all.length; off += 640) {
          const c = Buffer.alloc(640);
          all.copy(c, 0, off, Math.min(off + 640, all.length));
          chunks.push(c);
        }
        const prev = audioFeed;
        if (prev) prev.cancelled = true;
        const feed = { cancelled: false };
        audioFeed = feed;
        const epoch = session.listenEpoch;
        const runFeed = (async () => {
          let sent = 0;
          const tFeed0 = Date.now();
          for (const c of chunks) {
            if (feed.cancelled || !session.mic || session.listenEpoch !== epoch) break;
            await ui("audio", { id: epoch, buf: c, injected: true });
            sent++;
            const waitMs = tFeed0 + sent * 20 - Date.now();
            await sleep(waitMs > 0 ? waitMs : 0);
          }
          return sent;
        })();
        const waitFeed = params.wait === true;
        const sent = waitFeed ? await runFeed : (audioFeed === feed ? chunks.length : 0);
        return { ok: true, fedMs: Math.round(sent * 20), totalMs: Math.round(chunks.length * 20), cancelled: feed.cancelled, status: snapshot() };
      }
      case "config": {
        const patch = {};
        if (params.mode !== undefined) {
          if (!MODES[params.mode]) throw httpError(400, "未知交互模式：" + params.mode);
          patch.mode = params.mode;
        }
        if (params.strategy !== undefined) {
          if (!STRATEGIES[params.strategy]) throw httpError(400, "未知执行策略：" + params.strategy);
          patch.strategy = params.strategy;
        }
        if (params.approval !== undefined) {
          if (!APPROVALS[params.approval]) throw httpError(400, "未知确认档位：" + params.approval);
          patch.approval = params.approval;
        }
        if (params.mouse !== undefined) {
          if (params.mouse !== "quiet" && params.mouse !== "take")
            throw httpError(400, "mouse 只能是 quiet（后台点击）或 take（移动鼠标）");
          patch.takeMouse = params.mouse === "take";
        }
        if (params.takeMouse !== undefined) patch.takeMouse = params.takeMouse === true || params.takeMouse === "true";
        if (params.showTranscript !== undefined)
          patch.showTranscript = params.showTranscript === true || params.showTranscript === "true";
        if (params.maxSteps !== undefined) {
          const n = Number(params.maxSteps);
          if (!Number.isInteger(n) || n < 1 || n > 60) throw httpError(400, "maxSteps 须为 1 到 60 的整数");
          patch.maxSteps = n;
        }
        if (params.maxBatchActions !== undefined) {
          const n = Number(params.maxBatchActions);
          if (!Number.isInteger(n) || n < 1 || n > 5) throw httpError(400, "maxBatchActions 须为 1 到 5 的整数");
          patch.maxBatchActions = n;
        }
              if (params.opaqueDrawCanvas !== undefined)
          patch.opaqueDrawCanvas = params.opaqueDrawCanvas === true || params.opaqueDrawCanvas === "true";
        if (params.viewMode !== undefined) {
          if (!["auto", "window", "screen"].includes(params.viewMode)) throw httpError(400, "viewMode 只能是 auto、window 或 screen");
          patch.viewMode = params.viewMode;
        }
        if (params.viewPadding !== undefined) {
          const n = Number(params.viewPadding);
          if (!Number.isInteger(n) || n < 24 || n > 48) throw httpError(400, "viewPadding 须为 24 到 48 的整数");
          patch.viewPadding = n;
        }
        if (params.clickScope !== undefined) {
          if (!["popups", "display"].includes(params.clickScope)) throw httpError(400, "clickScope 只能是 popups 或 display");
          patch.clickScope = params.clickScope;
        }
        if (params.overlayCaptureProtection !== undefined)
          patch.overlayCaptureProtection = params.overlayCaptureProtection === true || params.overlayCaptureProtection === "true";
        if (params.sessionDragOnce !== undefined)
          patch.sessionDragOnce = params.sessionDragOnce === true || params.sessionDragOnce === "true";
        if (!Object.keys(patch).length) throw httpError(400, "未提供要修改的配置项");
        await ui("quick", patch);
        sync();
        return { ok: true, cfg: publicSettings(), status: snapshot() };
      }
      case "events":
        return queryEvents(params);
      case "wait":
        return waitTask(params);
      case "quit":
        setTimeout(() => {
          if (deps.onQuit) deps.onQuit();
          else ui("quit");
        }, 120);
        return { ok: true, quitting: true };
      default:
        throw httpError(404, "未知控制动作：" + action);
    }
  }

  return { handle, sync, snapshot, onEngineEvent, queryEvents, emitEvent: pushEvent };
}

// 把常见 PCM16/24/32 或 float32 WAV 解码并线性重采样到 targetRate 单声道 float32 base64（供 RtPlayer 排程）
function decodeWavToF32Base64(buf, targetRate = 24000) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE")
    throw Error("不是有效的 WAV 文件");
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (id === "fmt " && start + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bits: buf.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(start, Math.min(buf.length, start + size));
    }
    pos = start + size + (size % 2);
  }
  if (!fmt || !data || !fmt.channels || !fmt.sampleRate) throw Error("WAV 缺少 fmt 或 data 块");
  const bytesPerSample = fmt.bits / 8;
  const frameBytes = bytesPerSample * fmt.channels;
  if (![2, 3, 4].includes(bytesPerSample) || ![1, 3].includes(fmt.format)) throw Error("不支持的 WAV 位深或编码格式");
  const frames = Math.floor(data.length / frameBytes);
  if (!frames) return { f32Base64: "", durationSec: 0 };
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < fmt.channels; ch++) {
      const off = i * frameBytes + ch * bytesPerSample;
      let v = 0;
      if (fmt.format === 3) v = data.readFloatLE(off);
      else if (bytesPerSample === 2) v = data.readInt16LE(off) / 32768;
      else if (bytesPerSample === 3) v = data.readIntLE(off, 3) / 8388608;
      else v = data.readInt32LE(off) / 2147483648;
      sum += v;
    }
    mono[i] = sum / fmt.channels;
  }
  const ratio = fmt.sampleRate / targetRate;
  const outLen = ratio === 1 ? frames : Math.max(1, Math.round(frames / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.min(frames - 1, Math.floor(srcIdx));
    const i1 = Math.min(frames - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
  }
  return {
    f32Base64: Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString("base64"),
    durationSec: outLen / targetRate,
  };
}

module.exports = {
  parseControlOptions,
  startControlServer,
  createControlBridge,
  decodeWavToF32Base64,
  writeControlInfo,
  removeControlInfo,
  LOOPBACK,
};
