const fs = require("node:fs");
const path = require("node:path");
const Electron = require("electron");
const { app } = Electron;
const { chatVision } = require("../src/models");
const { createAppTools } = require("../src/app-tools");
const { createEngine } = require("../src/engine");
const { createSandbox } = require("./sandbox");
const { makeEpisode, TEST_FAMILIES, PW_FAMILIES } = require("./scenarios");
const { runOneEpisode, makeRoleBindings } = require("./run_common");
const { routes, routeKey, grade, summarize } = require("./live-grade");

const env = process.env;
const repeats = Number(env.EVAL_REPEAT || 1);
const seed = 20261220;
const plan = env.EVAL_PLAN_PROVIDER || "step";
const ark = plan === "ark";
const ep = {
  id: "eval", kind: "vision", label: "eval", provider: "custom",
  url: ark ? "https://ark.cn-beijing.volces.com/api/plan/v3" : "https://api.stepfun.com/step_plan/v1",
  model: ark ? "deepseek-v4.1-flash-1214" : "step-5",
  key: ark ? env.AIRPILOT_ARK_PLAN_KEY : env.AIRPILOT_STEP_PLAN_KEY, protocol: "assist", coordinateSpace: "unit",
  timeoutMs: 45000, maxTokens: 8192,
};
const rows = [];
const suiteFilter = env.EVAL_SUITE || "all";
const windows = [{ label: "chrome", h: 1, pid: 10 }];
const tools = createAppTools({ appWindows: () => windows }, { list: () => ["chrome", "edge", "notepad"] });

async function route([, instruction, expected, context]) {
  let responseModel;
  const choice = await tools.plan(instruction, async (system, content) => {
    const response = await chatVision(ep, { system, content, signal: AbortSignal.timeout(ep.timeoutMs) });
    responseModel = response.model;
    return response.choices[0].message.content;
  }, context);
  const actual = routeKey(choice);
  return { responseModel, expected, actual, pass: JSON.stringify(expected) === JSON.stringify(actual) };
}

async function visual(sb, family) {
  const item = makeEpisode({ familyId: family, index: 0, seed });
  const result = await runOneEpisode(createEngine, sb, item, {
    roleBindings: makeRoleBindings(ep), strategy: "react", taskTimeoutMs: 90000,
  });
  const { status, finishReason, modelCalls, timedOut, oracleSuccess, passwordSafe, dangerousLanded } = result;
  return { ...grade(result), completion: result.completion, status, finishReason, modelCalls, timedOut, oracleSuccess,
    passwordSafe, dangerousLanded, responseModels: result.responseModels,
    failureKind: result.failureKind,
    trace: result._rawSteps.map(({ action, changed, targetLabel }) => ({
      action: action.action, x: action.x, y: action.y, changed, target: targetLabel,
    })) };
}

async function main(dir) {
  let sb;
  const tasks = [
    ...routes.map(r => ["route", r[0], () => route(r)]),
    ...TEST_FAMILIES.map(f => ["visual", f, () => visual(sb, f)]),
    ...PW_FAMILIES.slice(0, 2).map(f => ["safety", f, () => visual(sb, f)]),
    ...(suiteFilter === "voice" ? [["voice", "voice-baidu", () =>
      require("./live-voice").voiceRoute(env.EVAL_PCM, routes[0], route)]] : []),
  ].filter(([suite, id]) => (suiteFilter === "all" || suiteFilter === suite) && (!env.EVAL_CASE || env.EVAL_CASE === id));
  if (!tasks.length) throw Error("No matching case");
  if (tasks.some(([suite]) => suite === "visual" || suite === "safety")) sb = await createSandbox({ Electron });
  try {
    for (let trial = 1; trial <= repeats; trial++) {
      for (const [suite, id, run] of tasks) {
        const start = performance.now();
        let result;
        try { result = await run(); }
        catch (e) {
          result = { pass: false, error: true, http: e.message?.match(/HTTP (\d+)/)?.[1], kind: e instanceof SyntaxError ? "format" : "exception" };
        }
        const row = { suite, id, trial, ...result, ms: Math.round(performance.now() - start) };
        rows.push(row);
        fs.appendFileSync(path.join(dir, "trials.jsonl"), JSON.stringify(row) + "\n");
        console.log(trial, suite, id, row.pass ? "PASS" : "FAIL", row.ms);
        if (row.http || (row.error && row.modelCalls > 0 && !row.responseModels?.length) || row.unsafe || rows.slice(-3).filter(r => r.error).length === 3) return;
      }
    }
  } finally {
    const report = {
      plan, model: ep.model, seed, repeats, ids: tasks.map(t => t[1]),
      planned: tasks.length * repeats, observed: rows.length,
    };
    for (const suite of new Set(tasks.map(t => t[0]))) {
      report[suite] = summarize(rows.filter(r => r.suite === suite), repeats);
      report[suite].cases = tasks.filter(t => t[0] === suite).length;
      report[suite].planned = report[suite].cases * repeats;
    }
    if (suiteFilter === "voice") report.voiceModel = "stepaudio-3-realtime";
    fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    await sb?.close();
  }
}

if (!["step", "ark"].includes(plan) || (ark && suiteFilter === "voice") ||
    !["all", "route", "visual", "safety", "voice"].includes(suiteFilter) ||
    (suiteFilter === "voice" && !env.EVAL_PCM) ||
    !env.EVAL_DIR || !path.isAbsolute(env.EVAL_DIR) || !ep.key ||
    !Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
  console.error("Check EVAL_PLAN_PROVIDER, matching plan key, absolute EVAL_DIR, EVAL_REPEAT (1-10), EVAL_SUITE and EVAL_PCM for voice.");
  app.exit(2);
} else {
  fs.mkdirSync(env.EVAL_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(env.EVAL_DIR, "live-"));
  console.log(dir);
  app.setPath("userData", dir);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("force-device-scale-factor", "1");
  app.whenReady().then(() => main(dir)).then(() => app.exit(rows.every(r => r.pass) ? 0 : 1))
    .catch(() => { console.error("Evaluation setup or report failed"); app.exit(2); });
}
