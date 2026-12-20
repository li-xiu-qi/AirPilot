// 全屏透明鼠标穿透覆盖层窗口管理（Electron 主进程侧）。
// 通过依赖注入 BrowserWindow / screen / ipcMain，纯 Node 单测可用假对象驱动，不弹真实窗口。
const { buildShapeStrokes, buildBatchStrokes, mapActionToOverlay } = require("./overlay-art");

function cancelError() {
  return Object.assign(Error("任务已取消"), { code: "CANCELLED" });
}

function createOverlayManager({ BrowserWindow, screen, ipcMain, preloadPath, htmlPath, nativeImage, onAfterShow, captureProtection = true }) {
  let win = null;
  let readyPromise = null;
  let seq = 1;
  const pending = new Map(); // id -> { resolve, reject, timer, signal, onAbort, startedAt, action, strokeCount }
  let opaqueMode = false;
  let contentProtected = captureProtection !== false;

  function settleEntry(id, fn) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
    fn(entry);
  }

  function sendCmd(msg) {
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send("overlay-cmd", msg);
      } catch {}
    }
  }

  function clearAndHideImmediate(reason = "") {
    sendCmd({ cmd: "clearNow" });
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
    if (reason) console.log("AIRPILOT_OVERLAY_CLEAR_IMMEDIATE " + JSON.stringify({ wallAt: Date.now(), reason }));
  }

  function onDoneIpc(e, payload) {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    const id = payload?.id;
    const entry = pending.get(id);
    settleEntry(id, (en) => {
      if (entry.action.action === "clear_draw") {
        // 透明画布擦净后隐藏覆盖层恢复纯透明桌面；不透明画布保留浅色画板底色，避免擦除后露出桌面杂项
        if (!opaqueMode && pending.size === 0 && win && !win.isDestroyed()) win.hide();
      }
      const doneAt = Date.now();
      const info = {
        action: entry.action.action,
        shape: entry.action.shape || (entry.action.action === "draw_batch" ? "batch" : null),
        durationMs: doneAt - en.startedAt,
        drawWallMs: doneAt - en.startedAt,
        strokeCount: en.strokeCount,
        itemCount: Array.isArray(entry.action.items) ? entry.action.items.length : undefined,
      };
      console.log("AIRPILOT_OVERLAY_TIMING " + JSON.stringify({ ...info, wallAt: doneAt }));
      if (payload?.ok === false) en.resolve({ ok: true, interrupted: true });
      else en.resolve({ ok: true, ...info });
    });
  }

  function onFirstStrokeIpc(e, payload) {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    const entry = pending.get(payload?.id);
    if (!entry || entry.firstStrokeAt) return;
    entry.firstStrokeAt = Date.now();
    console.log(
      "AIRPILOT_OVERLAY_FIRST_STROKE " +
        JSON.stringify({ firstStrokeMs: entry.firstStrokeAt - entry.startedAt, wallAt: entry.firstStrokeAt, action: entry.action.action, shape: entry.action.shape || (entry.action.action === "draw_batch" ? "batch" : null), itemCount: Array.isArray(entry.action.items) ? entry.action.items.length : undefined }),
    );
  }

  ipcMain.on("overlay-done", onDoneIpc);
  ipcMain.on("overlay-first-stroke", onFirstStrokeIpc);

  function failAllPending(err) {
    for (const id of [...pending.keys()]) settleEntry(id, (en) => en.reject(err));
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return Promise.resolve(win);
    const b = screen.getPrimaryDisplay().bounds;
    win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      show: false,
      transparent: true,
      backgroundColor: "#00000000",
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      ...(nativeImage ? { icon: nativeImage } : {}),
      webPreferences: {
        preload: preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const w = win;
    w.setIgnoreMouseEvents(true, { forward: true });
    // 默认对屏幕采集排除覆盖层墨迹，防止模型把自己的笔画看回去；关闭后外部录屏可拍到墨迹
    if (typeof w.setContentProtection === "function") w.setContentProtection(contentProtected);
    // 覆盖层置顶层级略低于主悬浮条，主悬浮条在 onAfterShow 中再置顶确保始终压在最上方
    w.setAlwaysOnTop(true, "screen-saver");
    w.on("closed", () => {
      if (win === w) win = null;
      failAllPending(cancelError());
    });
    w.webContents.on("render-process-gone", () => {
      failAllPending(Error("覆盖层渲染进程异常退出"));
      if (win === w && !w.isDestroyed()) w.destroy();
    });
    readyPromise = w.loadFile(htmlPath).then(() => {
      if (win !== w || w.isDestroyed()) throw cancelError();
      return w;
    });
    return readyPromise;
  }

  function targetDipRect(t) {
    const primary = screen.getPrimaryDisplay().bounds;
    if (t && Number.isFinite(t.x) && Number.isFinite(t.y) && t.w > 0 && t.height > 0) {
      const raw = { x: Math.round(t.x), y: Math.round(t.y), width: Math.round(t.w), height: Math.round(t.height) };
      if (typeof screen.screenToDipRect === "function") {
        try {
          return screen.screenToDipRect(null, raw);
        } catch {}
      }
      return raw;
    }
    return primary;
  }

  async function perform(action, t, signal, opts = {}) {
    if (signal?.aborted) throw cancelError();
    const rectDip = targetDipRect(t);
    const display = screen.getDisplayMatching
      ? screen.getDisplayMatching(rectDip)
      : screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const geom = mapActionToOverlay(action, rectDip, bounds);
    const strokes = action.action === "draw" ? buildShapeStrokes(action, geom) : action.action === "draw_batch" ? buildBatchStrokes(action, geom) : null;

    if (opts.dryRun) {
      if (signal?.aborted) throw cancelError();
      return { ok: true, dryRun: true, strokeCount: strokes ? strokes.length : 0, itemCount: Array.isArray(action.items) ? action.items.length : undefined };
    }

    if (action.action === "clear_draw") {
      if (typeof opts.opaqueCanvas === "boolean") opaqueMode = opts.opaqueCanvas;
      if (!win || win.isDestroyed() || !win.isVisible()) {
        if (win && !win.isDestroyed()) sendCmd({ cmd: "clearNow" });
        return { ok: true, durationMs: 0, cleared: false };
      }
    } else {
      opaqueMode = opts.opaqueCanvas === true;
    }

    const w = await ensureWindow();
    const wasVisible = w.isVisible();
    if (!wasVisible) {
      w.setBounds(bounds);
      w.showInactive();
    } else {
      w.setBounds(bounds);
    }
    // Windows 上后显示的置顶窗口会插入到置顶带最前，显示后回调把主悬浮条重新提到覆盖层之上
    if (onAfterShow) {
      try {
        onAfterShow(w);
      } catch {}
    }
    if (signal?.aborted) throw cancelError();
    if (opts.checkLive) opts.checkLive();

    const id = seq++;
    return new Promise((resolve, reject) => {
      const entry = {
        action,
        startedAt: Date.now(),
        firstStrokeAt: 0,
        strokeCount: strokes ? strokes.length : 0,
        resolve,
        reject,
        signal,
        timer: null,
        onAbort: null,
      };
      entry.timer = setTimeout(() => {
        settleEntry(id, (en) => en.reject(Error("覆盖层动画超时未完成")));
      }, action.action === "draw_batch" ? 30000 : 20000);
      if (signal) {
        entry.onAbort = () => {
          // Esc、停止按钮、语音停止与新指令抢占都会经 Gate 触发这里：立即清掉墨迹并隐藏窗口
          clearAndHideImmediate("abort");
          settleEntry(id, (en) => en.reject(cancelError()));
        };
        if (signal.aborted) {
          clearTimeout(entry.timer);
          return reject(cancelError());
        }
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      pending.set(id, entry);
      if (action.action === "clear_draw") {
        if (!w.isVisible()) {
          settleEntry(id, (en) => en.resolve({ ok: true, durationMs: 0 }));
          return;
        }
        sendCmd({ cmd: "fadeClear", id, durationMs: 360 });
      } else {
        sendCmd({ cmd: "play", id, strokes, opaque: opts.opaqueCanvas === true });
      }
    });
  }

  function setOpaque(flag) {
    opaqueMode = !!flag;
    if (win && !win.isDestroyed()) sendCmd({ cmd: "setOpaque", opaque: opaqueMode });
  }

  // 提前加载隐藏的覆盖层渲染进程（不显示、不抢焦点），消除首次落笔前的窗口初始化等待
  function warm() {
    return ensureWindow().catch(() => {});
  }

  function destroy() {
    ipcMain.removeListener("overlay-done", onDoneIpc);
    ipcMain.removeListener("overlay-first-stroke", onFirstStrokeIpc);
    clearAndHideImmediate();
    failAllPending(cancelError());
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    readyPromise = null;
  }

  function setCaptureProtection(flag) {
    contentProtected = flag !== false;
    if (win && !win.isDestroyed() && typeof win.setContentProtection === "function") win.setContentProtection(contentProtected);
  }

  return {
    perform,
    destroy,
    clearAndHideImmediate,
    setOpaque,
    setCaptureProtection,
    warm,
    _peekWindow: () => win,
  };
}

module.exports = { createOverlayManager };
