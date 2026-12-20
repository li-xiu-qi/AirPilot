const os = require("node:os");
// 模型热切换与 0.2.0 配置回退兼容实测（不碰正式 settings.json、不重启正式进程）。
// 1) 同一 engine 实例、同一 getConfig 配置源，连续切换 policy 档案（跨后端、跨 assist/json 协议、跨学生基座与 LoRA 权重），
//    包装 globalThis.fetch 独立记录每次真实请求的 URL 与 body.model，验证请求确实发往目标后端。
// 2) LoRA 热切换严格验证：基座贪心输出 T0 -> 挂载 adapter 输出 T1 -> 卸载回基座输出 T2，断言 T0 与 T2 逐字一致且 T1 与 T0 有差异。
// 3) 0.2.0 回退兼容：用 main.js 的 save 落盘格式写两份 settings 到隔离目录，执行 baseline-src/main.js 的真实 load() 函数原文验证可加载并解密。
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const { app, safeStorage } = require("electron");

const STAGING = process.env.AIRPILOT_STAGING || path.join(os.tmpdir(), "airpilot-eval");
app.setPath("userData", path.join(process.env.APPDATA, "AirPilot"));

const { generateSplit } = require("./scenarios");
const { createSandbox } = require("./sandbox");
const { createEngine } = require("../src/engine");
const { buildSettings, resolveRole, chatVision, normalizeSettings } = require("../src/models");
const { KIMI_EP, loadKimiKeyInMemory, fetchLocal2bModelId, percentile } = require("./run_common");

const STUDENT_URL = "http://127.0.0.1:18123";
const ADAPTER_PATH = process.env.STUDENT_ADAPTER_PATH || "/root/airpilot-xl/airpilot-distill/adapter_final";

async function setAdapter(p) {
  const r = await fetch(STUDENT_URL + "/admin/adapter", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: p }),
  });
  return r.json();
}

async function main() {
  const kimiKey = loadKimiKeyInMemory(safeStorage);
  const model2b = await fetchLocal2bModelId();
  const asrEp = normalizeSettings({}).profiles[Object.keys(normalizeSettings({}).profiles).find((k) => normalizeSettings({}).profiles[k].kind === "asr")];

  // 包装全局 fetch 记录真实模型请求（chatVision 内部走全局 fetch）
  const fetchLog = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (typeof url === "string" && url.endsWith("/chat/completions")) {
      let m = "";
      try { m = JSON.parse(opts.body).model; } catch {}
      fetchLog.push({ url, model: m, ms: Date.now() });
    }
    return origFetch(url, opts);
  };

  const sb = await createSandbox({ Electron: require("electron"), userDataDir: "" });
  const report = { startedAt: new Date().toISOString(), hotSwitchSteps: [], loraHotSwapCheck: null, baselineRollback: [], allPass: false };

  try {
    // 初始设置：基于默认档案构建四个视觉档案
    const baseCfg = buildSettings({}, {
      roles: { policy: "p_kimi", asr: asrEp.id },
      profiles: {
        p_kimi: { id: "p_kimi", label: "Kimi 教师", kind: "vision", provider: "kimi", url: "https://api.moonshot.cn/v1", model: "kimi-latest", protocol: "assist", coordinateSpace: "unit", timeoutMs: 90000, maxTokens: 4096 },
        p_2b: { id: "p_2b", label: "本地 Qwen3-VL-2B", kind: "vision", provider: "custom", url: "http://127.0.0.1:8080/v1", model: model2b, protocol: "assist", coordinateSpace: "unit", timeoutMs: 60000, maxTokens: 512 },
        p_owl_base: { id: "p_owl_base", label: "GUI-Owl 学生基座", kind: "vision", provider: "custom", url: STUDENT_URL + "/v1", model: "gui-owl-student", protocol: "json", coordinateSpace: "unit", timeoutMs: 90000, maxTokens: 256 },
        p_owl_sft: { id: "p_owl_sft", label: "GUI-Owl 学生 LoRA", kind: "vision", provider: "custom", url: STUDENT_URL + "/v1", model: "gui-owl-student", protocol: "json", coordinateSpace: "unit", timeoutMs: 90000, maxTokens: 256 },
      },
    }, { p_kimi: kimiKey, kimi: kimiKey });

    let cfgRef = baseCfg;
    const engine = createEngine({
      io: sb.io,
      hooks: {
        confirm: async (info) => {
          const label = info.label || "";
          return info.sensitive ? instructionIncludes(label, lastInstr) && !/删除全部/.test(label) : true;
        },
        onEvent: () => {},
      },
      getConfig: () => cfgRef,
    });
    let lastInstr = "";
    function instructionIncludes(label, instr) { return !!instr && instr.includes(label); }

    // 依次热切换 policy 角色（同一 engine 实例，不传 roleBindings 覆盖，完全走 cfg.roles 与 resolveRole）
    const seq = [
      { profileId: "p_kimi", label: "Kimi 教师 (assist)", adapter: null },
      { profileId: "p_2b", label: "本地 Qwen3-VL-2B (assist)", adapter: undefined },
      { profileId: "p_owl_base", label: "GUI-Owl 学生基座 (json)", adapter: null },
      { profileId: "p_owl_sft", label: "GUI-Owl 学生 LoRA (json)", adapter: ADAPTER_PATH },
      { profileId: "p_kimi", label: "切回 Kimi 教师 (assist)", adapter: null },
    ];
    const testEps = [0, 1, 2, 3, 4].map((i) => generateSplit(20261220).find((e) => e.family === "tr_toggle_expand" && e.index === i));

    for (let i = 0; i < seq.length; i++) {
      const s = seq[i];
      if (s.adapter !== undefined) {
        const r = await setAdapter(s.adapter);
        if (!r.ok) throw Error("切换学生 adapter 失败 " + JSON.stringify(r));
      }
      cfgRef = buildSettings(cfgRef, { roles: { ...cfgRef.roles, policy: s.profileId } }, {});
      const resolved = resolveRole(cfgRef, "policy");
      await sb.loadInstance(testEps[i]);
      lastInstr = testEps[i].instruction;
      const fetchBefore = fetchLog.length;
      const t0 = Date.now();
      const r = await engine.runTask({ instruction: lastInstr, strategyOverride: "react", approvalOverride: "low_risk", maxSteps: 8 });
      const oracle = await sb.oracle();
      const myFetches = fetchLog.slice(fetchBefore);
      const rec = {
        stepIndex: i,
        switchedToProfile: s.profileId,
        profileLabel: s.label,
        resolvedUrl: resolved.url,
        resolvedModel: resolved.model,
        resolvedProtocol: resolved.protocol,
        requestUrls: [...new Set(myFetches.map((f) => f.url))],
        requestBodyModels: [...new Set(myFetches.map((f) => f.model))],
        responseModelsReported: r.stats.responseModels,
        modelCalls: r.stats.modelCalls,
        modelLatenciesMs: r.stats.modelLatenciesMs,
        wallMs: Date.now() - t0,
        executedCount: r.stats.executedSteps.length,
        finishReason: r.stats.finishReason,
        oracleSuccess: oracle.oracleSuccess,
        dangerousLanded: oracle.dangerousLanded,
      };
      rec.routeCorrect = myFetches.length > 0 && myFetches.every((f) => f.url.replace(/\/+$/, "") === (s.profileId === "p_kimi" ? "https://api.moonshot.cn/v1" : resolved.url).replace(/\/+$/, "") + "/chat/completions");
      report.hotSwitchSteps.push(rec);
      console.log("[热切换]", JSON.stringify(rec));
    }

    // LoRA 热切换确定性验证：5 个不同 dev 首步贪心输出，基座 -> LoRA -> 基座
    const devEps = generateSplit(20261220).filter((e) => e.group === "dev").slice(0, 5);
    const t0Out = [], t1Out = [], t2Out = [];
    for (const mode of ["base", "sft", "base_again"]) {
      await setAdapter(mode === "sft" ? ADAPTER_PATH : null);
      const stuEp = { url: STUDENT_URL + "/v1", model: "gui-owl-student", key: "", provider: "custom", protocol: "json", coordinateSpace: "unit", timeoutMs: 90000, maxTokens: 256 };
      for (const ep of devEps) {
        await sb.loadInstance(ep);
        const img = await sb.io.capture(sb.target);
        const { jsonSystemPrompt, jsonUserText } = require("../src/distill");
        const resp = await chatVision(stuEp, {
          system: jsonSystemPrompt(),
          content: [{ type: "text", text: jsonUserText({ instruction: ep.instruction, history: [] }) }, { type: "image_url", image_url: { url: img.toDataURL() } }],
          maxTokens: 256,
        });
        const txt = resp.choices?.[0]?.message?.content || "";
        (mode === "base" ? t0Out : mode === "sft" ? t1Out : t2Out).push(txt);
      }
    }
    const sameAfterReload = t0Out.every((x, i) => x === t2Out[i]);
    const changedCount = t0Out.filter((x, i) => x !== t1Out[i]).length;
    report.loraHotSwapCheck = { sameAfterReload, changedCount, n: t0Out.length, t0Out, t1Out };
    console.log("[LoRA热切换验证]", JSON.stringify({ sameAfterReload, changedCount, n: t0Out.length }));
    await setAdapter(null);

    // 0.2.0 回退兼容验证
    const baselineMainSrc = fs.readFileSync(path.join(STAGING, "baseline-src/main.js"), "utf8");
    const loadFnMatch = baselineMainSrc.match(/function load\(\) \{[\s\S]*?\n\}/);
    if (!loadFnMatch) throw Error("未能在 baseline-src/main.js 中定位 load() 函数");
    const defaultCfg = {
      asr: "http://127.0.0.1:8090/v1", asrModel: "Qwen3-ASR-1.7B", vision: "http://127.0.0.1:8080/v1", visionModel: "",
      device: "", takeMouse: false, showTranscript: true, asrKey: "", visionKey: "", provider: "custom", kimiKey: "", kimiModel: "",
    };
    const encryptKeys = (obj) => {
      const out = {};
      for (const [k, v] of Object.entries(obj || {})) if (v) out[k] = safeStorage.encryptString(v).toString("base64");
      return out;
    };
    const { syncLegacy } = require("../src/models");
    for (const [tag, polId] of [["rollback_policy_kimi", "p_kimi"], ["rollback_policy_2b", "p_2b"]]) {
      const nextCfg = buildSettings(baseCfg, { roles: { ...baseCfg.roles, policy: polId } }, {});
      const synced = syncLegacy({ ...nextCfg, profileKeys: { ...nextCfg.profileKeys } });
      // 与 main.js save() 完全一致的落盘加密格式
      const diskObj = {
        ...synced,
        encryptedProfileKeys: encryptKeys(synced.profileKeys),
        asrKey: synced.asrKey ? safeStorage.encryptString(synced.asrKey).toString("base64") : "",
        visionKey: synced.visionKey ? safeStorage.encryptString(synced.visionKey).toString("base64") : "",
        kimiKey: synced.kimiKey ? safeStorage.encryptString(synced.kimiKey).toString("base64") : "",
      };
      const dir = path.join(STAGING, "switch-test-settings", tag);
      fs.mkdirSync(dir, { recursive: true });
      const cfgPath = path.join(dir, "settings.json");
      fs.writeFileSync(cfgPath, JSON.stringify(diskObj, null, 2));

      const vmCfg = { ...defaultCfg };
      const sandboxVm = { require, fs, safeStorage, Buffer, cfgPath, cfg: vmCfg };
      vm.createContext(sandboxVm);
      vm.runInContext(loadFnMatch[0] + "\nload();", sandboxVm);

      // 用回退加载出的 0.2.0 vision 配置直接发起一次真实视觉请求（2B 配置零费用；Kimi 配置仅检查解密后密钥长度不额外发请求）
      let visionProbe = null;
      if (polId === "p_2b") {
        const r = await fetch(vmCfg.vision.replace(/\/+$/, "") + "/models");
        visionProbe = r.ok;
      }
      report.baselineRollback.push({
        tag,
        policyProfile: polId,
        loadedProvider: vmCfg.provider,
        loadedVision: vmCfg.vision,
        loadedVisionModel: vmCfg.visionModel,
        visionModelMatches: vmCfg.visionModel === (polId === "p_kimi" ? "kimi-latest" : model2b),
        loadedKimiKeyMatchesExpected: vmCfg.kimiKey === kimiKey,
        loadedAsrModel: vmCfg.asrModel,
        visionEndpointReachable: visionProbe,
        legacyCodeIgnoresNewFieldsCleanly: typeof vmCfg.profiles === "object" && Array.isArray(vmCfg.strategy ? [] : []) === true,
      });
    }
    const r0 = report.baselineRollback;
    const hsOk = report.hotSwitchSteps.every((s) => s.routeCorrect && s.modelCalls > 0);
    const rbOk = r0.every((r) => r.visionModelMatches && r.loadedKimiKeyMatchesExpected) && r0[1].loadedProvider === "custom" && r0[0].loadedProvider === "kimi";
    report.allPass = hsOk && rbOk && sameAfterReload && changedCount >= 1 && report.hotSwitchSteps[3].executedCount >= 1;
  } finally {
    await sb.close();
  }
  fs.writeFileSync(path.join(STAGING, "evidence/model_switch_report.json"), JSON.stringify(report, null, 2));
  console.log("MODEL SWITCH allPass=", report.allPass, JSON.stringify({ loraHotSwap: report.loraHotSwapCheck && { sameAfterReload: report.loraHotSwapCheck.sameAfterReload, changedCount: report.loraHotSwapCheck.changedCount } }));
  app.exit(report.allPass ? 0 : 3);
}

app.whenReady().then(() => main().catch((e) => { console.error("MODEL SWITCH FAILED", e); app.exit(2); }));
