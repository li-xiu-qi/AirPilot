#!/usr/bin/env node
// AirPilot 本地 CLI：控制已用 --control-port 启动的真实桌面客户端。
// 纯 Node 运行（无需 Electron），连接 127.0.0.1 回环控制服务，自动从 userData/control.json 读取端口与 token。
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");

const HELP = `用法：node cli.js [连接选项] <命令> [参数]

连接选项：
  --url http://127.0.0.1:<port>   完整控制服务地址
  --port <port>                   控制端口（token 自动从 control.json 读取，或配合 --token）
  --token <token>                 Bearer token（默认自动读取）
  --user-data <目录>              客户端 userData 目录（默认读 AIRPILOT_USER_DATA 或 %APPDATA%\\AirPilot）

命令：
  status                                查看当前状态、字幕、确认卡、最近任务与最近报错
  run "<指令>" [--wait] [--timeout ms]  像输入框打字回车一样提交真实任务（send 为别名）
  heard "<文字>" [--wait]               显示识别字幕并按真实命令路径提交
  stop | cancel                         立即急停当前任务（同 Esc / 停止按钮）
  allow | deny                          允许 / 拒绝当前确认卡
  mic start | mic stop                  开 / 关麦克风持续监听
  events [--since n] [--timeout ms]     读取增量事件（--timeout 大于 0 时长轮询等新事件）
  wait [--task id] [--timeout ms]       等待任务结束，返回步骤、每步耗时与失败原因
  config [--approval always|low_risk|session] [--mouse quiet|take]
         [--take-mouse true|false] [--mode 模式] [--strategy 策略]
         [--max-steps n] [--max-batch-actions n] [--transcript true|false]
                                        热切换确认档位、鼠标模式等（也支持 key=value 写法）
  quit                                  优雅退出客户端

通用选项：
  --compact      输出紧凑单行 JSON
  --exit-code    当任务结果 ok=false（如被拒绝、模型未完成）时退出码返回 2
  --help, -h     显示本帮助

退出码：0 = 控制命令执行成功（任务本身成败看返回 JSON 中 task.ok / lastTask.ok）；
        1 = 连接、鉴权、参数或控制命令失败（例如当前没有确认卡时执行 allow）；2 = 配合 --exit-code 任务未完成。`;

const VALUE_FLAGS = new Set([
  "--url",
  "--port",
  "--token",
  "--user-data",
  "--timeout",
  "--since",
  "--task",
  "--approval",
  "--mouse",
  "--take-mouse",
  "--mode",
  "--strategy",
  "--max-steps",
  "--max-batch-actions",
  "--transcript",
]);

function parseCliArgs(argv = []) {
  const options = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "-h") {
      options.help = true;
      continue;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq !== -1) {
        options[tok.slice(2, eq)] = tok.slice(eq + 1);
        continue;
      }
      if (VALUE_FLAGS.has(tok)) {
        if (i + 1 >= argv.length) throw Error("缺少参数值：" + tok);
        options[tok.slice(2)] = argv[++i];
        continue;
      }
      options[tok.slice(2)] = true;
      continue;
    }
    positionals.push(tok);
  }
  const command = positionals.shift() || "";
  return { command, args: positionals, options };
}

function defaultUserData(env = process.env) {
  if (env.AIRPILOT_USER_DATA) return path.resolve(env.AIRPILOT_USER_DATA);
  if (process.platform === "win32" && env.APPDATA) return path.join(env.APPDATA, "AirPilot");
  return path.join(os.homedir(), ".config", "AirPilot");
}

function resolveConnection(options = {}, env = process.env) {
  const userData = options["user-data"] ? path.resolve(options["user-data"]) : defaultUserData(env);
  let info = null;
  try {
    info = JSON.parse(fs.readFileSync(path.join(userData, "control.json"), "utf8"));
  } catch {}

  let port = options.port || env.AIRPILOT_CONTROL_PORT || "";
  if (info && (!port || Number(port) === Number(info.port))) port = info.port;

  let url = options.url || env.AIRPILOT_CONTROL_URL || "";
  if (!url && port) url = `http://127.0.0.1:${port}`;
  if (!url)
    throw Error("未找到控制服务地址：请先用 --control-port=<端口> 启动 AirPilot，或用 --port / --url / --user-data 指定连接");

  let token = "";
  if (options.token !== undefined) token = String(options.token);
  else if (env.AIRPILOT_CONTROL_TOKEN !== undefined) token = String(env.AIRPILOT_CONTROL_TOKEN);
  else if (info && Number(port) === Number(info.port)) token = info.token || "";

  return { url: url.replace(/\/+$/, ""), token, userData };
}

function boolOption(v, name) {
  if (v === true || v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  throw Error(name + " 只接受 true 或 false");
}

function buildRequest(command, args, options) {
  const timeoutMs = options.timeout !== undefined ? Number(options.timeout) : undefined;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0))
    throw Error("--timeout 必须是非负毫秒数");

  switch (command) {
    case "status":
      return { method: "GET", path: "/status" };
    case "run":
    case "send": {
      const text = args.join(" ").trim();
      if (!text) throw Error('用法：node cli.js run "<指令>" [--wait]');
      return { method: "POST", path: "/run", body: { text, wait: options.wait === true, timeoutMs: timeoutMs || 60000 } };
    }
    case "heard": {
      const text = args.join(" ").trim();
      if (!text) throw Error('用法：node cli.js heard "<识别文字>" [--wait]');
      return { method: "POST", path: "/heard", body: { text, wait: options.wait === true, timeoutMs: timeoutMs || 60000 } };
    }
    case "stop":
      return { method: "POST", path: "/stop", body: {} };
    case "cancel":
      return { method: "POST", path: "/cancel", body: {} };
    case "allow":
      return { method: "POST", path: "/allow", body: {} };
    case "deny":
      return { method: "POST", path: "/deny", body: {} };
    case "mic": {
      const action = args[0];
      if (action !== "start" && action !== "stop") throw Error("用法：node cli.js mic start 或 mic stop");
      return { method: "POST", path: "/mic", body: { action } };
    }
    case "events": {
      const since = options.since !== undefined ? Number(options.since) : 0;
      if (!Number.isFinite(since) || since < 0) throw Error("--since 必须是非负整数");
      const q = new URLSearchParams({ since: String(since), timeoutMs: String(timeoutMs || 0) });
      return { method: "GET", path: "/events?" + q.toString() };
    }
    case "wait":
      return {
        method: "POST",
        path: "/wait",
        body: {
          taskId: options.task !== undefined ? Number(options.task) : null,
          timeoutMs: timeoutMs || 60000,
        },
      };
    case "config": {
      const body = {};
      for (const raw of args) {
        const eq = raw.indexOf("=");
        if (eq <= 0) throw Error("config 位置参数须为 key=value，收到：" + raw);
        body[raw.slice(0, eq)] = raw.slice(eq + 1);
      }
      if (options.approval !== undefined) body.approval = options.approval;
      if (options.mouse !== undefined) body.mouse = options.mouse;
      if (options["take-mouse"] !== undefined) body.takeMouse = boolOption(options["take-mouse"], "--take-mouse");
      if (options.mode !== undefined) body.mode = options.mode;
      if (options.strategy !== undefined) body.strategy = options.strategy;
      if (options["max-steps"] !== undefined) body.maxSteps = Number(options["max-steps"]);
      if (options["max-batch-actions"] !== undefined) body.maxBatchActions = Number(options["max-batch-actions"]);
      if (options.transcript !== undefined) body.showTranscript = boolOption(options.transcript, "--transcript");
      return { method: "POST", path: "/config", body };
    }
    case "quit":
      return { method: "POST", path: "/quit", body: {} };
    default:
      throw Error("未知命令：" + (command || "(空)"));
  }
}

async function runCli(argv = process.argv.slice(2), io = {}) {
  const out = io.stdout || process.stdout;
  const errOut = io.stderr || process.stderr;
  const env = io.env || process.env;
  const parsed = parseCliArgs(argv);
  if (parsed.options.help || parsed.command === "help") {
    out.write(HELP + "\n");
    return 0;
  }
  try {
    const reqSpec = buildRequest(parsed.command, parsed.args, parsed.options);
    const conn = resolveConnection(parsed.options, env);
    const headers = {};
    if (reqSpec.body !== undefined) headers["content-type"] = "application/json";
    if (conn.token) headers.authorization = "Bearer " + conn.token;
    const serverTimeout = Number(parsed.options.timeout || reqSpec.body?.timeoutMs || 0);
    const fetchTimeout = Math.max(15000, serverTimeout + 15000);
    const res = await fetch(conn.url + reqSpec.path, {
      method: reqSpec.method,
      headers,
      body: reqSpec.body !== undefined ? JSON.stringify(reqSpec.body) : undefined,
      signal: AbortSignal.timeout(fetchTimeout),
    });
    let data;
    const raw = await res.text();
    try {
      data = JSON.parse(raw);
    } catch {
      throw Error(`控制端返回非 JSON（HTTP ${res.status}）`);
    }
    if (!res.ok || data.ok === false) {
      errOut.write(`AirPilot 控制命令失败（HTTP ${res.status}）：${data.error || raw}\n`);
      return 1;
    }
    out.write(JSON.stringify(data, null, parsed.options.compact ? 0 : 2) + "\n");
    if (parsed.options["exit-code"]) {
      const t = data.task || data.lastTask;
      if (t && t.running === false && t.ok === false) return 2;
    }
    return 0;
  } catch (e) {
    errOut.write("AirPilot CLI 错误：" + (e?.cause?.code || e?.message || String(e)) + "\n");
    if (parsed.command && !parsed.options.help && /未知命令/.test(e?.message || "")) errOut.write(HELP + "\n");
    return 1;
  }
}

if (require.main === module) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write("AirPilot CLI 错误：" + (e?.message || String(e)) + "\n");
      process.exitCode = 1;
    },
  );
}

module.exports = { parseCliArgs, resolveConnection, buildRequest, runCli, HELP };
