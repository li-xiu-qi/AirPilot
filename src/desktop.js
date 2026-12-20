// 跨平台桌面抽象入口：按 process.platform 路由到 platform/ 下对应平台驱动。
// Windows 行为原样迁移至 platform/win32.js；macOS 与 Linux 分别走 platform/darwin.js、platform/linux.js。
const { loadDriver } = require("./platform");

module.exports = { ...loadDriver(process.platform) };
