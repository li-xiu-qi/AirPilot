#!/usr/bin/env node
// AirPilot 跨平台本地模型后台托管脚本（纯 Node.js，零第三方依赖）。
// 支持 doctor / list / start <recipe> / stop [recipe|all] / status / logs <recipe>。
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const DEFAULT_RECIPES_PATH = path.join(__dirname, "recipes.json");

function defaultStateDir() {
  return process.env.AIRPILOT_LOCAL_MODELS_DIR || path.join(os.tmpdir(), "airpilot-local-models");
}

function loadRecipes(recipesPath = DEFAULT_RECIPES_PATH) {
  const raw = JSON.parse(fs.readFileSync(recipesPath, "utf8"));
  return raw && typeof raw.recipes === "object" ? raw.recipes : {};
}

function whichBinary(bin, platform = process.platform) {
  const cmd = platform === "win32" ? "where" : "which";
  const r = spawnSync(cmd, [bin], { encoding: "utf8", windowsHide: true });
  if (r.status === 0 && r.stdout) {
    return r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
  }
  return null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function pidFile(stateDir, id) {
  return path.join(stateDir, `${id}.json`);
}

function logFile(stateDir, id) {
  return path.join(stateDir, `${id}.log`);
}

function readState(stateDir, id) {
  try {
    return JSON.parse(fs.readFileSync(pidFile(stateDir, id), "utf8"));
  } catch {
    return null;
  }
}

function writeState(stateDir, id, obj) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(pidFile(stateDir, id), JSON.stringify(obj, null, 2), "utf8");
}

function removeState(stateDir, id) {
  try {
    fs.unlinkSync(pidFile(stateDir, id));
  } catch {}
}

function expandArgs(args, env = process.env) {
  return args.map((a) => String(a).replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, k) => env[k] || ""));
}

async function probeHealth(url, timeoutMs = 1500) {
  if (!url) return false;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        res.resume();
        finish(res.statusCode >= 200 && res.statusCode < 400);
      });
      req.on("timeout", () => {
        req.destroy();
        finish(false);
      });
      req.on("error", () => finish(false));
    } catch {
      finish(false);
    }
  });
}

async function waitForHealth(url, { timeoutMs = 30000, intervalMs = 500, pid } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pid && !isPidAlive(pid)) return { ready: false, exited: true };
    if (await probeHealth(url, 1500)) return { ready: true, exited: false };
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ready: false, exited: false };
}

function doctor({ recipesPath = DEFAULT_RECIPES_PATH, platform = process.platform } = {}) {
  const recipes = loadRecipes(recipesPath);
  const bins = [...new Set(Object.values(recipes).map((r) => r.bin).filter(Boolean))];
  const runtimes = {};
  for (const b of bins) {
    const sample = Object.values(recipes).find((r) => r.bin === b);
    runtimes[b] = {
      installed: !!whichBinary(b, platform),
      path: whichBinary(b, platform),
      installHint: sample?.installHints?.[platform] || sample?.installHints?.linux || "",
    };
  }
  const totalRamGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  return { platform, totalRamGb, runtimes, recipeCount: Object.keys(recipes).length };
}

async function startRecipe(id, opts = {}) {
  const recipes = loadRecipes(opts.recipesPath);
  const recipe = recipes[id];
  if (!recipe) throw Error(`未知配方：${id}（可用：${Object.keys(recipes).join(", ")}）`);

  const stateDir = opts.stateDir || defaultStateDir();
  const existing = readState(stateDir, id);
  if (existing && isPidAlive(existing.pid)) {
    return { ok: true, alreadyRunning: true, id, pid: existing.pid, logPath: logFile(stateDir, id) };
  }

  const env = { ...process.env, ...(recipe.env || {}), ...(opts.env || {}) };
  for (const reqKey of recipe.requiredEnv || []) {
    if (!env[reqKey]) {
      throw Error(`配方 ${id} 需要环境变量 ${reqKey}。${recipe.notes || ""}`);
    }
  }

  const binPath = opts.skipWhich ? recipe.bin : whichBinary(recipe.bin);
  if (!binPath) {
    const hint = recipe.installHints?.[process.platform] || "";
    throw Error(`未检测到运行环境「${recipe.bin}」。${hint ? "安装参考：" + hint : ""}`);
  }

  fs.mkdirSync(stateDir, { recursive: true });
  const lp = logFile(stateDir, id);
  const outFd = fs.openSync(lp, "a");

  const cmd = expandArgs(recipe.command, env);
  const exe = path.isAbsolute(binPath) ? binPath : cmd[0];
  const child = spawn(exe, cmd.slice(1), {
    detached: true,
    cwd: path.isAbsolute(binPath) ? path.dirname(binPath) : undefined,
    stdio: ["ignore", outFd, outFd],
    env,
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(outFd);

  const info = {
    id,
    name: recipe.name,
    role: recipe.role,
    pid: child.pid,
    port: recipe.port,
    healthUrl: recipe.healthUrl,
    logPath: lp,
    startedAt: new Date().toISOString(),
  };
  writeState(stateDir, id, info);

  if (opts.wait !== false && recipe.healthUrl) {
    const w = await waitForHealth(recipe.healthUrl, {
      timeoutMs: opts.waitTimeoutMs || 60000,
      intervalMs: opts.waitIntervalMs || 250,
      pid: child.pid,
    });
    if (!w.ready) {
      return {
        ok: !w.exited,
        ready: false,
        exited: w.exited,
        id,
        pid: child.pid,
        logPath: lp,
        message: w.exited ? "进程启动后已退出，请查看日志" : "进程已在后台启动，但健康检查暂未就绪（可能正在下载或加载模型），可用 status / logs 观察",
      };
    }
  }
  return { ok: true, ready: true, id, pid: child.pid, port: recipe.port, logPath: lp };
}

function stopRecipe(id, opts = {}) {
  const stateDir = opts.stateDir || defaultStateDir();
  const st = readState(stateDir, id);
  if (!st) return { ok: true, id, stopped: false, reason: "未记录运行状态" };
  let stopped = false;
  if (isPidAlive(st.pid)) {
    try {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(st.pid), "/T", "/F"], { windowsHide: true });
      } else {
        try {
          process.kill(-st.pid, "SIGTERM");
        } catch {
          process.kill(st.pid, "SIGTERM");
        }
      }
      stopped = true;
    } catch {}
  }
  removeState(stateDir, id);
  return { ok: true, id, pid: st.pid, stopped };
}

async function getStatus(opts = {}) {
  const recipes = loadRecipes(opts.recipesPath);
  const stateDir = opts.stateDir || defaultStateDir();
  const rows = [];
  for (const [id, r] of Object.entries(recipes)) {
    const st = readState(stateDir, id);
    const alive = st ? isPidAlive(st.pid) : false;
    const healthy = alive && r.healthUrl ? await probeHealth(r.healthUrl, 800) : false;
    rows.push({
      id,
      name: r.name,
      role: r.role,
      port: r.port,
      running: alive,
      healthy,
      pid: alive ? st.pid : null,
      logPath: st ? st.logPath : null,
    });
  }
  return rows;
}

function readLogs(id, opts = {}) {
  const stateDir = opts.stateDir || defaultStateDir();
  const lp = logFile(stateDir, id);
  if (!fs.existsSync(lp)) return "";
  const lines = fs.readFileSync(lp, "utf8").split(/\r?\n/);
  return lines.slice(-(opts.tail || 60)).join("\n");
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || "list";
  const arg = argv[1];
  if (cmd === "doctor") {
    const d = doctor();
    console.log(JSON.stringify(d, null, 2));
    return;
  }
  if (cmd === "list") {
    const recipes = loadRecipes();
    for (const [id, r] of Object.entries(recipes)) {
      console.log(`${id.padEnd(28)} [${r.role}] port=${r.port}  ${r.name} (建议内存 >= ${r.minRamGb}GB)`);
    }
    return;
  }
  if (cmd === "start") {
    if (!arg) throw Error("用法：node scripts/local-models/manage.js start <recipe>");
    const res = await startRecipe(arg, { wait: !argv.includes("--no-wait") });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (cmd === "stop") {
    if (!arg || arg === "all") {
      const recipes = loadRecipes();
      const out = Object.keys(recipes).map((id) => stopRecipe(id));
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(JSON.stringify(stopRecipe(arg), null, 2));
    return;
  }
  if (cmd === "status") {
    console.log(JSON.stringify(await getStatus(), null, 2));
    return;
  }
  if (cmd === "logs") {
    if (!arg) throw Error("用法：node scripts/local-models/manage.js logs <recipe>");
    console.log(readLogs(arg));
    return;
  }
  throw Error(`未知子命令：${cmd}（支持：doctor | list | start | stop | status | logs）`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}

module.exports = {
  loadRecipes,
  doctor,
  startRecipe,
  stopRecipe,
  getStatus,
  readLogs,
  probeHealth,
  isPidAlive,
};
