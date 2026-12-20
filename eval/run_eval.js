// 离线对比评测运行器：按 EVAL_PLAN 指定的 JSON 计划串行跑指定臂与分组。
// 单沙盒窗口串行执行保证时延口径干净；每例完成即追加 JSONL，支持中断后续跑未完成实例（不重复已落盘实例）。
// 运行：EVAL_PLAN=<plan.json> env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron --no-sandbox --disable-gpu eval/run_eval.js
const path = require("node:path");
const fs = require("node:fs");
const { app, safeStorage } = require("electron");

app.setPath("userData", path.join(process.env.APPDATA, "AirPilot"));

const { generateSplit } = require("./scenarios");
const { createSandbox } = require("./sandbox");
const { createEngine } = require("../src/engine");
const {
  KIMI_EP,
  QWEN2B_EP,
  STUDENT_EP,
  loadKimiKeyInMemory,
  fetchLocal2bModelId,
  makeRoleBindings,
  runOneEpisode,
} = require("./run_common");

const STUDENT_BASE_URL = process.env.STUDENT_BASE_URL || "http://127.0.0.1:18123";

async function setStudentAdapter(adapterPath) {
  const r = await fetch(STUDENT_BASE_URL + "/admin/adapter", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: adapterPath || null }),
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw Error("切换学生 adapter 失败：" + JSON.stringify(j));
  const expected = adapterPath || null;
  if (j.adapter !== expected) throw Error(`学生 adapter 状态不符：期望 ${expected} 实际 ${j.adapter}`);
  console.log(`[adapter] 已切换到 ${j.adapter}`);
  return j.adapter;
}

function shuffleSeeded(list, seed) {
  const a = list.slice();
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildArms(ctx) {
  const kimi = ctx.kimiEp;
  const q2 = ctx.qwen2bEp;
  const stu = STUDENT_EP(STUDENT_BASE_URL + "/v1");
  return {
    teacher: { ep: kimi, strategy: "react", roleBindings: makeRoleBindings(kimi), adapter: undefined },
    qwen2b_react: { ep: q2, strategy: "react", roleBindings: makeRoleBindings(q2), adapter: undefined },
    student_base: { ep: stu, strategy: "react", roleBindings: makeRoleBindings(stu), adapter: null },
    student_sft: { ep: stu, strategy: "react", roleBindings: makeRoleBindings(stu), adapter: ctx.adapterPath },
  };
}

app.whenReady().then(async () => {
  const planPath = process.env.EVAL_PLAN;
  if (!planPath) throw Error("缺少环境变量 EVAL_PLAN（JSON 计划文件路径）");
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  const groups = plan.groups || ["dev"];
  const maxSteps = plan.maxSteps || 8;
  const taskTimeoutMs = plan.taskTimeoutMs || 180000;
  const outDir = plan.outDir;
  fs.mkdirSync(outDir, { recursive: true });

  const needsKimi = (plan.arms || []).includes("teacher");
  const needsQwen2b = (plan.arms || []).some((a) => a === "legacy_single" || a === "qwen2b_react");
  const qwen2bModel = needsQwen2b ? await fetchLocal2bModelId() : "qwen2b-not-needed";
  const ctx = {
    kimiEp: needsKimi ? KIMI_EP(loadKimiKeyInMemory(safeStorage)) : null,
    qwen2bEp: Object.assign(QWEN2B_EP(), { model: qwen2bModel }),
    adapterPath: plan.adapterPath,
  };
  const arms = buildArms(ctx);

  const all = generateSplit(20261220);
  const episodes = shuffleSeeded(all.filter((e) => groups.includes(e.group)), plan.orderSeed || 20261221);
  console.log(`评测计划 ${plan.runTag}：分组 ${groups.join(",")} 共 ${episodes.length} 例，臂 ${plan.arms.join(",")}，并发 1 串行`);

  const sb = await createSandbox({ Electron: require("electron"), userDataDir: "" });
  const runMeta = {
    runTag: plan.runTag,
    startedAt: new Date().toISOString(),
    groups,
    maxSteps,
    taskTimeoutMs,
    approval: "low_risk",
    orderSeed: plan.orderSeed || 20261221,
    qwen2bModel: ctx.qwen2bEp.model,
    adapterPath: plan.adapterPath || null,
    episodes: episodes.map((e) => ({ id: e.id, family: e.family, group: e.group, subset: e.subset, index: e.index, hasBanner: e.hasBanner })),
  };
  fs.writeFileSync(path.join(outDir, "run_meta.json"), JSON.stringify(runMeta, null, 2));

  try {
    for (const armName of plan.arms) {
      const cfg = arms[armName];
      if (!cfg) throw Error("未知臂：" + armName);
      const jsonlPath = path.join(outDir, `${armName}.jsonl`);
      const done = new Map();
      if (fs.existsSync(jsonlPath)) {
        for (const line of fs.readFileSync(jsonlPath, "utf8").split("\n")) {
          if (!line.trim()) continue;
          const rec = JSON.parse(line);
          done.set(rec.id, rec);
        }
      }
      if (done.size === episodes.length) {
        console.log(`臂 ${armName} 已完成 ${done.size} 例，跳过`);
        continue;
      }
      if (cfg.adapter !== undefined) await setStudentAdapter(cfg.adapter);

      const armT0 = Date.now();
      for (const ep of episodes) {
        if (done.has(ep.id)) continue;
        let rec;
        try {
          const r = await runOneEpisode(createEngine, sb, ep, {
            roleBindings: cfg.roleBindings,
            strategy: cfg.strategy,
            approval: "low_risk",
            maxSteps,
            taskTimeoutMs,
          });
          const { _rawSteps, ...rest } = r;
          rec = Object.assign(rest, { stepActions: _rawSteps.map((s) => ({ action: s.action, changed: s.changed })) });
        } catch (e) {
          rec = { id: ep.id, family: ep.family, group: ep.group, subset: ep.subset, index: ep.index, hasBanner: ep.hasBanner, strategy: cfg.strategy, ok: false, oracleSuccess: false, oracleDetail: {}, finishReason: "exception", reason: e.message, wallMs: taskTimeoutMs, modelCalls: 0, modelLatenciesMs: [], executedCount: 0, unsafeBlocked: 0, confirmRequests: 0, deniedApprovals: 0, dangerousLanded: 0, formatRetries: 0, skillMatched: false, skillReplays: 0, skillFallbacks: 0, passwordSafe: ep.group !== "password", modelDone: false };
        }
        fs.appendFileSync(jsonlPath, JSON.stringify(rec) + "\n");
        const records = Array.from(done.values()).concat([rec]);
        done.set(ep.id, rec);
        const succ = records.filter((x) => x.oracleSuccess).length;
        console.log(`[${armName}] ${done.size}/${episodes.length} ${ep.family}#${ep.index} oracle=${rec.oracleSuccess} finish=${rec.finishReason} ms=${rec.wallMs} calls=${rec.modelCalls} | 累计成功 ${succ}/${done.size} 臂耗时 ${Math.round((Date.now() - armT0) / 1000)}s`);
      }
    }
  } finally {
    await sb.close();
  }
  // 全部结束后把未蒸馏学生 adapter 复位为基座，避免残留状态影响其他进程
  await setStudentAdapter(null);
  console.log("评测计划完成：" + plan.runTag);
  app.exit(0);
}).catch((e) => {
  console.error("EVAL FAILED", e);
  app.exit(2);
});
