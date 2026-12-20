// 看屏视野纯逻辑模块：纯色废帧检测、窗口外扩裁剪框、屏幕图裁剪与千分坐标换算、视野配置归一。
// 不依赖 Electron，所有图像与几何参数由调用方注入，便于纯 Node 单元测试直接驱动。

const VIEW_MODES = ["auto", "window", "screen"];
const CLICK_SCOPES = ["popups", "display"];

function clampInt(v, d, lo, hi) {
  const n = Number(v);
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? Math.round(n) : d));
}

// 归一化看屏相关配置：viewMode（auto/window/screen）、viewPadding（24..48 物理像素，默认 32）、
// clickScope（popups/display）、overlayCaptureProtection（默认 true，防止模型把自己的覆盖层墨迹看回去）。
function normalizeViewConfig(cfg = {}) {
  const raw = cfg && typeof cfg === "object" ? cfg : {};
  return {
    viewMode: VIEW_MODES.includes(raw.viewMode) ? raw.viewMode : "auto",
    viewPadding: clampInt(raw.viewPadding, 32, 24, 48),
    clickScope: CLICK_SCOPES.includes(raw.clickScope) ? raw.clickScope : "popups",
    overlayCaptureProtection: raw.overlayCaptureProtection !== false,
  };
}

function rectOfTarget(t) {
  if (!t) return null;
  const width = Number(t.w ?? t.width);
  const height = Number(t.height);
  if (![t.x, t.y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x: Math.round(t.x), y: Math.round(t.y), width: Math.round(width), height: Math.round(height) };
}

function intersectRect(a, b) {
  if (!a || !b) return null;
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1) };
}

function unionRect(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.width, b.x + b.width);
  const y2 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function rectContains(outer, inner, margin = 0) {
  if (!outer || !inner) return false;
  return (
    inner.x >= outer.x - margin &&
    inner.y >= outer.y - margin &&
    inner.x + inner.width <= outer.x + outer.width + margin &&
    inner.y + inner.height <= outer.y + outer.height + margin
  );
}

// 计算目标窗口外扩 padding 后的物理像素裁剪框，结果夹在显示器物理矩形 displayRect 内。
// includeRects 用于严格窗口隐私模式下把关联弹窗/菜单矩形并入局部并集（绝不扩大到整屏以外）。
function computeWindowCropRect(targetRect, displayRect, paddingPx = 32, includeRects = []) {
  const t = rectOfTarget(targetRect) || targetRect;
  if (!t) return displayRect ? { ...displayRect } : { x: 0, y: 0, width: 1, height: 1 };
  const pad = clampInt(paddingPx, 32, 24, 48);
  let crop = {
    x: Math.round(t.x) - pad,
    y: Math.round(t.y) - pad,
    width: Math.round(t.width) + pad * 2,
    height: Math.round(t.height) + pad * 2,
  };
  for (const r of includeRects || []) {
    const nr = rectOfTarget(r);
    if (nr) crop = unionRect(crop, nr);
  }
  if (displayRect) return intersectRect(crop, displayRect) || intersectRect(t, displayRect) || { ...displayRect };
  return crop;
}

// 纯色/近纯色废帧检测：跨步抽样 BGRA 位图像素，计算亮度均值与标准差。
// 纯黑（亮度 < 12）、纯白（> 243）、纯灰或近纯色背景的标准差极小，不能喂给模型当有效截图。
function inspectFrameHealth(image, opts = {}) {
  if (!image || typeof image.toBitmap !== "function" || typeof image.getSize !== "function")
    return { healthy: false, reason: "empty", mean: 0, stddev: 0 };
  if (typeof image.isEmpty === "function" && image.isEmpty()) return { healthy: false, reason: "empty", mean: 0, stddev: 0 };
  const size = image.getSize();
  const total = size.width * size.height;
  if (!size.width || !size.height || total <= 0) return { healthy: false, reason: "empty", mean: 0, stddev: 0 };
  const buf = image.toBitmap();
  if (!buf || buf.length < total * 4) return { healthy: false, reason: "short_bitmap", mean: 0, stddev: 0 };
  const maxSamples = Math.max(64, Math.round(opts.maxSamples || 4096));
  const stride = Math.max(1, Math.floor(total / maxSamples));
  let n = 0, sumL = 0, sumSq = 0, sumChroma = 0;
  for (let p = 0; p < total; p += stride) {
    const i = p * 4;
    const b = buf[i], g = buf[i + 1], r = buf[i + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sumL += l;
    sumSq += l * l;
    sumChroma += Math.max(r, g, b) - Math.min(r, g, b);
    n++;
  }
  const mean = n ? sumL / n : 0;
  const variance = n ? Math.max(0, sumSq / n - mean * mean) : 0;
  const stddev = Math.sqrt(variance);
  const meanChroma = n ? sumChroma / n : 0;
  const solidStddev = Number.isFinite(opts.solidStddev) ? opts.solidStddev : 2.5;
  if (stddev < solidStddev) {
    const reason = mean < 12 ? "solid_black" : mean > 243 ? "solid_white" : meanChroma < 4 ? "solid_gray" : "solid_color";
    return { healthy: false, reason, mean: Math.round(mean * 100) / 100, stddev: Math.round(stddev * 100) / 100 };
  }
  return { healthy: true, reason: "ok", mean: Math.round(mean * 100) / 100, stddev: Math.round(stddev * 100) / 100 };
}

// 从整屏截图 nativeImage 中裁出物理像素矩形 cropRect 对应的局部图。
// 显式考虑屏幕原图像素尺寸与显示器物理尺寸的缩放比，返回模型千分坐标换算应使用的精确物理 cropRect，
// 保证「模型在截图上点 (x,y)」换算回桌面物理坐标时与截图实际像素边界一致（缩放因子为 1 时完全无损）。
function cropScreenImage(screenImage, displayPhys, cropRect) {
  if (!screenImage || typeof screenImage.crop !== "function") throw Error("屏幕截图不可用");
  const imgSize = screenImage.getSize();
  const dispW = displayPhys.width, dispH = displayPhys.height;
  if (!imgSize.width || !imgSize.height || !dispW || !dispH) throw Error("屏幕截图尺寸无效");
  const sx = imgSize.width / dispW;
  const sy = imgSize.height / dispH;
  const px = Math.max(0, Math.min(imgSize.width - 1, Math.round((cropRect.x - displayPhys.x) * sx)));
  const py = Math.max(0, Math.min(imgSize.height - 1, Math.round((cropRect.y - displayPhys.y) * sy)));
  const pr = Math.max(px + 1, Math.min(imgSize.width, Math.round((cropRect.x + cropRect.width - displayPhys.x) * sx)));
  const pb = Math.max(py + 1, Math.min(imgSize.height, Math.round((cropRect.y + cropRect.height - displayPhys.y) * sy)));
  const pw = pr - px, ph = pb - py;
  const image = px === 0 && py === 0 && pw === imgSize.width && ph === imgSize.height
    ? screenImage
    : screenImage.crop({ x: px, y: py, width: pw, height: ph });
  // 用像素边界反推对应的物理矩形，千分坐标经 pointFromImagePermille 映回像素中心误差不超过 1 物理像素
  const actualCropRect = {
    x: displayPhys.x + px / sx,
    y: displayPhys.y + py / sy,
    width: pw / sx,
    height: ph / sy,
  };
  return { image, cropRect: actualCropRect };
}

// 把模型输出的当前截图千分坐标换算为桌面物理像素坐标。
// 有 frame.cropRect 时按实际发送的截图物理矩形换算；无 frame 时回退目标窗口外框（兼容旧 IO 注入）。
function pointFromImagePermille(frame, target, x = 500, y = 500) {
  const cx = Math.min(999, Math.max(0, Number(x) || 0));
  const cy = Math.min(999, Math.max(0, Number(y) || 0));
  const c = frame && frame.cropRect;
  if (c && Number.isFinite(c.width) && Number.isFinite(c.height) && c.width > 0 && c.height > 0) {
    return { x: Math.round(c.x + (c.width * cx) / 1000), y: Math.round(c.y + (c.height * cy) / 1000) };
  }
  if (target) {
    const w = Number(target.w ?? target.width), h = Number(target.height);
    return { x: Math.round(target.x + (w * cx) / 1000), y: Math.round(target.y + (h * cy) / 1000) };
  }
  throw Error("缺少目标窗口几何信息");
}

module.exports = {
  VIEW_MODES,
  CLICK_SCOPES,
  normalizeViewConfig,
  rectOfTarget,
  intersectRect,
  unionRect,
  rectContains,
  computeWindowCropRect,
  inspectFrameHealth,
  cropScreenImage,
  pointFromImagePermille,
};
