// 单次任务内交接小结（纯本地确定性压缩，不额外调用模型，不跨任务持久化）。
// 当任务历史条数或序列化长度超过阈值时，把早期步骤折叠为四要素小结：
//   当前目标 / 已验证完成的关键步骤 / 当前卡点与环境状态 / 下一步打算
// 并只保留小结加最近必要上下文供下一轮模型决策；clear() 后实例不可再用，句柄由 runTask finally 调用。

const ACTION_VERB = {
  click: "点击",
  double_click: "双击",
  right_click: "右键点击",
  move: "移动指针",
  move_rel: "相对移动",
  drag: "拖拽",
  write: "输入",
  press: "按键",
  scroll: "滚动",
  sleep: "等待",
  inspect: "观察新画面",
  draw: "覆盖层绘制",
  draw_batch: "覆盖层组合绘制",
  clear_draw: "清除覆盖层",
};

function shortStepText(item, canonicalize) {
  try {
    const raw = canonicalize(item.action);
    return raw.length > 110 ? raw.slice(0, 107) + "..." : raw;
  } catch {
    return String(item?.action?.action || "未知动作");
  }
}

function historySize(history, canonicalize) {
  let n = 0;
  for (const h of history) {
    try {
      n += canonicalize(h.action).length + String(h.note || "").length + 36;
    } catch {
      n += 80;
    }
  }
  return n;
}

function createTaskMemory({
  goal = "",
  maxItems = 12,
  maxChars = 2600,
  keepRecent = 5,
  maxSummaryChars = 900,
  canonicalize,
} = {}) {
  const canon = typeof canonicalize === "function" ? canonicalize : (a) => JSON.stringify(a);
  const limits = {
    maxItems: Math.max(2, Math.round(Number(maxItems) || 12)),
    maxChars: Math.max(300, Math.round(Number(maxChars) || 2600)),
    keepRecent: Math.max(1, Math.round(Number(keepRecent) || 5)),
    maxSummaryChars: Math.max(240, Math.round(Number(maxSummaryChars) || 900)),
  };
  let goalText = String(goal || "").slice(0, 200);
  let foldedUpTo = 0; // history[0, foldedUpTo) 已被折叠进 foldState
  let foldState = { doneCount: 0, skippedCount: 0, byKind: {}, highlights: [], lastNotes: [] };
  let compactions = 0;
  const keepCount = Math.max(1, Math.min(limits.keepRecent, limits.maxItems - 1));
  let disposed = false;

  function foldRange(items) {
    for (const h of items) {
      const kind = h.action?.action || "other";
      if (h.skipped) {
        foldState.skippedCount++;
      } else {
        foldState.doneCount++;
        foldState.byKind[kind] = (foldState.byKind[kind] || 0) + 1;
        foldState.highlights.push(shortStepText(h, canon));
      }
      if (h.skipped && h.note) {
        foldState.lastNotes.push("有步骤未执行：" + String(h.note).slice(0, 80));
      } else if (h.note) {
        foldState.lastNotes.push(String(h.note).slice(0, 90));
      }
    }
    if (foldState.highlights.length > 8) foldState.highlights = foldState.highlights.slice(-8);
    if (foldState.lastNotes.length > 6) foldState.lastNotes = foldState.lastNotes.slice(-6);
  }

  function buildSummary({ recent, feedback, nextPlan, viewNote }) {
    const kindText = Object.entries(foldState.byKind)
      .map(([k, n]) => (ACTION_VERB[k] || k) + " " + n + " 次")
      .join("、");
    const doneLine =
      (kindText ? kindText : "暂无") +
      (foldState.skippedCount ? `（另有 ${foldState.skippedCount} 步未执行/被拦截）` : "") +
      (foldState.highlights.length ? "；代表步骤：" + foldState.highlights.slice(-5).join(" -> ") : "");

    const lastItem = recent[recent.length - 1] || null;
    let stateText = "";
    const recentSkipped = [...recent].reverse().find((h) => h.skipped && h.note);
    if (recentSkipped) stateText = "最近一步未执行：" + String(recentSkipped.note).slice(0, 90);
    else if (foldState.lastNotes.length && /中断|未执行|失败/.test(foldState.lastNotes[foldState.lastNotes.length - 1]))
      stateText = foldState.lastNotes[foldState.lastNotes.length - 1];
    else if (feedback) stateText = String(feedback).slice(0, 140);
    else if (lastItem?.action?.action === "app_tool") stateText = "已执行应用操作，需核对画面。";
    else if (lastItem) stateText = lastItem.changed === false ? "最近一次操作后画面无明显变化，需核对目标位置或继续观察。" : "最近一次操作已执行且画面有变化，状态推进正常。";
    else stateText = "刚完成上下文压缩，暂无新的异常。";
    const viewShort = viewNote && String(viewNote).trim() ? "视野：" + (/整屏/.test(viewNote) ? "整屏画面" : "窗口局部裁剪画面") + "。" : "";

    const nextText = nextPlan && String(nextPlan).trim()
      ? String(nextPlan).trim().slice(0, 160)
      : "围绕当前目标结合最新画面推进剩余步骤；已完成且仍生效的关键步骤不要重复执行。";

    const parts = [
      "当前目标：" + (goalText || "完成用户当前指令"),
      "已验证完成的关键步骤：" + doneLine,
      "当前卡点/环境状态：" + stateText + viewShort,
      "下一步打算：" + nextText,
    ];
    let text = parts.join("\n");
    if (text.length > limits.maxSummaryChars) text = text.slice(0, limits.maxSummaryChars - 3) + "...";
    return text;
  }

  // 输入当前任务完整历史与本步元数据，返回实际发给模型的 { history, taskSummary, compacted, newlyCompacted, foldedCount }
  function prepare({ history = [], feedback = "", nextPlan = "", viewNote = "" } = {}) {
    if (disposed) return { history: [], taskSummary: "", compacted: false, newlyCompacted: false, foldedCount: 0 };
    const size = historySize(history, canon);
    const over = history.length > limits.maxItems || size > limits.maxChars;
    let newlyCompacted = false;
    if (over) {
      let cutoff = Math.max(foldedUpTo, history.length - keepCount);
      // 文本超长但条数未超 keepCount 时至少折叠一条更早步骤，保证上下文长度收敛
      if (cutoff <= foldedUpTo && history.length - foldedUpTo > 1) cutoff = foldedUpTo + 1;
      if (cutoff > foldedUpTo) {
        foldRange(history.slice(foldedUpTo, cutoff));
        foldedUpTo = cutoff;
        compactions++;
        newlyCompacted = true;
      }
    }
    const activeRecent = foldedUpTo > 0 ? history.slice(foldedUpTo) : history.slice();
    const taskSummary = foldedUpTo > 0
      ? buildSummary({ recent: activeRecent, feedback, nextPlan, viewNote })
      : "";
    return {
      history: activeRecent,
      taskSummary,
      compacted: foldedUpTo > 0,
      newlyCompacted,
      foldedCount: foldedUpTo,
    };
  }

  function clear() {
    goalText = "";
    foldedUpTo = 0;
    foldState = { doneCount: 0, skippedCount: 0, byKind: {}, highlights: [], lastNotes: [] };
    disposed = true;
  }

  return {
    prepare,
    clear,
    isDisposed: () => disposed,
    getState: () => ({ compactions, foldedUpTo, disposed }),
  };
}

module.exports = { createTaskMemory };
