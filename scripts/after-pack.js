const fs = require("node:fs");
const path = require("node:path");

const ARCH_MAP = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64", 4: "universal" };
const KEEP_LOCALES = new Set(["zh-CN.pak", "en-US.pak"]);

function resolveArch(arch) {
  if (typeof arch === "string" && arch) return arch;
  return ARCH_MAP[arch] || "";
}

function resolveUnpackedDir(appOutDir, platform, productFilename = "AirPilot") {
  if (platform === "darwin") {
    return path.join(appOutDir, `${productFilename}.app`, "Contents", "Resources", "app.asar.unpacked");
  }
  return path.join(appOutDir, "resources", "app.asar.unpacked");
}

function prunePackOutput({ appOutDir, platform, arch, productFilename = "AirPilot", cloudOnly = false }) {
  const targetArch = resolveArch(arch);
  const removed = [];

  const localesDir = path.join(appOutDir, "locales");
  if (fs.existsSync(localesDir)) {
    for (const entry of fs.readdirSync(localesDir)) {
      if (entry.endsWith(".pak") && !KEEP_LOCALES.has(entry)) {
        const full = path.join(localesDir, entry);
        fs.rmSync(full, { force: true });
        removed.push(full);
      }
    }
  }

  const unpacked = resolveUnpackedDir(appOutDir, platform, productFilename);
  const ortBinRoot = path.join(unpacked, "node_modules", "onnxruntime-node", "bin");
  if (cloudOnly) {
    const ortRoot = path.join(unpacked, "node_modules", "onnxruntime-node");
    if (fs.existsSync(ortRoot)) {
      fs.rmSync(ortRoot, { recursive: true, force: true });
      removed.push(ortRoot);
    }
    const vadModel = path.join(unpacked, "vendor", "silero_vad.onnx");
    if (fs.existsSync(vadModel)) {
      fs.rmSync(vadModel, { force: true });
      removed.push(vadModel);
    }
  } else if (fs.existsSync(ortBinRoot)) {
    for (const abi of fs.readdirSync(ortBinRoot)) {
      const abiDir = path.join(ortBinRoot, abi);
      if (!fs.statSync(abiDir).isDirectory()) continue;
      for (const plat of fs.readdirSync(abiDir)) {
        const platDir = path.join(abiDir, plat);
        if (!fs.statSync(platDir).isDirectory()) continue;
        if (platform && plat !== platform) {
          fs.rmSync(platDir, { recursive: true, force: true });
          removed.push(platDir);
          continue;
        }
        if (targetArch && targetArch !== "universal") {
          for (const a of fs.readdirSync(platDir)) {
            const archDir = path.join(platDir, a);
            if (fs.statSync(archDir).isDirectory() && a !== targetArch) {
              fs.rmSync(archDir, { recursive: true, force: true });
              removed.push(archDir);
            }
          }
        }
      }
    }
  }

  return removed;
}

module.exports = async function afterPack(context) {
  prunePackOutput({
    appOutDir: context.appOutDir,
    platform: context.electronPlatformName,
    arch: context.arch,
    productFilename: context.packager?.appInfo?.productFilename || "AirPilot",
    cloudOnly: process.env.AIRPILOT_CLOUD_ONLY === "1",
  });
};
module.exports.prunePackOutput = prunePackOutput;
