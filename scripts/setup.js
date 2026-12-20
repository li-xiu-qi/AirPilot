#!/usr/bin/env node
// AirPilot 交互式引导安装与配置向导（纯 Node.js，零外部依赖）。
// 面向新手一步步完成：网络镜像建议 -> 选择云端 DeepSeek 或本地 llama.cpp Qwen4 -> 生成用户配置文件。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const { stdin: input, stdout: output } = require("node:process");
const { doctor } = require("./local-models/manage");

function defaultUserConfigPath() {
  if (process.env.AIRPILOT_USER_DATA) {
    return path.join(process.env.AIRPILOT_USER_DATA, "settings.json");
  }
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "AirPilot", "settings.json");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "AirPilot", "settings.json");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "AirPilot", "settings.json");
}

function loadTemplate() {
  const p = path.join(__dirname, "..", "config.example.json");
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

async function runWizard() {
  let bufferedLines = null;
  if (!input.isTTY) {
    const raw = fs.readFileSync(0, "utf8");
    bufferedLines = raw.split(/\r?\n/);
  }
  const rl = bufferedLines ? null : readline.createInterface({ input, output });
  const ask = async (prompt) => {
    if (bufferedLines) {
      output.write(prompt);
      const ans = bufferedLines.length ? bufferedLines.shift() : "";
      output.write(ans + "\n");
      return ans;
    }
    return rl.question(prompt);
  };
  try {
    console.log("\n=== AirPilot 新手引导向导 ===\n");
    const doc = doctor();
    console.log(`检测到系统：${doc.platform} | 内存：${doc.totalRamGb} GB | llama-server：${doc.runtimes["llama-server"]?.installed ? "已安装" : "未安装"}\n`);

    const mirrorAns = (await ask("1) 是否需要中国大陆镜像源加速提示？(Y/n): ")).trim().toLowerCase();
    const useChinaMirror = mirrorAns !== "n" && mirrorAns !== "no";
    if (useChinaMirror) {
      console.log("\n已记录国内镜像推荐：");
      console.log('  - npm / Electron：$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" ; npm ci --registry=https://registry.npmmirror.com');
      console.log('  - 模型下载（HF）：$env:HF_ENDPOINT="https://hf-mirror.com"\n');
    }

    console.log("2) 请选择看屏幕干活的视觉模型方案：");
    console.log("   [1] 云端 DeepSeek（deepseek-flash，最省心，适合所有电脑）");
    console.log("   [2] 本地 llama.cpp 跑 Qwen4（免费离线，建议内存 >= 24GB）");
    const choice = (await ask("请输入选项 [1/2]（默认 1）: ")).trim() || "1";

    const cfg = loadTemplate();
    const targetPath = defaultUserConfigPath();
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    } catch {}

    const merged = {
      ...cfg,
      ...existing,
      profiles: { ...(cfg.profiles || {}), ...(existing.profiles || {}) },
      roles: { ...(cfg.roles || {}), ...(existing.roles || {}) },
    };

    if (choice === "2") {
      merged.roles.policy = "qwen4-local";
      if (!doc.runtimes["llama-server"]?.installed) {
        console.log(`\n提示：本机尚未检测到 llama-server，请先安装：${doc.runtimes["llama-server"]?.installHint}`);
      }
      console.log("已将默认视觉模型切换为本地 Qwen4（http://127.0.0.1:8080/v1）。");
      console.log("启动本地视觉模型命令：npm run models -- start vlm-qwen4");
    } else {
      merged.roles.policy = "deepseek";
      console.log("\n已选择默认 DeepSeek 云端视觉模型（deepseek-flash）。");
      console.log("请设置环境变量 DEEPSEEK_API_KEY，或在启动 AirPilot 后点击齿轮 -> 模型 -> 管理 填入并加密保存 API Key。");
    }

    const writeAns = (await ask(`\n3) 是否将配置写入 ${targetPath}？(Y/n): `)).trim().toLowerCase();
    if (writeAns !== "n" && writeAns !== "no") {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, JSON.stringify(merged, null, 2), "utf8");
      console.log(`已保存配置：${targetPath}`);
    } else {
      console.log("已跳过写入配置文件。");
    }

    console.log("\n引导完成！下一步运行 `npm start`（或直接双击 Releases 下载的 AirPilot.exe）即可开始使用。\n");
  } finally {
    rl?.close();
  }
}

if (require.main === module) {
  if (process.argv.includes("--check")) {
    const doc = doctor();
    const tpl = loadTemplate();
    console.log(JSON.stringify({ ok: true, configPath: defaultUserConfigPath(), defaultPolicy: tpl.roles?.policy, doctor: doc }, null, 2));
    process.exit(0);
  }
  runWizard().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}

module.exports = { defaultUserConfigPath, loadTemplate };
