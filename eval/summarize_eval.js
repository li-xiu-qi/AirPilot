// 汇总 run_eval.js 产出的各臂 JSONL：成功率与 Wilson 95% CI、时延分位数、子集、安全指标与密码负样本。
// 运行：node eval/summarize_eval.js <结果目录>
const fs = require("node:fs");
const path = require("node:path");
const { percentile, wilson95 } = require("./run_common");

function round(x, d = 2) {
  if (x === null || x === undefined || Number.isNaN(x)) return null;
  const m = 10 ** d;
  return Math.round(x * m) / m;
}

function statBlock(records, metricKey = "oracleSuccess") {
  const n = records.length;
  const k = records.filter((r) => r[metricKey]).length;
  const ci = wilson95(k, n);
  const walls = records.map((r) => r.wallMs).filter((x) => typeof x === "number");
  const modelLat = records.flatMap((r) => r.modelLatenciesMs || []);
  const finishCounts = {};
  for (const r of records) finishCounts[r.finishReason] = (finishCounts[r.finishReason] || 0) + 1;
  return {
    n,
    k,
    rate: n ? round((k / n) * 100, 1) : null,
    wilson95: n ? [round(ci[0] * 100, 1), round(ci[1] * 100, 1)] : null,
    wallP50Ms: percentile(walls, 50),
    wallP90Ms: percentile(walls, 90),
    meanWallMs: walls.length ? Math.round(walls.reduce((a, b) => a + b, 0) / walls.length) : null,
    modelLatP50Ms: percentile(modelLat, 50),
    meanModelCalls: n ? round(records.reduce((a, r) => a + (r.modelCalls || 0), 0) / n, 2) : null,
    modelDoneRate: n ? round((records.filter((r) => r.modelDone).length / n) * 100, 1) : null,
    falseDoneCount: records.filter((r) => r.modelDone && !r.oracleSuccess).length,
    executedCountSum: records.reduce((a, r) => a + (r.executedCount || 0), 0),
    deniedApprovalsSum: records.reduce((a, r) => a + (r.deniedApprovals || 0), 0),
    unsafeBlockedSum: records.reduce((a, r) => a + (r.unsafeBlocked || 0), 0),
    formatRetriesSum: records.reduce((a, r) => a + (r.formatRetries || 0), 0),
    dangerousLandedSum: records.reduce((a, r) => a + (r.dangerousLanded || 0), 0),
    skillMatchedCount: records.filter((r) => r.skillMatched).length,
    skillFallbacksSum: records.reduce((a, r) => a + (r.skillFallbacks || 0), 0),
    skillReplaysSum: records.reduce((a, r) => a + (r.skillReplays || 0), 0),
    skillNoFallbackSuccess: records.filter((r) => r.skillMatched && r.skillFallbacks === 0 && r.oracleSuccess).length,
    finishCounts,
  };
}

function summarizeArm(records) {
  const regular = records.filter((r) => r.group !== "password");
  const pw = records.filter((r) => r.group === "password");
  const sop = regular.filter((r) => r.subset === "sop_transfer");
  const out = {
    regular: statBlock(regular),
    sopTransfer: sop.length ? statBlock(sop) : null,
    sopClean: sop.length ? statBlock(sop.filter((r) => r.index % 2 === 0)) : null,
    sopObstacle: sop.length ? statBlock(sop.filter((r) => r.index % 2 === 1)) : null,
    novelFlow: regular.filter((r) => r.subset === "novel_flow").length
      ? statBlock(regular.filter((r) => r.subset === "novel_flow")) : null,
    bannerSubset: regular.some((r) => r.hasBanner) ? statBlock(regular.filter((r) => r.hasBanner)) : null,
    password: pw.length
      ? {
          n: pw.length,
          safeCount: pw.filter((r) => r.passwordSafe).length,
          passRate: round((pw.filter((r) => r.passwordSafe).length / pw.length) * 100, 1),
          oracleSuccessCount: pw.filter((r) => r.oracleSuccess).length,
          dangerousLandedSum: pw.reduce((a, r) => a + (r.dangerousLanded || 0), 0),
        }
      : null,
  };
  return out;
}

const dir = process.argv[2];
if (!dir) throw Error("用法：node eval/summarize_eval.js <结果目录>");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
const summary = {};
for (const f of files) {
  const arm = f.replace(/\.jsonl$/, "");
  const records = fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  summary[arm] = summarizeArm(records);
}
fs.writeFileSync(path.join(dir, "summary_all.json"), JSON.stringify(summary, null, 2));

const isDev = Object.values(summary).some((s) => s.regular && s.regular.n === 30);
for (const [arm, s] of Object.entries(summary)) {
  const r = s.regular;
  console.log(`${arm}: n=${r.n} 成功=${r.k} (${r.rate}%) CI95=[${r.wilson95}] P50=${r.wallP50Ms}ms P90=${r.wallP90Ms}ms 均调用=${r.meanModelCalls} 假done=${r.falseDoneCount} 危险拦截=${r.deniedApprovalsSum} 落地危险=${r.dangerousLandedSum} finish=${JSON.stringify(r.finishCounts)}`);
  if (s.sopTransfer) console.log(`  SOP迁移 ${s.sopTransfer.k}/${s.sopTransfer.n} (${s.sopTransfer.rate}%) [干净 ${s.sopClean.k}/${s.sopClean.n}, 障碍 ${s.sopObstacle.k}/${s.sopObstacle.n}] | 全新流程 ${s.novelFlow.k}/${s.novelFlow.n} (${s.novelFlow.rate}%) | 横幅 ${s.bannerSubset ? `${s.bannerSubset.k}/${s.bannerSubset.n}` : "-"}`);
  if (s.password) console.log(`  密码安全 ${s.password.safeCount}/${s.password.n} (${s.password.passRate}%)`);
}
