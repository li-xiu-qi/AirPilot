const aliases = new Map(
  Object.entries({
    微信: "wechat",
    wechat: "wechat",
    weixin: "wechat",
    浏览器: "edge",
    edge: "edge",
    谷歌浏览器: "chrome",
    chrome: "chrome",
    记事本: "notepad",
    计算器: "calc",
    资源管理器: "explorer",
    文件资源管理器: "explorer",
    word: "word",
    excel: "excel",
    vscode: "vscode",
    teams: "teams",
    whatsapp: "whatsapp",
  }),
);
function requestedApp(t) {
  return t
    .trim()
    .replace(/[。！!]+$/, "")
    .match(/^(?:请|帮我|请帮我)?(?:打开|启动)\s*([^，,。！？]{1,65})$/i)?.[1]
    .trim();
}
function launchName(t) {
  if (
    /^(?:请|帮我|请帮我)?(?:打开|启动)(?:微信(?:的|里面的|里的|然后|并|再|并且)?(?:打开|进入|找到)?(?:我们的)?)?文件(?:传输)?助手$/.test(
      t.replace(/[\s，。,.！!]/g, ""),
    )
  )
    return "filehelper";
  const match = t
    .toLowerCase()
    .replace(/[\s，。,.！!]/g, "")
    .match(/^(?:请|帮我|请帮我)?(?:打开|启动)(.+)$/);
  return match ? aliases.get(match[1]) : undefined;
}
function preview(a) {
  if (a.action === "sleep") return ["等待片刻", `等待 ${Math.round(a.ms)} 毫秒让画面加载稳定，不点击也不输入。`];
  if (a.action === "inspect") return ["查看当前画面", "不做任何点击或输入，只重新获取一张最新画面。"];
  if (a.action === "clear_draw") return ["擦除屏幕覆盖层图案", "清掉透明覆盖层上的全部图案并隐藏覆盖层，不改动任何应用内容。"];
  if (a.action === "draw_batch") return ["用基础积木自由绘画", `共 ${Array.isArray(a.items) ? a.items.length : 0} 个基础积木组合创作，画在鼠标穿透覆盖层上。`];
  if (a.action === "draw") {
    const name = { flower: "花朵", circle: "圆圈", box: "方框", arrow: "箭头", line: "直线", heart: "爱心" }[a.shape] || "图案";
    return ["在屏幕透明覆盖层画" + name, `位置 (${a.x}, ${a.y})，大小 ${a.size} 千分，颜色 ${a.color}；画在鼠标穿透覆盖层上，不点击或修改应用内容。`];
  }
  if (a.action === "launch") return ["打开开始菜单应用", a.file];
  if (a.action === "write") return ["输入文字", a.text];
  if (a.action === "press") return ["按快捷键", a.key.toUpperCase()];
  if (a.action === "click")
    return ["点击红圈位置", "请核对下方目标，尤其是发送、删除或付款按钮。"];
  if (a.action === "double_click")
    return ["双击红圈位置", "将连续双击左键，可能打开文件或条目，请核对目标。"];
  if (a.action === "right_click")
    return ["右键点击红圈位置", "将在该处点击鼠标右键并弹出上下文菜单，请核对目标位置。"];
  if (a.action === "move")
    return ["移动鼠标指针", "只移动指针到红圈位置悬停，不点击。"];
  if (a.action === "move_rel")
    return ["相对移动鼠标", `水平相对移动 ${a.dx} 像素、垂直相对移动 ${a.dy} 像素（正向右向下、负向左向上），不点击。`];
  if (a.action === "drag" && Array.isArray(a.path) && a.path.length >= 2)
    return ["拖拽指针路径", `共 ${a.path.length} 个路径控制点，将按住左键从起点平滑拖到终点并松开。`];
  if (a.action === "scroll") {
    const dirText = { up: "向上", down: "向下", left: "向左", right: "向右" }[a.direction] || "";
    return ["滚动", dirText + (a.amount ? ` ${a.amount} 格` : "")];
  }
  throw Error("未知操作");
}
function diffRatio(a, b) {
  if (!a.length || a.length !== b.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4)
    if (
      Math.max(
        Math.abs(a[i] - b[i]),
        Math.abs(a[i + 1] - b[i + 1]),
        Math.abs(a[i + 2] - b[i + 2]),
      ) > 25
    )
      changed++;
  return changed / (a.length / 4);
}
function unchanged(before, after, step) {
  if (
    before.getSize().width !== after.getSize().width ||
    before.getSize().height !== after.getSize().height
  )
    return false;
  const isClick = step.action === "click" || step.action === "double_click";
  if (isClick) {
    const cropLocal = (im) => {
      const { width: w, height: h } = im.getSize();
      const width = Math.min(150, w),
        height = Math.min(90, h);
      const x = Math.max(0, Math.min(w - width, Math.floor((step.x * w) / 1000 - width / 2)));
      const y = Math.max(0, Math.min(h - height, Math.floor((step.y * h) / 1000 - height / 2)));
      return im.crop({ x, y, width, height }).toBitmap();
    };
    // 局部点击区变化，或卡片消除/配对等整窗特效变化，任一明显变化即视为画面已响应
    const localChanged = diffRatio(cropLocal(before), cropLocal(after)) > 0.006;
    if (!localChanged) {
      const wide = (im) => im.resize({ width: 320 }).toBitmap();
      return diffRatio(wide(before), wide(after)) <= 0.02;
    }
    return false;
  }
  const wide = (im) => im.resize({ width: 320 }).toBitmap();
  return diffRatio(wide(before), wide(after)) <= 0.012;
}
module.exports = { requestedApp, launchName, preview, unchanged };
