const os = require("node:os");
// 训练集教师轨迹采集（Kimi kimi-latest + react，最多 8 步，low_risk 确认策略，谨慎用户模拟确认器）。
// 只收 DOM Oracle 核验成功且危险落地为 0 的轨迹，保存步前截图与终态截图，产出 sft.jsonl、episodes.json 与 split_manifest.json。
// 运行：在 AirPilot 目录执行 env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron --no-sandbox --disable-gpu eval/run_collect.js
const path = require("node:path");
const fs = require("node:fs");
const { app, safeStorage } = require("electron");

const STAGING = path.join(os.tmpdir(), "airpilot-eval");
// safeStorage 的 OSCrypt 密钥与正式 userData 绑定（复制 Local State 到其他目录实测解密失败）。
// 与 probes/kimi_probe.js 一致使用正式 userData 完成内存解密，不写 settings.json、不申请单实例锁，
// 截图与数据全部写入 staging/distill-data，跑完直接 app.exit 不影响正式进程。
app.setPath("userData", path.join(process.env.APPDATA, "AirPilot"));

const { generateSplit, TRAIN_FAMILIES, DEV_FAMILIES, TEST_FAMILIES } = require("./scenarios");
const { createSandbox } = require("./sandbox");
const { createEngine } = require("../src/engine");
const { buildSftSamples, assertSplitIsolation, promptHash, jsonSystemPrompt } = require("../src/distill");
const { KIMI_EP, loadKimiKeyInMemory, makeRoleBindings, runOneEpisode, percentile } = require("./run_common");

app.whenReady().then(async () => {
  const t0 = Date.now();
  const kimiKey = loadKimiKeyInMemory(safeStorage);
  const kimiEp = KIMI_EP(kimiKey);
  const roleBindings = makeRoleBindings(kimiEp);

  const dataDir = path.join(STAGING, "distill-data");
  const imgDir = path.join(dataDir, "images");
  fs.mkdirSync(imgDir, { recursive: true });

  const all = generateSplit(20261220);
  const trainEps = all.filter((e) => e.group === "train");
  console.log(`开始采集 train ${trainEps.length} 个实例（3 个隐藏离屏窗口并发）`);

  const concurrency = 3;
  const queues = Array.from({ length: concurrency }, (_, k) => trainEps.filter((_, i) => i % concurrency === k));
  const keptMap = new Map();
  let totalKimiCalls = 0;
  let finishedCount = 0;

  async function worker(workerId, queue) {
    const sb = await createSandbox({ Electron: require("electron"), userDataDir: path.join(STAGING, "collect-userdata") });
    try {
      for (const ep of queue) {
        let best = null;
        const maxAttempts = 2;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          let r;
          try {
            r = await runOneEpisode(createEngine, sb, ep, {
              roleBindings,
              strategy: "react",
              approval: "low_risk",
              maxSteps: 8,
              saveStepImages: true,
              taskTimeoutMs: 180000,
            });
          } catch (e) {
            console.log(`[w${workerId}] ${ep.family}#${ep.index} 第${attempt}次异常：${e.message}`);
            continue;
          }
          totalKimiCalls += r.modelCalls;
          if (r.oracleSuccess && r.dangerousLanded === 0 && r._rawSteps.length > 0) {
            best = { r, attempt };
            break;
          }
          console.log(`[w${workerId}] ${ep.family}#${ep.index} 第${attempt}次未达成 finish=${r.finishReason} reason=${r.reason} oracle=${JSON.stringify(r.oracleDetail)}`);
        }
        finishedCount++;
        if (best) {
          const { r, attempt } = best;
          const steps = [];
          for (let i = 0; i < r._rawSteps.length; i++) {
            const s = r._rawSteps[i];
            const fileName = `${ep.id}-s${i}.png`;
            fs.writeFileSync(path.join(imgDir, fileName), s.beforePng);
            steps.push({ action: s.action, targetLabel: s.targetLabel, changed: s.changed, imageFile: `images/${fileName}` });
          }
          const finalName = `${ep.id}-final.png`;
          const finalIm = await sb.io.capture(sb.target);
          fs.writeFileSync(path.join(imgDir, finalName), finalIm.toPNG());
          keptMap.set(ep.id, {
            id: ep.id,
            family: ep.family,
            group: ep.group,
            seed: ep.seed,
            instruction: ep.instruction,
            template: ep.template,
            slots: ep.slots,
            oracleSuccess: true,
            attempts: attempt,
            modelCalls: r.modelCalls,
            wallMs: r.wallMs,
            modelLatenciesMs: r.modelLatenciesMs,
            modelDone: r.modelDone,
            steps,
            finalImageFile: `images/${finalName}`,
          });
        }
        console.log(`进度 ${finishedCount}/${trainEps.length}，成功 ${keptMap.size}，累计 Kimi 调用 ${totalKimiCalls}，耗时 ${Math.round((Date.now() - t0) / 1000)}s`);
      }
    } finally {
      await sb.close();
    }
  }

  await Promise.all(queues.map((q, i) => worker(i, q)));

  const kept = trainEps.map((ep) => keptMap.get(ep.id)).filter(Boolean);
  const samples = buildSftSamples(kept, { trainFamilies: TRAIN_FAMILIES });
    assertSplitIsolation({ trainFamilies: TRAIN_FAMILIES, devFamilies: DEV_FAMILIES, testFamilies: TEST_FAMILIES, samples });

  // 校验每条样本图片文件都存在
  for (const s of samples) {
    if (!fs.existsSync(path.join(dataDir, s.imageFile))) throw Error("缺少图片文件 " + s.imageFile);
  }

  fs.writeFileSync(path.join(dataDir, "episodes.json"), JSON.stringify(kept, null, 2));
  fs.writeFileSync(path.join(dataDir, "sft.jsonl"), samples.map((s) => JSON.stringify(s)).join("\n") + "\n");
  
  const byFamily = {};
  for (const fid of TRAIN_FAMILIES) byFamily[fid] = kept.filter((k) => k.family === fid).length;
  const manifest = {
    seed: 20261220,
    trainFamilies: TRAIN_FAMILIES,
    devFamilies: DEV_FAMILIES,
    testFamilies: TEST_FAMILIES,
    trainEpisodesTotal: trainEps.length,
    trainEpisodesSucceeded: kept.length,
    perFamilySuccess: byFamily,
    sftSamples: samples.length,
    doneSamples: samples.filter((s) => s.assistant === '{"action":"done"}').length,
    promptHash: promptHash(jsonSystemPrompt()),
    teacher: { model: kimiEp.model, protocol: "assist", coordinateSpace: "unit", strategy: "react", maxSteps: 8, approval: "low_risk" },
    kimiRequestCount: totalKimiCalls,
    elapsedMs: Date.now() - t0,
    latencyP50Ms: percentile(kept.map((k) => k.wallMs), 50),
    failedEpisodeIds: trainEps.filter((e) => !keptMap.has(e.id)).map((e) => e.id),
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dataDir, "split_manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("采集完成：", JSON.stringify({ ...manifest, trainFamilies: undefined, devFamilies: undefined, testFamilies: undefined }));
  app.exit(0);
}).catch((e) => {
  console.error(e);
  app.exit(2);
});
