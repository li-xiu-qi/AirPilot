// 平台驱动注册与解析：按 process.platform 选择对应驱动，不跨平台预加载 native 库。
const DRIVER_MODULES = Object.freeze({
  win32: "./win32",
  darwin: "./darwin",
  linux: "./linux",
});

function loadDriver(platform = process.platform, { requireFn = require } = {}) {
  if (!Object.hasOwn(DRIVER_MODULES, platform))
    throw Error("不支持的操作系统平台：" + String(platform));
  return requireFn(DRIVER_MODULES[platform]);
}

module.exports = { DRIVER_MODULES, loadDriver };
