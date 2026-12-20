// 屏幕覆盖层矢量笔迹生成（纯 Node 模块，不依赖 Electron）。
// 大模型只需给出形状、千分位置、尺寸、颜色与花瓣数，本地用平滑曲线生成逐笔动画的笔迹点列。

const DRAW_SHAPES = ["flower", "circle", "box", "arrow", "line", "heart"];
// 基础绘图积木：供 draw_batch 组合创作，自由形状与颜色，不含任何预制成品模板
const BUILDING_SHAPES = ["circle", "ellipse", "line", "polyline", "pen", "polygon", "rect"];
const MAX_BATCH_ITEMS = 240;

const DRAW_COLORS = {
  pink: "#ff6fa5",
  red: "#ee4b5b",
  orange: "#ff8a3d",
  yellow: "#ffc233",
  green: "#3aa856",
  blue: "#3a86ff",
  purple: "#9b5de5",
  brown: "#9c6644",
  cyan: "#00b8c4",
  gray: "#6b7280",
  black: "#2d3142",
};

const COLOR_ALIASES = {
  pink: "pink", rose: "pink", sakura: "pink",
  "粉色": "pink", "粉红": "pink", "粉红色": "pink", "桃粉": "pink", "樱花粉": "pink", "玫瑰粉": "pink", "粉": "pink", "桃红": "pink",
  red: "red", crimson: "red",
  "红色": "red", "红": "red", "大红": "red", "正红": "red", "朱红": "red",
  orange: "orange", coral: "orange",
  "橙色": "orange", "橘色": "orange", "橘黄": "orange", "橙": "orange", "橘": "orange",
  yellow: "yellow", gold: "yellow", golden: "yellow",
  "黄色": "yellow", "黄": "yellow", "金黄": "yellow", "金黄色": "yellow", "金色": "yellow", "暖黄": "yellow",
  green: "green", lime: "green",
  "绿色": "green", "绿": "green", "翠绿": "green", "草绿": "green", "嫩绿": "green",
  blue: "blue", skyblue: "blue",
  "蓝色": "blue", "蓝": "blue", "天蓝": "blue", "天空蓝": "blue", "湖蓝": "blue", "宝蓝": "blue", "浅蓝": "blue",
  purple: "purple", violet: "purple", lavender: "purple",
  "紫色": "purple", "紫": "purple", "薰衣草紫": "purple",
  brown: "brown", coffee: "brown",
  "棕色": "brown", "褐色": "brown", "咖啡色": "brown", "咖啡": "brown", "棕": "brown",
  cyan: "cyan", teal: "cyan",
  "青色": "cyan", "青": "cyan", "青绿": "cyan",
  gray: "gray", grey: "gray",
  "灰色": "gray", "灰": "gray",
  black: "black", dark: "black",
  "黑色": "black", "黑": "black", "深灰": "black",
};

// 积木创作额外支持的常见 CSS 色名与中文色名（预设 draw 仍只用原 11 色与 COLOR_ALIASES）
const EXTRA_BATCH_COLORS = {
  white: "#ffffff", ivory: "#fffff0", cream: "#fff8dc", beige: "#f5f5dc", snow: "#fffafa",
  lightpink: "#ffb6c1", hotpink: "#ff69b4", deeppink: "#ff1493", salmon: "#fa8072", darksalmon: "#e9967a",
  crimson: "#dc143c", maroon: "#800000", firebrick: "#b22222", tomato: "#ff6347",
  gold: "#ffd700", khaki: "#f0e68c", lightyellow: "#ffffe0", palegoldenrod: "#eee8aa",
  skyblue: "#87ceeb", lightblue: "#add8e6", paleturquoise: "#afeeee", deepskyblue: "#00bfff",
  dodgerblue: "#1e90ff", royalblue: "#4169e1", navy: "#000080", midnightblue: "#191970", steelblue: "#4682b4",
  lightgreen: "#90ee90", limegreen: "#32cd32", forestgreen: "#228b22", seagreen: "#2e8b57", darkgreen: "#006400",
  olive: "#808000", turquoise: "#40e0d0", aquamarine: "#7fffd4", mint: "#98ff98",
  violet: "#ee82ee", orchid: "#da70d6", plum: "#dda0dd", magenta: "#ff00ff", fuchsia: "#ff00ff", indigo: "#4b0082",
  tan: "#d2b48c", chocolate: "#d2691e", peru: "#cd853f", sienna: "#a0522d", sandybrown: "#f4a460",
  lightgray: "#d3d3d3", silver: "#c0c0c0", darkgray: "#a9a9a9", charcoal: "#36454f",
  白色: "#ffffff", 纯白: "#ffffff", 米白: "#fff8dc", 奶白: "#fffdd0", 奶油色: "#fffdd0", 米色: "#f5f5dc",
  浅粉: "#ffb6c1", 浅粉色: "#ffb6c1", 嫩粉: "#ffb6c1", 玫红: "#e0218a", 玫红色: "#e0218a", 洋红: "#ff00ff",
  橘红: "#ff4500", 橙红: "#ff4500", 浅黄: "#fff59d", 浅黄色: "#fff59d", 鹅黄: "#fff59d", 柠檬黄: "#fff44f",
  天蓝色: "#87ceeb", 浅蓝色: "#add8e6", 浅蓝: "#add8e6", 深蓝: "#1e3a8a", 藏青: "#000080", 湖蓝: "#30d5c8",
  浅绿: "#90ee90", 浅绿色: "#90ee90", 墨绿: "#006400", 深绿: "#006400", 草绿色: "#32cd32", 薄荷绿: "#98ff98",
  浅紫: "#dda0dd", 浅紫色: "#dda0dd", 淡紫: "#e6e6fa", 薰衣草: "#e6e6fa", 肉色: "#f5cba7", 肤色: "#f5cba7",
  浅灰: "#d3d3d3", 浅灰色: "#d3d3d3", 深灰: "#555555", 棕色: "#9c6644",
};

function normalizeColor(raw, fallback = DRAW_COLORS.pink) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const s = String(raw).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  if (Object.hasOwn(DRAW_COLORS, s)) return DRAW_COLORS[s];
  const key = COLOR_ALIASES[s] || COLOR_ALIASES[String(raw).trim()];
  if (key) return DRAW_COLORS[key];
  return null;
}

// 积木颜色宽松归一：支持更多 CSS 色名/中文色名，未识别时回退默认色（描边默认墨色、填充默认不填），绝不中断整幅创作
function normalizeBatchColor(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const base = normalizeColor(raw, null);
  if (base) return base;
  const s = String(raw).trim().toLowerCase();
  if (Object.hasOwn(EXTRA_BATCH_COLORS, s)) return EXTRA_BATCH_COLORS[s];
  if (Object.hasOwn(EXTRA_BATCH_COLORS, String(raw).trim())) return EXTRA_BATCH_COLORS[String(raw).trim()];
  return fallback;
}

const r1 = (v) => Math.round(v * 10) / 10;
const pt = (x, y) => [r1(x), r1(y)];

function mixHex(hex, targetHex, t) {
  const a = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const b = [1, 3, 5].map((i) => parseInt(targetHex.slice(i, i + 2), 16));
  return "#" + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

function cubic(p0, p1, p2, p3, steps = 24) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push(pt(
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ));
  }
  return out;
}

function quad(p0, p1, p2, steps = 16) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push(pt(u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]));
  }
  return out;
}

function circlePoints(cx, cy, r, steps = 64) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / steps;
    out.push(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  }
  return out;
}

// 闭合两段的点列拼接：去掉前一段最后一个重复点，避免笔迹端点停顿
function joinSegs(...segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    out.push(...(i === 0 ? s : s.slice(1)));
  }
  return out;
}

function leafOutline(bx, by, angle, len, halfW) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const p = (u, v) => [bx + u * c - v * s, by + u * s + v * c];
  const start = p(0, 0);
  const tip = p(len, 0);
  return joinSegs(
    cubic(start, p(len * 0.28, -halfW * 1.8), p(len * 0.76, -halfW * 1.2), tip, 22),
    cubic(tip, p(len * 0.74, halfW * 1.2), p(len * 0.26, halfW * 1.7), start, 22),
  );
}

// 花瓣：局部 (along, across) 映射到极角 angle（0 为正上方，顺时针为正）
function petalPoints(cx, cy, angle, rBase, rTip, halfW) {
  const sa = Math.sin(angle), ca = Math.cos(angle);
  const p = (along, across) => [cx + along * sa + across * ca, cy - along * ca + across * sa];
  const b = p(rBase, 0);
  const lt = p(rTip * 0.87, -halfW * 0.92);
  const rt = p(rTip * 0.87, halfW * 0.92);
  return joinSegs(
    cubic(b, p(rBase + (rTip - rBase) * 0.14, -halfW * 1.22), p(rTip * 0.62, -halfW * 1.3), lt, 24),
    cubic(lt, p(rTip * 1.08, -halfW * 0.5), p(rTip * 1.08, halfW * 0.5), rt, 18),
    cubic(rt, p(rTip * 0.62, halfW * 1.3), p(rBase + (rTip - rBase) * 0.14, halfW * 1.22), b, 24),
  );
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function dist(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function buildFlower(cx, cy, sizePx, colorHex, petalsCount) {
  const R = sizePx / 2;
  const strokes = [];
  const stemColor = "#36a852";
  const stemDark = "#2b8a3e";

  // 1. 花茎曲线（保留控制点供叶子精确挂在茎上）
  const s0 = [cx, cy + 0.12 * R], s1 = [cx - 0.24 * R, cy + 1.0 * R], s2 = [cx + 0.26 * R, cy + 1.7 * R], s3 = [cx + 0.08 * R, cy + 2.4 * R];
  const stemPts = cubic(s0, s1, s2, s3, 40);
  const stemW = Math.max(4, R * 0.105);
  strokes.push({ color: stemColor, width: r1(stemW), points: stemPts, duration: 420 });

  const onStem = (t) => {
    const u = 1 - t;
    return [
      u * u * u * s0[0] + 3 * u * u * t * s1[0] + 3 * u * t * t * s2[0] + t * t * t * s3[0],
      u * u * u * s0[1] + 3 * u * u * t * s1[1] + 3 * u * t * t * s2[1] + t * t * t * s3[1],
    ];
  };

  // 2. 左右两片叶子与叶脉
  const leaves = [
    { t: 0.48, angle: -2.48, len: 1.05 * R, w: 0.32 * R },
    { t: 0.72, angle: -0.52, len: 1.12 * R, w: 0.34 * R },
  ];
  for (const lf of leaves) {
    const [bx, by] = onStem(lf.t);
    const outline = leafOutline(bx, by, lf.angle, lf.len, lf.w);
    strokes.push({
      color: stemDark,
      width: Math.max(2, r1(R * 0.026)),
      fill: mixHex(stemColor, "#ffffff", 0.08),
      fillAlpha: 0.92,
      points: outline,
      duration: 320,
    });
    const vx0 = bx + Math.cos(lf.angle) * lf.len * 0.12, vy0 = by + Math.sin(lf.angle) * lf.len * 0.12;
    const vx1 = bx + Math.cos(lf.angle) * lf.len * 0.8, vy1 = by + Math.sin(lf.angle) * lf.len * 0.8;
    strokes.push({
      color: mixHex(stemColor, "#ffffff", 0.42),
      width: Math.max(1.5, r1(R * 0.018)),
      points: [pt(vx0, vy0), pt(vx1, vy1)],
      duration: 150,
    });
  }

  // 3. 双层交错花瓣：外层略深略大，内层更浅柔和
  const n = petalsCount || 7;
  const phase = 0.25;
  for (let k = 0; k < n; k++) {
    const a = phase + ((k + 0.5) * 2 * Math.PI) / n;
    const hw = R * Math.min(0.44, ((2 * Math.PI) / n) * 0.36);
    strokes.push({
      color: mixHex(colorHex, "#000000", 0.12),
      width: Math.max(2, r1(R * 0.026)),
      fill: mixHex(colorHex, "#ffffff", 0.08),
      fillAlpha: 0.94,
      points: petalPoints(cx, cy, a, 0.22 * R, 1.02 * R, hw),
      duration: 180,
    });
  }
  for (let k = 0; k < n; k++) {
    const a = phase + ((k + 1) * 2 * Math.PI) / n;
    const hw = R * Math.min(0.36, ((2 * Math.PI) / n) * 0.3);
    strokes.push({
      color: colorHex,
      width: Math.max(2, r1(R * 0.022)),
      fill: mixHex(colorHex, "#ffffff", 0.32),
      fillAlpha: 0.96,
      points: petalPoints(cx, cy, a, 0.2 * R, 0.82 * R, hw),
      duration: 160,
    });
  }

  // 4. 花蕊圆盘与一圈花粉小点
  const discR = 0.31 * R;
  strokes.push({
    color: "#e89b0c",
    width: Math.max(3, r1(R * 0.04)),
    fill: "#ffd54f",
    fillAlpha: 1,
    points: circlePoints(cx, cy, discR, 56),
    duration: 380,
  });
  const dotR = Math.max(2, R * 0.028);
  for (let i = 0; i < 12; i++) {
    const a = (i * 2 * Math.PI) / 12;
    const dx = cx + Math.cos(a) * discR * 0.6, dy = cy + Math.sin(a) * discR * 0.6;
    strokes.push({
      color: "#d97706",
      width: Math.max(1.5, r1(R * 0.012)),
      fill: "#d97706",
      fillAlpha: 1,
      points: circlePoints(dx, dy, dotR, 12),
      duration: 35,
    });
  }
  return strokes;
}

function roundedRectPoints(cx, cy, w, h, r, stepsPerCorner = 12) {
  const x0 = cx - w / 2, y0 = cy - h / 2, x1 = cx + w / 2, y1 = cy + h / 2;
  const corners = [
    { cx: x1 - r, cy: y0 + r, a0: -Math.PI / 2 },
    { cx: x1 - r, cy: y1 - r, a0: 0 },
    { cx: x0 + r, cy: y1 - r, a0: Math.PI / 2 },
    { cx: x0 + r, cy: y0 + r, a0: Math.PI },
  ];
  let out = [];
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    const seg = [];
    for (let k = 0; k <= stepsPerCorner; k++) {
      const a = c.a0 + (Math.PI / 2) * (k / stepsPerCorner);
      seg.push(pt(c.cx + r * Math.cos(a), c.cy + r * Math.sin(a)));
    }
    out = i === 0 ? seg : out.concat(seg);
  }
  out.push(out[0]);
  return out;
}

function heartPoints(cx, cy, sizePx) {
  const scale = sizePx / 31;
  const out = [];
  for (let i = 0; i <= 96; i++) {
    const t = (2 * Math.PI * i) / 96;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    out.push(pt(cx + x * scale, cy - (y - 2.2) * scale));
  }
  return out;
}

function straightPoints(x1, y1, x2, y2, steps = 20) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    out.push(pt(x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps));
  }
  return out;
}

// 生成一次 draw 动作的全部笔迹（坐标均为覆盖层本地 CSS 像素）
function buildShapeStrokes(action, geom) {
  const { cx, cy, x2, y2, sizePx, minSide } = geom;
  const color = action.color || DRAW_COLORS.pink;
  if (action.shape === "flower") return buildFlower(cx, cy, sizePx, color, action.petals || 7);
  if (action.shape === "circle") {
    return [{
      color,
      width: Math.max(5, r1(sizePx * 0.045)),
      fill: color,
      fillAlpha: 0.06,
      points: circlePoints(cx, cy, sizePx / 2, 84),
      duration: 620,
    }];
  }
  if (action.shape === "box") {
    return [{
      color,
      width: Math.max(5, r1(sizePx * 0.04)),
      fill: color,
      fillAlpha: 0.07,
      points: roundedRectPoints(cx, cy, sizePx, sizePx * 0.78, sizePx * 0.12),
      duration: 700,
    }];
  }
  if (action.shape === "line") {
    return [{
      color,
      width: Math.max(5, r1(minSide * 0.009)),
      points: straightPoints(cx, cy, x2, y2),
      duration: clamp(Math.round(Math.hypot(x2 - cx, y2 - cy) * 1.1), 350, 900),
    }];
  }
  if (action.shape === "arrow") {
    const length = Math.hypot(x2 - cx, y2 - cy) || 1;
    const ux = (x2 - cx) / length, uy = (y2 - cy) / length;
    const headLen = clamp(length * 0.24, 20, 60);
    const wingA = Math.atan2(uy, ux) + Math.PI * 0.84;
    const wingB = Math.atan2(uy, ux) - Math.PI * 0.84;
    const w = Math.max(5, r1(minSide * 0.009));
    return [
      { color, width: w, points: straightPoints(cx, cy, x2, y2), duration: 460 },
      {
        color,
        width: w,
        points: [
          pt(x2 + Math.cos(wingA) * headLen, y2 + Math.sin(wingA) * headLen),
          pt(x2, y2),
          pt(x2 + Math.cos(wingB) * headLen, y2 + Math.sin(wingB) * headLen),
        ],
        duration: 210,
      },
    ];
  }
  if (action.shape === "heart") {
    return [{
      color: action.color || DRAW_COLORS.red,
      width: Math.max(4, r1(sizePx * 0.035)),
      fill: action.color || DRAW_COLORS.red,
      fillAlpha: 0.88,
      points: heartPoints(cx, cy, sizePx),
      duration: 860,
    }];
  }
  throw Error("不支持的画图形状");
}

// Catmull-Rom 样条：曲线精确穿过每个控制点；closed 时首尾闭合环绕插值
function catmullRom(points, closed = false, perSeg = 12) {
  const n = points.length;
  if (n < 2) return points.map((p) => pt(p[0], p[1]));
  const out = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p0 = closed ? points[(i - 1 + n) % n] : points[Math.max(0, i - 1)];
    const p1 = points[i % n];
    const p2 = points[(i + 1) % n];
    const p3 = closed ? points[(i + 2) % n] : points[Math.min(n - 1, i + 2)];
    for (let s = 0; s < perSeg; s++) {
      const t = s / perSeg, t2 = t * t, t3 = t2 * t;
      out.push(pt(
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ));
    }
  }
  const last = closed ? points[0] : points[n - 1];
  out.push(pt(last[0], last[1]));
  return out;
}

function ellipsePoints(cx, cy, rxPx, ryPx, rotationDeg = 0, steps = 64) {
  const rot = (rotationDeg * Math.PI) / 180, cr = Math.cos(rot), sr = Math.sin(rot);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = -Math.PI / 2 + (2 * Math.PI * i) / steps;
    const lx = rxPx * Math.cos(t), ly = ryPx * Math.sin(t);
    out.push(pt(cx + lx * cr - ly * sr, cy + lx * sr + ly * cr));
  }
  return out;
}

function rotatedRectOutline(cx, cy, wPx, hPx, rotationDeg = 0) {
  const rot = (rotationDeg * Math.PI) / 180, cr = Math.cos(rot), sr = Math.sin(rot);
  const hw = wPx / 2, hh = hPx / 2;
  const local = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const corners = local.map(([lx, ly]) => [cx + lx * cr - ly * sr, cy + lx * sr + ly * cr]);
  const segs = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    segs.push(straightPoints(a[0], a[1], b[0], b[1], 10));
  }
  return joinSegs(...segs);
}

function polylineLength(points) {
  let sum = 0;
  for (let i = 1; i < points.length; i++) sum += dist(points[i - 1], points[i]);
  return sum;
}

// 把一次 draw_batch 的 items 展开成按序连续播放的矢量笔迹（坐标均为覆盖层本地 CSS 像素）
function buildBatchStrokes(action, geom) {
  const { ox, oy, width, height, minSide } = geom;
  const strokes = [];
  for (const item of action.items || []) {
    const icx = ox + (width * item.x) / 1000;
    const icy = oy + (height * item.y) / 1000;
    const mapPts = (arr) => arr.map((p) => pt(ox + (width * p[0]) / 1000, oy + (height * p[1]) / 1000));
    const stroke = {
      color: item.color || DRAW_COLORS.black,
      width: Math.max(1.5, r1(((item.width ?? 4) / 1000) * minSide)),
      alpha: item.opacity ?? 1,
    };
    if (item.fill && (item.fillOpacity ?? 1) > 0) {
      stroke.fill = item.fill;
      stroke.fillAlpha = item.fillOpacity ?? 1;
    }

    if (item.shape === "circle") {
      stroke.points = circlePoints(icx, icy, (item.r / 1000) * minSide, 64);
    } else if (item.shape === "ellipse") {
      stroke.points = ellipsePoints(icx, icy, (item.rx / 1000) * width, (item.ry / 1000) * height, item.rotation || 0, 64);
    } else if (item.shape === "line") {
      stroke.points = straightPoints(icx, icy, ox + (width * item.x2) / 1000, oy + (height * item.y2) / 1000, 20);
    } else if (item.shape === "rect") {
      stroke.points = rotatedRectOutline(icx, icy, (item.w / 1000) * width, (item.h / 1000) * height, item.rotation || 0);
    } else if (item.shape === "polygon") {
      const pts = mapPts(item.points);
      stroke.points = [...pts, pts[0]];
    } else if (item.shape === "polyline") {
      const pts = mapPts(item.points);
      stroke.points = item.smooth ? catmullRom(pts, item.close === true, 10) : item.close ? [...pts, pts[0]] : pts;
    } else if (item.shape === "pen") {
      stroke.points = catmullRom(mapPts(item.points), item.close === true, item.close ? 12 : 14);
    } else {
      throw Error("不支持的积木形状");
    }
    // 按笔迹弧长自适应每笔下笔速度（约 2.2 px/ms），保留逐笔生长观感又不在小细节上磨蹭
    const len = polylineLength(stroke.points);
    stroke.duration = clamp(Math.round(len / 2.2), 70, 520);
    strokes.push(stroke);
  }

  // 整批动画时长预算 13.5s（含笔间 18ms 间隔）：积木很多时按比例压缩单笔时长（最低 35ms），避免覆盖层超时
  const budgetMs = 13500;
  const sumDur = strokes.reduce((s, x) => s + x.duration, 0);
  const gapMs = 18 * strokes.length;
  if (sumDur + gapMs > budgetMs && sumDur > 0) {
    const k = Math.max(1, budgetMs - gapMs) / sumDur;
    for (const s of strokes) s.duration = Math.max(35, Math.round(s.duration * k));
  }
  return strokes;
}

// 将动作千分坐标从目标窗口 DIP 矩形换算到覆盖层本地 CSS 像素
function mapActionToOverlay(action, rectDip, overlayBounds) {
  const ox = rectDip.x - overlayBounds.x;
  const oy = rectDip.y - overlayBounds.y;
  const cx = ox + (rectDip.width * action.x) / 1000;
  const cy = oy + (rectDip.height * action.y) / 1000;
  const minSide = Math.min(rectDip.width, rectDip.height);
  const sizePx = ((action.size || 240) / 1000) * minSide;
  const x2 = action.x2 !== undefined ? ox + (rectDip.width * action.x2) / 1000 : cx + sizePx * 0.5;
  const y2 = action.y2 !== undefined ? oy + (rectDip.height * action.y2) / 1000 : cy;
  return { cx, cy, x2, y2, sizePx, minSide, ox, oy, width: rectDip.width, height: rectDip.height };
}

module.exports = {
  DRAW_SHAPES,
  BUILDING_SHAPES,
  MAX_BATCH_ITEMS,
  DRAW_COLORS,
  normalizeColor,
  normalizeBatchColor,
  mixHex,
  catmullRom,
  buildShapeStrokes,
  buildBatchStrokes,
  mapActionToOverlay,
};
