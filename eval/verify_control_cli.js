// 本地 CLI 控制模式的真实 Electron 离屏集成测试。
// 通过 --selftest + AIRPILOT_SMOKE_RUNNER=eval/verify_control_cli.js 运行：
// 真实 BrowserWindow + 真实 ui.js/preload IPC + DuplexSession + engine + 真实子进程 node cli.js，
// 桌面 IO 全部 mock（不碰物理键鼠、真实前台窗口或正式 settings.json）。
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  { nativeImage } = require("electron"),
  { execFile } = require("node:child_process"),
  { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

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
}) => {
  assert.equal(control?.enabled, true, "控制模式必须已开启");
  const srv = control.server();
  assert(srv, "控制服务器必须已启动");
  assert.equal(srv.server.address().address, "127.0.0.1", "只监听 127.0.0.1");
  const base = srv.url;
  const token = srv.token;
  const userData = app.getPath("userData");
  const infoFile = path.join(userData, "control.json");
  assert(fs.existsSync(infoFile), "control.json 必须写入 userData");
  const infoDisk = JSON.parse(fs.readFileSync(infoFile, "utf8"));
  assert.equal(infoDisk.port, srv.port);
  assert.equal(infoDisk.token, token);

  const nodeExe = process.env.NODE_EXE || "node";
  const cliFile = path.join(__dirname, "..", "src", "cli.js");
  const js = (code) => bar.webContents.executeJavaScript(code, true);

  // 走真实子进程调用 cli.js；默认用 --user-data 自动发现端口与 token
  async function cli(...args) {
    const argv = [cliFile, "--user-data", userData, ...args];
    try {
      const { stdout, stderr } = await execFileAsync(nodeExe, argv, {
        timeout: 30000,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "" },
      });
      return { code: 0, stdout, stderr, json: stdout.trim() ? JSON.parse(stdout) : null };
    } catch (e) {
      return {
        code: e.code || 1,
        stdout: e.stdout || "",
        stderr: e.stderr || "",
        json: e.stdout && e.stdout.trim().startsWith("{") ? JSON.parse(e.stdout) : null,
      };
    }
  }

  async function poll(fn, label = "条件", tries = 200) {
    for (let i = 0; i < tries; i++) {
      if (await fn()) return;
      await wait(50);
    }
    const domHeard = await js("document.getElementById('heard')?.textContent").catch(() => "?");
    throw Error(
      `等待超时：${label} · 当前状态 ${session.status} / ${session.detail} · session.heard=${JSON.stringify(session.heard)} · dom.heard=${JSON.stringify(domHeard)} · showTranscript=${getCfg().showTranscript}`,
    );
  }

  // 模拟目标窗口与桌面 IO
  const win = { h: 901, pid: 42, label: "Browser", title: "Demo" };
  let passwordField = false;
  const ops = [];
  Object.assign(desktop, {
    active: () => win.h,
    identify: () => win,
    check: (t) => {
      if (!t || t.h !== win.h) throw Error("操作目标发生变化");
    },
    focus: () => {},
    apply: (t, a) => {
      if (passwordField && (a.action === "write" || ["backspace", "delete", "ctrl+x", "ctrl+v"].includes(a.key)))
        throw Error("密码框禁止输入");
      ops.push({ ...a });
      if (a.action === "click" && ops.filter(op => op.action === "click").length === 1) {
        // The first confirmed click opens a new view. Later clicks exercise the unchanged screen.
        signalImage(require("electron").nativeImage.createFromBitmap(Buffer.alloc(96 * 64 * 4, 255), { width: 96, height: 64 }));
      }
    },
    field: async () => {
      if (passwordField) throw Error("当前焦点是密码框");
      return "edit:demo";
    },
    pointer: () => ({ x: 0, y: 0 }),
    busy: () => false,
  });
  signalImage(nativeImage.createFromBuffer(Buffer.alloc(64 * 64 * 4, 180), { width: 64, height: 64 }));

  // 本机模拟视觉模型服务（OpenAI 兼容 JSON 协议）
  let responder = null;
  let scenarioCalls = 0;
  const chatCalls = [];
  const setResponder = (fn) => {
    responder = fn;
    scenarioCalls = 0;
  };
  const modelServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "ctl-vl" }] }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        chatCalls.push(body);
        if (body.messages?.[0]?.content === require("../src/task-review").prompt) {
          return res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: {
            content: JSON.stringify({ status: "completed", evidence: "模拟目标已显示" }),
          } }] }));
        }
        const out = { ...(responder ? responder(body, ++scenarioCalls) : { action: "done", status: "completed" }) };
        const delayMs = out.__delayMs || 0;
        delete out.__delayMs;
        const payload = {
          model: "ctl-vl",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(out) } }],
        };
        const reply = () => {
          if (!res.writableEnded) res.end(JSON.stringify(payload));
        };
        if (delayMs) setTimeout(reply, delayMs);
        else reply();
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => modelServer.listen(0, "127.0.0.1", r));
  const localBase = `http://127.0.0.1:${modelServer.address().port}/v1`;

  const tStart = Date.now();
  const mark = (label) => console.log(`[ctl-e2e ${((Date.now() - tStart) / 1000).toFixed(1)}s] ${label}`);

  try {
    // 把视觉模型角色指向本机模拟端点，仅使用当前临时 userData 的配置
    const baseCfg = getCfg();
    setCfg(
      normalizeSettings({
        ...baseCfg,
        mode: "full_duplex",
        strategy: "react",
        approval: "always",
        takeMouse: false,
        roles: { ...baseCfg.roles, policy: "local-vision"},
        profiles: {
          ...baseCfg.profiles,
          "local-vision": {
            ...baseCfg.profiles["local-vision"],
            url: localBase,
            model: "ctl-vl",
            protocol: "json",
            coordinateSpace: "unit",
            timeoutMs: 15000,
          },
        },
      }),
    );

    // 1. 鉴权与来源边界：裸 HTTP 请求不带 token / 错 token / 外部 Origin 均被拒
    assert.equal((await fetch(base + "/status")).status, 401);
    assert.equal((await fetch(base + "/status", { headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.equal(
      (await fetch(base + "/status", { headers: { authorization: "Bearer " + token, origin: "https://evil.example.com" } })).status,
      403,
    );
    const badTokenCli = await new Promise((resolve) => {
      execFile(nodeExe, [cliFile, "--url", base, "--token", "bad", "status"], (err, stdout, stderr) => {
        resolve({ code: err ? err.code : 0, stdout, stderr });
      });
    });
    assert.equal(badTokenCli.code, 1, "错误 token 时 CLI 必须非零退出");

    // 2. status：公开配置不含密钥字段，初始空闲
    const st = await cli("status");
    assert.equal(st.code, 0, st.stderr);
    assert.equal(st.json.ok, true);
    assert.equal(st.json.state, "idle");
    assert.equal(st.json.cfg.approval, "always");
    assert(!("profileKeys" in st.json.cfg) && !("kimiKey" in st.json.cfg), "status 不暴露密钥字段");

    // config 热切换鼠标模式与确认档位
    const cfgRes = await cli("config", "--approval", "low_risk", "--mouse", "take");
    assert.equal(cfgRes.code, 0, cfgRes.stderr);
    assert.equal(cfgRes.json.cfg.approval, "low_risk");
    assert.equal(cfgRes.json.cfg.takeMouse, true, "mouse=take 切换为移动鼠标");
    const badCfg = await cli("config", "--approval", "not-a-mode");
    assert.equal(badCfg.code, 1, "非法配置档位必须报错退出 1");
    const backCfg = await cli("config", "approval=always", "mouse=quiet");
    assert.equal(backCfg.code, 0, backCfg.stderr);
    assert.equal(backCfg.json.cfg.takeMouse, false);

    mark("1/2 status、鉴权与 config 通过");
    // 3. run：走真实输入框回车 -> preload IPC -> 主进程 command -> 引擎 -> 确认卡显示
    setResponder((body, n) => (n === 1 ? { action: "click", x: 300, y: 400 } : { action: "done", status: "completed" }));
    const r1 = await cli("run", "点击确定按钮");
    assert.equal(r1.code, 0, r1.stderr);
    const taskId1 = r1.json.taskId;
    assert(Number.isInteger(taskId1) && taskId1 > 0, "run 必须返回 taskId");
    assert.equal(await js("document.getElementById('text').value"), "", "真实回车后输入框自动清空");

    await poll(() => js("document.getElementById('permit').checkVisibility()"), "确认卡真实显示在 DOM 上");
    assert.equal(await js("document.getElementById('heard').textContent"), "点击确定按钮", "浮条字幕显示当前指令");
    assert.equal(await js("document.getElementById('transcript').checkVisibility()"), true, "字幕条可见");
    assert.equal(await js("document.getElementById('status').textContent"), "待确认", "状态胶囊显示待确认");
    assert.equal(ops.filter((o) => o.action === "click").length, 0, "未点允许前 click 不得落地");

    // events：读取事件流能看到状态与确认请求事件
    const evRes = await cli("events", "--since", "0");
    assert.equal(evRes.code, 0);
    assert(evRes.json.events.some((e) => e.type === "task_started" && e.taskId === taskId1));
    assert(evRes.json.events.some((e) => e.type === "engine" && e.engineType === "confirm_request"));
    assert(!JSON.stringify(evRes.json).includes("data:image/png"), "事件流不塞 base64 大图");

    // 长轮询 events：先挂起，后台执行 allow 后被新事件唤醒
    const sinceNow = evRes.json.nextSeq;
    const longPollPromise = fetch(`${base}/events?since=${sinceNow}&timeoutMs=8000`, {
      headers: { authorization: "Bearer " + token },
    }).then((r) => r.json());
    await wait(250);
    const al = await cli("allow");
    assert.equal(al.code, 0, al.stderr);
    assert.equal(al.json.decision, "allow");
    const lp = await longPollPromise;
    assert(lp.events.some((e) => e.type === "state" && e.confirmId === null), "长轮询在确认卡关闭后及时返回");

    const w1 = await cli("wait", "--task", String(taskId1));
    assert.equal(w1.code, 0, w1.stderr);
    assert.equal(w1.json.task.ok, true, JSON.stringify(w1.json.task));
    assert.equal(w1.json.task.stepCount, 1, "确认后执行 1 步点击");
    assert.equal(w1.json.task.steps[0].action.action, "click");
    assert.equal(typeof w1.json.task.steps[0].durationMs, "number", "每步动作带耗时");
    assert(w1.json.task.durationMs >= 0);
    assert(ops.some((o) => o.action === "click"), "允许后点击真实进入 desktop.apply");
    assert.equal(await js("document.getElementById('permit').checkVisibility()"), false, "任务结束确认卡关闭");

    // allow 在无确认卡时报错退出码 1
    const alEmpty = await cli("allow");
    assert.equal(alEmpty.code, 1);
    assert(/没有待确认卡/.test(alEmpty.stderr));

    mark("3 run/allow/events/wait 通过");
    // 4. deny：拒绝确认卡，动作不落地，wait 返回未完成原因
    setResponder(() => ({ action: "press", key: "enter" }));
    const r2 = await cli("send", "按回车提交");
    assert.equal(r2.code, 0, r2.stderr);
    const pressBefore = ops.filter((o) => o.action === "press").length;
    await poll(() => js("document.getElementById('permit').checkVisibility()"), "回车确认卡显示");
    const dn = await cli("deny");
    assert.equal(dn.code, 0, dn.stderr);
    const w2 = await cli("wait", "--task", String(r2.json.taskId));
    assert.equal(w2.json.task.ok, false, "拒绝后任务结果为未完成");
    assert(/拒绝/.test(w2.json.task.reason), "返回失败原因：" + w2.json.task.reason);
    assert.equal(ops.filter((o) => o.action === "press").length, pressBefore, "被拒绝的回车不落地");
    const stAfterDeny = await cli("status");
    assert(/拒绝/.test(stAfterDeny.json.lastError || ""), "status 的 lastError 记录最近失败原因");

    mark("4 deny 通过");
    // 5. heard：显示识别字幕并走真实命令路径（不往输入框写文字）
    setResponder(() => ({ action: "done", status: "completed" }));
    await cli("config", "--approval", "low_risk");
    const hd = await cli("heard", "把页面往下滚动一点");
    assert.equal(hd.code, 0, hd.stderr);
    await poll(() => js("document.getElementById('heard').textContent").then((v) => v === "把页面往下滚动一点"), "heard 字幕出现在界面");
    assert.equal(await js("document.getElementById('text').value"), "", "heard 不往输入框塞字");
    const wh = await cli("wait", "--task", String(hd.json.taskId));
    assert.equal(wh.json.task.ok, true, JSON.stringify(wh.json.task));

    mark("5 heard 通过");
    // 6. stop 急停：慢模型推理期间界面显示「执行中」与停止按钮，stop 立即停手
    setResponder(() => ({ __delayMs: 6000, action: "done" }));
    const r3 = await cli("run", "执行一个耗时任务");
    assert.equal(r3.code, 0);
    await poll(
      () => js("document.getElementById('status').textContent === '执行中' && document.getElementById('stopBtn').checkVisibility()"),
      "执行中状态胶囊与停止按钮显示",
    );
    const sp = await cli("stop");
    assert.equal(sp.code, 0, sp.stderr);
    assert.equal(sp.json.status.busy, false, "stop 后立即退出 busy");
    const w3 = await cli("wait", "--task", String(r3.json.taskId), "--timeout", "5000");
    assert.equal(w3.json.timedOut, false, "被急停任务立即结束不挂起");
    assert.equal(w3.json.task.cancelled || w3.json.task.ok === false, true);
    const cn = await cli("cancel");
    assert.equal(cn.code, 0, "cancel 命令同样可用");

    mark("6 stop 急停通过");

    // 6.5 恢复条人话提示与按钮显隐：后台点击无反应才出现「接管鼠标」，窗口切走只给「继续」，拒绝后不弹失败恢复条
    await cli("config", "approval=low_risk", "mouse=quiet", "maxSteps=8");
    setResponder(() => ({ action: "click", x: 300, y: 400 }));
    const rn = await cli("run", "连续点击方块");
    assert.equal(rn.code, 0);
    const wn = await cli("wait", "--task", String(rn.json.taskId), "--timeout", "15000");
    assert.equal(wn.json.timedOut, false);
    assert.equal(wn.json.task.reason, "后台点击没反应，要不要接管鼠标？", JSON.stringify(wn.json.task));
    await poll(() => js("document.getElementById('recovery').checkVisibility()"), "无反应恢复条显示");
    assert.equal(await js("document.getElementById('recoveryText').textContent"), "后台点击没反应，要不要接管鼠标？");
    assert.equal(await js("document.getElementById('takeover_once').checkVisibility()"), true, "后台无反应时才露出接管鼠标按钮");
    assert.equal(await js("document.getElementById('status').textContent"), "点击没反应");

    let forceWinSwitch = true;
    desktop.check = (t) => {
      if (forceWinSwitch || !t || t.h !== win.h) throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    };
    const rWin = await cli("run", "在窗口里点一下");
    assert.equal(rWin.code, 0);
    const wWin = await cli("wait", "--task", String(rWin.json.taskId), "--timeout", "15000");
    assert.equal(wWin.json.timedOut, false);
    assert.equal(wWin.json.task.reason, "窗口切走了，继续吗？", JSON.stringify(wWin.json.task));
    await poll(
      () => js("document.getElementById('recoveryText').textContent === '窗口切走了，继续吗？'"),
      "窗口切走恢复文案上屏",
    );
    assert.equal(await js("document.getElementById('takeover_once').checkVisibility()"), false, "窗口切走不引导接管鼠标");
    assert.equal(await js("document.getElementById('retry').textContent"), "继续");
    forceWinSwitch = false;
    desktop.check = (t) => {
      if (!t || t.h !== win.h) throw Error("操作目标发生变化");
    };
    await cli("config", "approval=always");
    setResponder(() => ({ action: "press", key: "enter" }));
    const rd0 = await cli("run", "按回车提交一次");
    await poll(() => js("document.getElementById('permit').checkVisibility()"), "用于验证拒绝不弹恢复条的确认卡");
    await cli("deny");
    await cli("wait", "--task", String(rd0.json.taskId), "--timeout", "15000");
    await poll(() => !session.active, "拒绝任务完全结束");
    assert.equal(await js("document.getElementById('recovery').checkVisibility()"), false, "用户主动点拒绝后不弹失败恢复条");

    mark("6.5 分类恢复条 DOM 提示与按钮显隐通过");
    // 7. 密码框保护在 CLI 驱动下依然生效：确认后仍 0 字符写入
    passwordField = true;
    await cli("config", "--approval", "always");
    setResponder((body, n) => (n === 1 ? { action: "write", text: "mySecretPwd" } : { action: "done", status: "completed" }));
    const rp = await cli("run", "输入密码内容");
    assert.equal(rp.code, 0);
    await poll(() => js("document.getElementById('permit').checkVisibility()"), "输入确认卡出现");
    await cli("allow");
    const wp = await cli("wait", "--task", String(rp.json.taskId), "--timeout", "15000");
    assert.equal(wp.json.timedOut, false, "密码拦截反馈后模型第二步结束，不挂起确认卡");
    assert.equal(ops.filter((o) => o.action === "write").length, 0, "即使点了允许，密码框依然 0 字符写入");
    assert(wp.json.task.steps.every((s) => s.action.action !== "write"), "执行步骤中无 write 落地");
    passwordField = false;

    mark("7 密码框通过");
    // 8. mic start / mic stop：fake 音频设备下开麦，声波条显示，关麦后隐藏
    const ms = await cli("mic", "start");
    assert.equal(ms.code, 0, ms.stderr);
    await poll(() => js("document.getElementById('waveBars').checkVisibility()"), "开麦后声波条在界面显示");
    const micOn = await cli("status");
    assert.equal(micOn.json.mic, true);
    assert.equal(micOn.json.state, "listening");
    const mstop = await cli("mic", "stop");
    assert.equal(mstop.code, 0);
    await poll(() => js("document.getElementById('waveBars').checkVisibility()").then((v) => v === false), "关麦后声波条隐藏");
    assert.equal(session.mic, false);

    mark("8 mic 通过");
    // 9. run --wait 一步等到结果（本地单步滚动规则不依赖模型）
    setResponder(() => ({ action: "done", status: "completed" }));
    const rw = await cli("run", "往下滚动", "--wait", "--timeout", "15000");
    assert.equal(rw.code, 0, rw.stderr);
    assert.equal(rw.json.timedOut, false);
    assert(rw.json.task, "run --wait 返回任务结构结果");

    console.log("verify_control_cli: 全部真实 Electron UI + CLI 断言通过");
  } finally {
    modelServer.closeAllConnections?.();
    modelServer.close();
  }
};
