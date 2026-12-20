// 多模型输出协议解析：把不同桌面模型的回复统一翻译为 AirPilot 受控动作。
// 所有最终动作一律再过 core.valid 安全白名单，本模块只做格式翻译，绝不放宽安全边界。
const { valid } = require("./core");
const { BUILDING_SHAPES } = require("./overlay-art");

const PROTOCOLS = ["auto", "assist", "computer_use", "json", "gelab"];
const SPACES = ["unit", "norm", "pixel"];
const DRAW_SHAPE_ALIASES = { draw_flower: "flower", draw_circle: "circle", draw_box: "box", draw_arrow: "arrow", draw_line: "line", draw_heart: "heart" };
const CLEAR_DRAW_NAMES = ["clear_draw", "clear_drawing", "clear_canvas", "clear_overlay", "clear_ink", "erase_drawing", "erase_canvas"];
const DRAW_BATCH_NAMES = ["draw_batch", "batch_draw", "draw_sketch", "draw_primitives", "draw_parts", "compose_drawing"];

class ProtocolError extends Error {
  constructor(message, kind = "FORMAT") {
    super(message);
    this.kind = kind; // FORMAT 可重问或升级；UNSAFE 触碰安全边界直接拦截
  }
}

function toUnitCoord(raw, space, axis, opts) {
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new ProtocolError("缺少有效坐标");
  if (space === "norm") {
    if (v < 0 || v > 1) throw new ProtocolError("归一化坐标超出 0 至 1 范围", "UNSAFE");
    return Math.min(999, Math.round(v * 1000));
  }
  if (space === "pixel") {
    const size = opts.inputSize || opts.imageSize;
    const side = axis === "x" ? size?.width : size?.height;
    if (!side) throw new ProtocolError("像素坐标缺少换算尺寸");
    if (v < 0 || v > side) throw new ProtocolError("像素坐标超出截图尺寸范围", "UNSAFE");
    return Math.min(999, Math.round((v / side) * 1000));
  }
  if (v < 0 || v > 1000) throw new ProtocolError("坐标超出 0 至 1000 范围", "UNSAFE");
  return Math.min(999, Math.round(v));
}

// unit 空间下若两轴都是 0 到 1 之间的小数，按归一化坐标处理；整数 0 或 1 保持千分原义
function effSpaceFor(x, y, space) {
  return space === "unit" &&
    Number(x) % 1 !== 0 && Number(y) % 1 !== 0 &&
    Number(x) > 0 && Number(x) <= 1 && Number(y) > 0 && Number(y) <= 1
    ? "norm"
    : space;
}

// 从 [x,y]、[x,y] 对象或裸字段提取一对坐标并转为 0 至 999 千分整数；越界由 toUnitCoord 抛 UNSAFE
function readPoint(src, fallbackX, fallbackY, space, opts) {
  let x = fallbackX, y = fallbackY;
  if (Array.isArray(src) && src.length >= 2) [x, y] = src;
  else if (src && typeof src === "object") {
    x = src.x ?? src.x_coordinate ?? fallbackX;
    y = src.y ?? src.y_coordinate ?? fallbackY;
  }
  const sp = effSpaceFor(x, y, space);
  return { x: toUnitCoord(x, sp, "x", opts), y: toUnitCoord(y, sp, "y", opts) };
}

// 覆盖层纯绘制坐标：越界只夹紧到 0..999 千分，不触发桌面点击类 UNSAFE 硬拦截；非数值仍抛 FORMAT
function toDrawUnit(raw, space, axis, opts) {
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new ProtocolError("缺少有效坐标");
  if (space === "norm") return Math.min(999, Math.max(0, Math.round(v * 1000)));
  if (space === "pixel") {
    const size = opts.inputSize || opts.imageSize;
    const side = axis === "x" ? size?.width : size?.height;
    if (!side) throw new ProtocolError("像素坐标缺少换算尺寸");
    return Math.min(999, Math.max(0, Math.round((v / side) * 1000)));
  }
  return Math.min(999, Math.max(0, Math.round(v)));
}
function readDrawPoint(src, fallbackX, fallbackY, space, opts) {
  let x = fallbackX, y = fallbackY;
  if (Array.isArray(src) && src.length >= 2) [x, y] = src;
  else if (src && typeof src === "object") {
    x = src.x ?? src.x_coordinate ?? fallbackX;
    y = src.y ?? src.y_coordinate ?? fallbackY;
  }
  const sp = effSpaceFor(x, y, space);
  return { x: toDrawUnit(x, sp, "x", opts), y: toDrawUnit(y, sp, "y", opts) };
}

// draw_batch 单项积木的协议坐标与字段别名归一：坐标统一转并夹紧在 0..999 千分整数，样式字段留给 core.valid 宽松归一
function normalizeBatchItemRaw(rawItem, space, opts) {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return rawItem;
  const shape = String(rawItem.shape || rawItem.kind || rawItem.type || "").trim().toLowerCase();
  const item = {
    shape,
    color: rawItem.color ?? rawItem.strokeColor ?? rawItem.stroke,
    fill: rawItem.fill ?? rawItem.fillColor,
    width: rawItem.width ?? rawItem.strokeWidth,
    opacity: rawItem.opacity,
    fillOpacity: rawItem.fillOpacity,
    close: rawItem.close,
    smooth: rawItem.smooth,
    rotation: rawItem.rotation ?? rawItem.angle,
  };
  if (shape === "line") {
    const lp = Array.isArray(rawItem.points) && rawItem.points.length >= 2 ? rawItem.points : null;
    const s = readDrawPoint(rawItem.start || rawItem.from || rawItem.coordinate || rawItem.coordinates || lp?.[0], rawItem.x ?? rawItem.x1, rawItem.y ?? rawItem.y1, space, opts);
    item.x = s.x;
    item.y = s.y;
    if (rawItem.end || rawItem.to || rawItem.x2 != null || rawItem.y2 != null || lp) {
      const e = readDrawPoint(rawItem.end || rawItem.to || lp?.[1], rawItem.x2, rawItem.y2, space, opts);
      item.x2 = e.x;
      item.y2 = e.y;
    }
  } else if (["circle", "ellipse", "rect"].includes(shape)) {
    const p = readDrawPoint(rawItem.coordinate || rawItem.coordinates || rawItem.center || rawItem.point, rawItem.x, rawItem.y, space, opts);
    item.x = p.x;
    item.y = p.y;
    item.r = rawItem.r;
    item.size = rawItem.size;
    item.rx = rawItem.rx;
    item.ry = rawItem.ry;
    item.w = rawItem.w;
    item.h = rawItem.h;
  } else {
    const rawPts = rawItem.points || rawItem.path;
    if (Array.isArray(rawPts)) {
      const pts = [];
      for (const p of rawPts) {
        try { const q = readDrawPoint(p, undefined, undefined, space, opts); pts.push([q.x, q.y]); } catch {}
      }
      item.points = pts;
    }
  }
  return item;
}

function normalizeAction(raw, opts = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new ProtocolError("动作不是对象");
  const space = SPACES.includes(opts.coordinateSpace) ? opts.coordinateSpace : "unit";
  const name = String(raw.action || raw.type || raw.op || "").trim().toLowerCase();
  if (["done", "finish", "finished", "complete", "completed", "task_done", "terminate"].includes(name)) {
    const rawMsg = raw.text ?? raw.message ?? raw.summary ?? raw.note;
    const message = typeof rawMsg === "string" && rawMsg.trim() ? rawMsg.trim().slice(0, 1200) : "";
    return message ? { done: true, message } : { done: true };
  }
  if (["shell", "run", "exec", "command", "open", "launch", "open_app"].includes(name))
    throw new ProtocolError("模型提议了脚本、命令或启动程序类动作，已拦截", "UNSAFE");

  let out;
  const buttonRaw = raw.button !== undefined && raw.button !== null && raw.button !== "" ? raw.button : "left";
  const button =
    buttonRaw === 1 || String(buttonRaw).toLowerCase() === "left"
      ? "left"
      : buttonRaw === 3 || String(buttonRaw).toLowerCase() === "right"
        ? "right"
        : buttonRaw === 2 || String(buttonRaw).toLowerCase() === "middle"
          ? "middle"
          : String(buttonRaw).toLowerCase();
  const wantDouble = name === "double_click" || (["click", "left_click", "left click", "mouse_click", "tap", "click_left"].includes(name) && (Number(raw.clicks) === 2 || raw.double === true));
  if (wantDouble || ["doubleclick", "double_left_click", "double_click_left", "dblclick", "mouse_double_click"].includes(name)) {
    if (button !== "left")
      throw new ProtocolError("double_click 仅支持左键；右键单击请用 right_click 或 click 加 button:right", "FORMAT");
    const p = readPoint(raw.coordinate || raw.coordinates || raw.point || raw.position, raw.x ?? raw.x_coordinate, raw.y ?? raw.y_coordinate, space, opts);
    out = { action: "double_click", x: p.x, y: p.y };
  } else if (
    ["click", "left_click", "left click", "mouse_click", "tap", "click_left", "right_click", "rightclick", "right click", "right_mouse_click", "mouse_right_click", "click_right"].includes(name)
  ) {
    const wantRight = name.startsWith("right") || name === "click_right" || button === "right";
    if (button !== "left" && button !== "right")
      throw new ProtocolError("仅支持左键或右键点击", "FORMAT");
    const pair = raw.coordinate || raw.coordinates || raw.point || raw.position;
    const p = readPoint(pair, raw.x ?? raw.x_coordinate, raw.y ?? raw.y_coordinate, space, opts);
    out = { action: wantRight ? "right_click" : "click", x: p.x, y: p.y };
  } else if (["move", "mouse_move", "move_to", "hover", "move_mouse", "mousemove"].includes(name)) {
    const p = readPoint(raw.coordinate || raw.coordinates || raw.point || raw.position, raw.x ?? raw.x_coordinate, raw.y ?? raw.y_coordinate, space, opts);
    out = { action: "move", x: p.x, y: p.y };
  } else if (["move_rel", "move_by", "relative_move", "mouse_move_rel"].includes(name)) {
    const dx = Number(raw.dx ?? raw.delta_x ?? raw.move_x);
    const dy = Number(raw.dy ?? raw.delta_y ?? raw.move_y);
    if (!Number.isInteger(dx) || !Number.isInteger(dy))
      throw new ProtocolError("move_rel 的 dx、dy 需为整数像素位移", "FORMAT");
    out = { action: "move_rel", dx, dy };
  } else if (["drag", "drag_to", "dragto", "drag_and_drop"].includes(name)) {
    if (Array.isArray(raw.path)) {
      if (raw.path.length < 2 || raw.path.length > 16)
        throw new ProtocolError("drag path 需包含 2 至 16 个路径点", "FORMAT");
      out = { action: "drag", path: raw.path.map((pt) => readPoint(pt, undefined, undefined, space, opts)) };
    } else {
      const startSrc = raw.start ?? raw.from ?? raw.source;
      const endSrc = raw.end ?? raw.to ?? raw.destination;
      const sx = raw.startX ?? raw.fromX ?? raw.x1 ?? raw.x;
      const sy = raw.startY ?? raw.fromY ?? raw.y1 ?? raw.y;
      const ex = raw.endX ?? raw.toX ?? raw.x2;
      const ey = raw.endY ?? raw.toY ?? raw.y2;
      const hasStart = startSrc !== undefined || (sx !== undefined && sy !== undefined);
      const hasEnd = endSrc !== undefined || (ex !== undefined && ey !== undefined);
      if (!hasStart || !hasEnd) throw new ProtocolError("drag 缺少路径点或起终点坐标");
      const s = readPoint(startSrc, sx, sy, space, opts);
      const e = readPoint(endSrc, ex, ey, space, opts);
      out = { action: "drag", path: [s, e] };
    }
  } else if (["write", "type", "input", "type_text", "insert"].includes(name)) {
    if (raw.text == null && raw.content == null && raw.value == null)
      throw new ProtocolError("write 缺少 text 内容");
    out = { action: "write", text: String(raw.text ?? raw.content ?? raw.value ?? "") };
  } else if (["scroll", "slide"].includes(name)) {
    let dir = String(raw.direction || raw.scroll_direction || raw.delta_direction || "").toLowerCase();
    if (dir.includes("上") || dir.includes("up")) dir = "up";
    else if (dir.includes("下") || dir.includes("down")) dir = "down";
    else if (dir.includes("左") || dir === "left") dir = "left";
    else if (dir.includes("右") || dir === "right") dir = "right";
    else if (raw.delta_y !== undefined && Number(raw.delta_y) !== 0) dir = Number(raw.delta_y) < 0 ? "up" : "down";
    else if (raw.delta_x !== undefined && Number(raw.delta_x) !== 0) dir = Number(raw.delta_x) < 0 ? "left" : "right";
    else if (raw.scroll_y !== undefined && Number(raw.scroll_y) !== 0) dir = Number(raw.scroll_y) < 0 ? "up" : "down";
    else if (raw.scroll_x !== undefined && Number(raw.scroll_x) !== 0) dir = Number(raw.scroll_x) < 0 ? "left" : "right";
    out = { action: "scroll", direction: dir };
    const rawAmt = raw.amount ?? raw.scroll_amount;
    if (rawAmt !== undefined) {
      const amt = Number(rawAmt);
      if (!Number.isInteger(amt) || amt < 1 || amt > 5)
        throw new ProtocolError("滚动格数 amount 需为 1 至 5 的整数", "FORMAT");
      out.amount = amt;
    }
  } else if (CLEAR_DRAW_NAMES.includes(name)) {
    out = { action: "clear_draw" };
  } else if (name === "sleep" || name === "wait" || name === "pause") {
    const rawMs = raw.ms ?? raw.milliseconds ?? raw.duration_ms ?? raw.durationMs;
    if (typeof rawMs !== "number" || !Number.isFinite(rawMs) || rawMs < 0)
      throw new ProtocolError("sleep 的 ms 需为非负有限数字（毫秒）", "FORMAT");
    out = { action: "sleep", ms: rawMs };
  } else if (name === "inspect" || name === "observe" || name === "look") {
    out = { action: "inspect" };
  } else if (DRAW_BATCH_NAMES.includes(name) || (name === "sketch" && (Array.isArray(raw.items) || Array.isArray(raw.points)))) {
    let list = raw.items || raw.shapes;
    if (!list && name === "sketch" && Array.isArray(raw.points)) list = [{ ...raw, shape: "pen" }];
    if (!Array.isArray(list)) throw new ProtocolError("draw_batch 缺少 items 积木数组", "FORMAT");
    out = { action: "draw_batch", items: list.map((it) => normalizeBatchItemRaw(it, space, opts)) };
  } else if (name === "draw" || DRAW_SHAPE_ALIASES[name] || ["draw_shape", "paint", "sketch", "doodle", "paint_shape"].includes(name)) {
    const shape = String(raw.shape || raw.figure || DRAW_SHAPE_ALIASES[name] || "flower").trim().toLowerCase();
    // 模型若用单个 draw 提议了非预设新积木形状（如 ellipse/polygon/pen），自动包装成单积木 draw_batch 容错
    if (name === "draw" && BUILDING_SHAPES.includes(shape) && !DRAW_SHAPE_ALIASES[shape] && !["flower", "circle", "box", "arrow", "line", "heart"].includes(shape)) {
      return normalizeAction({ action: "draw_batch", items: [raw] }, opts);
    }
    const pair = raw.coordinate || raw.coordinates || raw.point || raw.position;
    const p = readPoint(pair, raw.x ?? raw.x_coordinate, raw.y ?? raw.y_coordinate, space, opts);
    out = { action: "draw", shape, x: p.x, y: p.y };
    if (raw.size !== undefined) out.size = raw.size;
    if (raw.radius !== undefined && raw.size === undefined) out.size = Math.round(Number(raw.radius) * 2);
    if (raw.color !== undefined) out.color = raw.color;
    if (raw.petals !== undefined) out.petals = raw.petals;
    if (shape === "line" || shape === "arrow") {
      const hasEnd = raw.x2 != null || raw.y2 != null || raw.end != null || raw.to != null || Array.isArray(raw.end_point);
      if (hasEnd) {
        const e = readPoint(raw.end || raw.to || raw.end_point, raw.x2, raw.y2, space, opts);
        out.x2 = e.x;
        out.y2 = e.y;
      }
    }
  } else if (["press", "key", "hotkey", "shortcut", "key_press", "keypress"].includes(name)) {
    let k = raw.key || raw.keys || raw.text || "";
    if (Array.isArray(k)) k = k.join("+");
    k = String(k).trim();
    if (!k) throw new ProtocolError("press 缺少 key");
    out = { action: "press", key: k };
  } else {
    throw new ProtocolError("不支持的动作类型 " + (name || "空"));
  }
  try {
    return valid(out);
  } catch (e) {
    // 非白名单快捷键、含换行或控制字符的写入归为 UNSAFE；纯格式漏字段归为 FORMAT 以便重问
    const isFormatField =
      (out.action === "scroll" && !["up", "down", "left", "right"].includes(out.direction)) ||
      out.action === "drag" ||
      out.action === "move_rel" ||
      out.action === "draw" ||
      out.action === "draw_batch" ||
      out.action === "sleep" ||
      (out.action === "write" && out.text.length === 0);
    throw new ProtocolError(e.message, isFormatField ? "FORMAT" : "UNSAFE");
  }
}

function fromToolCall(call, opts) {
  const fn = call?.function || call || {};
  const name = String(fn.name || "").toLowerCase();
  let args = fn.arguments ?? call?.arguments ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      throw new ProtocolError("工具参数不是合法 JSON");
    }
  }
  if (name === "assist" || (name === "" && Array.isArray(args?.steps))) {
    const steps = Array.isArray(args) ? args : args?.steps;
    if (!Array.isArray(steps) || !steps.length) throw new ProtocolError("assist 缺少 steps");
    const out = steps.map((s) => normalizeAction(s, opts));
    const doneItem = out.find((x) => x.done && x.message);
    const rawMsg = doneItem?.message ?? args?.message ?? args?.summary ?? (out.some((x) => x.done) ? args?.text : "");
    const message = typeof rawMsg === "string" && rawMsg.trim() ? rawMsg.trim().slice(0, 1200) : "";
    const r = { steps: out.filter((x) => !x.done), done: out.some((x) => x.done) };
    if (message) r.message = message;
    if (typeof args?.goal === "string" && args.goal.trim()) r.goal = args.goal.trim().slice(0, 160);
    return r;
  }
  if (["computer_use", "computer", "desktop", "computer_action", "browser_use"].includes(name) || args?.action || args?.type) {
    const list = Array.isArray(args) ? args : Array.isArray(args?.actions) ? args.actions : [args];
    const out = list.map((s) => normalizeAction(s, opts));
    const doneItem = out.find((x) => x.done && x.message);
    const rawMsg = doneItem?.message ?? args?.message ?? args?.summary ?? (out.some((x) => x.done) ? args?.text : "");
    const message = typeof rawMsg === "string" && rawMsg.trim() ? rawMsg.trim().slice(0, 1200) : "";
    const r = { steps: out.filter((x) => !x.done), done: out.some((x) => x.done) };
    if (message) r.message = message;
    if (typeof args?.goal === "string" && args.goal.trim()) r.goal = args.goal.trim().slice(0, 160);
    return r;
  }
  throw new ProtocolError("未识别的工具调用 " + name);
}

function fromJsonPayload(obj, opts) {
  if (Array.isArray(obj)) {
    const out = obj.map((s) => normalizeAction(s, opts));
    return { steps: out.filter((x) => !x.done), done: out.some((x) => x.done) };
  }
  if (obj && typeof obj === "object") {
    if (Array.isArray(obj.steps) || Array.isArray(obj.actions)) {
      const list = obj.steps || obj.actions;
      const out = list.map((s) => normalizeAction(s, opts));
      const done = out.some((x) => x.done) || obj.done === true || obj.is_done === true || obj.status === "done";
      const doneItem = out.find((x) => x.done && x.message);
      const rawMsg = doneItem?.message ?? (done ? obj.message ?? obj.summary ?? obj.text : "");
      const message = typeof rawMsg === "string" && rawMsg.trim() ? rawMsg.trim().slice(0, 1200) : "";
      const r = { steps: out.filter((x) => !x.done), done };
      if (message) r.message = message;
      if (typeof obj.goal === "string" && obj.goal.trim()) r.goal = obj.goal.trim().slice(0, 160);
      return r;
    }
    if (obj.done === true || obj.status === "done") {
      const rawMsg = obj.message ?? obj.summary ?? obj.text;
      const message = typeof rawMsg === "string" && rawMsg.trim() ? rawMsg.trim().slice(0, 1200) : "";
      return message ? { steps: [], done: true, message } : { steps: [], done: true };
    }
    if (obj.confidence !== undefined && (obj.action || obj.type)) {
      const norm = normalizeAction(obj, opts);
      if (norm.done) return norm.message ? { steps: [], done: true, message: norm.message, confidence: Number(obj.confidence) } : { steps: [], done: true, confidence: Number(obj.confidence) };
      return { steps: [norm], done: false, confidence: Number(obj.confidence) };
    }
    const norm = normalizeAction(obj, opts);
    return norm.done ? (norm.message ? { steps: [], done: true, message: norm.message } : { steps: [], done: true }) : { steps: [norm], done: false };
  }
  throw new ProtocolError("JSON 结构不含动作");
}

function stripThink(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function findJsonSlice(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : text.trim();
  // 从首个 { 或 [ 起做括号配平扫描，避免贪心正则跨段误吞
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "{" && ch !== "[") continue;
    const close = ch === "{" ? "}" : "]";
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < body.length; j++) {
      const c = body[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === ch) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          const slice = body.slice(i, j + 1);
          try {
            return JSON.parse(slice);
          } catch {
            try {
              return JSON.parse(slice.replace(/,\s*([}\]])/g, "$1"));
            } catch {}
          }
          break;
        }
      }
    }
  }
  return null;
}

function fromGelab(text, opts) {
  const clean = stripThink(text);
  const m = clean.match(/action\s*:\s*([a-zA-Z_]+)([^\n]*)/i);
  if (!m) return null;
  const act = m[1].toUpperCase();
  const rest = m[2];
  if (act === "FINISH" || act === "DONE" || act === "COMPLETE")
    return { steps: [], done: true };
  if (act === "CLICK" || act === "TAP" || act === "LONG_PRESS") {
    const p = rest.match(/point\s*:\s*\(?\s*(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)\s*\)?/) ||
      rest.match(/\(?\s*(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)\s*\)?/);
    if (!p) throw new ProtocolError("GELab CLICK 缺少 point");
    const n = normalizeAction({ action: "click", x: Number(p[1]), y: Number(p[2]) }, opts);
    return { steps: [n], done: false };
  }
  if (act === "TYPE" || act === "INPUT") {
    const c = rest.match(/(?:content|text)\s*:\s*([\s\S]+)$/);
    const text = c ? c[1].replace(/^["']|["']$/g, "").trim() : "";
    const n = normalizeAction({ action: "write", text }, opts);
    return { steps: [n], done: false };
  }
  if (act === "SLIDE" || act === "SCROLL") {
    const d = rest.match(/direction\s*:\s*([a-zA-Z一-龥]+)/i)?.[1] || rest;
    const n = normalizeAction({ action: "scroll", direction: d.trim() }, opts);
    return { steps: [n], done: false };
  }
  if (act === "KEY") {
    const k = rest.match(/(?:key|keys)\s*:\s*([^\s,]+)/)?.[1] || rest.trim();
    const n = normalizeAction({ action: "press", key: k }, opts);
    return { steps: [n], done: false };
  }
  throw new ProtocolError("GELab 不支持的动作 " + act);
}

// 从完整 chat/completions 响应解析统一结果 { steps, done, confidence? }
function parseResponse(resp, opts = {}) {
  const proto = PROTOCOLS.includes(opts.protocol) ? opts.protocol : "auto";
  const choice = resp?.choices?.[0];
  if (!choice) throw new ProtocolError("响应缺少 choices");
  const msg = choice.message || {};
  const finish = choice.finish_reason;
  if (finish === "length" && !proto.includes("json")) {
    // 截断回复仍然尝试从完整片段解析，失败再报格式错
  }

  const errors = [];
  if ((proto === "assist" || proto === "computer_use" || proto === "auto") && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    // assist 严格沿用旧语义：恰好一次工具调用
    if (proto === "assist" && (msg.tool_calls.length !== 1 || msg.tool_calls[0]?.function?.name !== "assist" || finish === "length")) {
      throw new ProtocolError("模型未返回完整的操作建议");
    }
    try {
      if (msg.tool_calls.length === 1) {
        const r = fromToolCall(msg.tool_calls[0], opts);
        r.protocol = "tool:" + (msg.tool_calls[0]?.function?.name || "");
        return r;
      }
      if (proto === "computer_use" || proto === "auto") {
        const out = [];
        let done = false;
        for (const c of msg.tool_calls) {
          const r = fromToolCall(c, opts);
          out.push(...r.steps);
          done = done || r.done;
        }
        return { steps: out, done, protocol: "tool:multi" };
      }
    } catch (e) {
      if (e.kind === "UNSAFE") throw e;
      errors.push(e.message);
      if (proto === "assist" || proto === "computer_use") throw e;
    }
  }
  if (proto === "assist") throw new ProtocolError("模型未返回完整的操作建议");

  const text = stripThink(msg.content ?? choice.text ?? "");
  if (!text) throw new ProtocolError("模型回复为空");

  const attempts = [];
  if (proto === "auto" || proto === "computer_use" || proto === "json") {
    attempts.push(() => {
      const m = text.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i);
      if (!m) return null;
      const inner = JSON.parse(m[1]);
      if (inner?.name) return fromToolCall(inner, opts);
      return fromJsonPayload(inner, opts);
    });
  }
  if (proto === "auto" || proto === "json" || proto === "computer_use") {
    attempts.push(() => {
      const j = findJsonSlice(text);
      if (j == null) return null;
      return fromJsonPayload(j, opts);
    });
  }
  if (proto === "auto" || proto === "gelab") {
    attempts.push(() => fromGelab(text, opts));
  }
  if (proto === "auto" || proto === "json") {
    attempts.push(() => {
      const c = text.trim().match(/^\(?\s*(\d{1,4})\s*[,，]\s*(\d{1,4})\s*\)?$/);
      if (!c) return null;
      return fromJsonPayload({ action: "click", x: Number(c[1]), y: Number(c[2]) }, opts);
    });
  }
  for (const fn of attempts) {
    try {
      const r = fn();
      if (r) {
        r.protocol = proto === "auto" ? r.protocol || "text" : proto;
        if (!r.steps.length && !r.done) throw new ProtocolError("回复未给出可执行动作或完成信号");
        return r;
      }
    } catch (e) {
      if (e.kind === "UNSAFE") throw e;
      errors.push(e.message);
    }
  }
  throw new ProtocolError(errors[0] || "无法解析模型回复格式");
}

module.exports = { PROTOCOLS, SPACES, ProtocolError, normalizeAction, parseResponse, stripThink };
