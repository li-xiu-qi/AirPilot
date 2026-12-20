// 动态视野采集器（Electron 主进程侧，纯依赖注入，不直接 require Electron）。
// 解耦三件事：本地采集源（屏幕源合成画面，含弹窗与菜单）、模型看到的画面（窗口外扩裁剪或整屏）、允许点击的范围（由 desktop 校验）。
// 隐私底线：window 严格模式下任何路径都不返回整屏图像；auto 模式平时也只返回窗口外扩局部裁剪，只有关联弹窗出界或连续坏帧才切整屏。
const {
  normalizeViewConfig,
  rectOfTarget,
  computeWindowCropRect,
  inspectFrameHealth,
  cropScreenImage,
  rectContains,
} = require("./vision");

function abortedError() {
  return Object.assign(Error("任务已取消"), { code: "ABORTED" });
}

function unhealthyError(reason) {
  return Object.assign(Error("窗口画面暂时读不到，请确认窗口可见后重试（" + (reason || "bad_frame") + "）"), {
    code: "FRAME_UNHEALTHY",
    frameReason: reason,
  });
}

function waitWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortedError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortedError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function freshFrameTimeoutError(timeoutMs, deferred) {
  return Object.assign(Error("等不到操作后的新画面，已暂停（等待超时 " + Math.round(timeoutMs) + " ms）"), {
    code: "FRESH_FRAME_TIMEOUT",
    deferredFrames: deferred,
  });
}

function createVisionCapture({
  desktopCapturer,
  screen,
  desktop,
  getConfig,
  isTest = false,
  getTestImage = null,
  sleep = null,
  retryDelayMs = 80,
  solidRetries = 1,
  onViewChange = null,
  nowMono = () => performance.now(),
}) {
  const doSleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let state = { mode: "window", reason: "init", epoch: 0 };
  let lastFailureReason = "empty";

  function beginTask() {
    const cfg = normalizeViewConfig(getConfig?.() || {});
    state = {
      mode: cfg.viewMode === "screen" ? "screen" : "window",
      reason: cfg.viewMode === "screen" ? "config_screen" : "task_start",
      epoch: state.epoch + 1,
    };
    return { ...state };
  }

  function endTask() {
    state = { mode: "window", reason: "idle", epoch: state.epoch };
  }

  function switchTo(mode, reason) {
    if (state.mode !== mode) {
      state = { mode, reason, epoch: state.epoch + 1 };
      try {
        onViewChange?.({ viewMode: mode, reason, epoch: state.epoch });
      } catch {}
    } else if (reason) {
      state = { ...state, reason };
    }
  }

  function displayInfoFor(targetRect) {
    if (screen && screen.screenToDipRect && screen.getDisplayMatching && screen.dipToScreenRect) {
      try {
        const dip = screen.screenToDipRect(null, targetRect);
        const display = screen.getDisplayMatching(dip);
        const phys = screen.dipToScreenRect(null, display.bounds);
        return { display, displayPhys: { x: phys.x, y: phys.y, width: phys.width, height: phys.height } };
      } catch {}
    }
    const pad = 240;
    return {
      display: null,
      displayPhys: { x: targetRect.x - pad, y: targetRect.y - pad, width: targetRect.width + pad * 2, height: targetRect.height + pad * 2 },
    };
  }

  async function getScreenImage(displayPhys, display, signal) {
    if (signal?.aborted) throw abortedError();
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: Math.max(1, Math.round(displayPhys.width)),
        height: Math.max(1, Math.round(displayPhys.height)),
      },
      fetchWindowIcons: false,
    });
    if (signal?.aborted) throw abortedError();
    if (!sources || !sources.length) return null;
    const byDisplayId = display && display.id !== undefined
      ? sources.find((s) => String(s.display_id) === String(display.id))
      : null;
    return (byDisplayId || sources[0]).thumbnail || null;
  }

  // 连续抓 retries+1 次，返回第一个通过健康检查的对象（produce 返回非空即代表可用），避免额外重抓导致图像与坐标框错位
  async function grabWithRetry(produce, signal) {
    let lastHealth = { healthy: false, reason: "empty" };
    for (let attempt = 0; attempt <= solidRetries; attempt++) {
      if (signal?.aborted) throw abortedError();
      const out = await produce();
      lastHealth = out?.health || { healthy: false, reason: "empty" };
      if (out && out.value && lastHealth.healthy) return out.value;
      if (attempt < solidRetries) await doSleep(retryDelayMs, signal);
    }
    lastFailureReason = lastHealth.reason;
    return null;
  }

  async function grabWindowCrop(cropRect, displayPhys, display, signal) {
    let capturedAt = 0;
    const img = await grabWithRetry(async () => {
      capturedAt = nowMono(); // 发起 getSources 前的单调时刻，作为该帧物理像素采集时间的严格下界
      const full = await getScreenImage(displayPhys, display, signal);
      if (!full || full.isEmpty?.()) return { value: null, health: { healthy: false, reason: "empty" } };
      const mapped = cropScreenImage(full, displayPhys, cropRect);
      return { value: { ...mapped, capturedAt }, health: inspectFrameHealth(mapped.image) };
    }, signal);
    return img;
  }

  function windowResult(mapped, displayPhys, paddingPx, reason, popupUnion) {
    return {
      image: mapped.image,
      frame: {
        viewMode: "window",
        sourceKind: "screen_crop",
        cropRect: mapped.cropRect,
        displayBounds: { ...displayPhys },
        paddingPx,
        epoch: state.epoch,
        reason,
        popupUnion: !!popupUnion,
        capturedAt: mapped.capturedAt,
      },
    };
  }

  async function captureFrame(target, signal, opts = {}) {
    const minAfter = typeof opts.minCapturedAfter === "number" ? opts.minCapturedAfter : null;
    if (minAfter === null) return captureOnce(target, signal);

    // 新鲜帧栅栏：只放行采集时刻严格晚于 minAfter 且通过纯色废帧检测的帧，超时抛 FRESH_FRAME_TIMEOUT
    const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 2500;
    const deadline = nowMono() + timeoutMs;
    let deferred = 0;
    for (;;) {
      if (signal?.aborted) throw abortedError();
      let out = null;
      try {
        out = await captureOnce(target, signal);
      } catch (e) {
        if (signal?.aborted || e.code === "ABORTED") throw abortedError();
        if (e.code !== "FRAME_UNHEALTHY") throw e;
        deferred++; // 废帧同样拦截在栅栏内重试，不把纯色坏帧交给模型
      }
      if (out?.frame && typeof out.frame.capturedAt === "number" && out.frame.capturedAt > minAfter) {
        out.frame.deferredFrames = deferred;
        return out;
      }
      if (out) deferred++;
      if (nowMono() >= deadline) throw freshFrameTimeoutError(timeoutMs, deferred);
      await waitWithSignal(Math.min(40, Math.max(5, deadline - nowMono())), signal);
    }
  }

  async function captureOnce(target, signal) {
    if (signal?.aborted) throw abortedError();
    if (isTest && getTestImage) {
      const requestedAt = nowMono();
      const testImg = getTestImage();
      if (testImg) {
        return {
          image: testImg,
          frame: {
            viewMode: "window",
            sourceKind: "selftest",
            cropRect: target ? rectOfTarget(target) : null,
            epoch: state.epoch,
            reason: "selftest",
            capturedAt: requestedAt,
          },
        };
      }
    }
    if (!target) throw Error("请先选中要控制的窗口");
    if (desktop?.check) desktop.check(target);

    const cfg = normalizeViewConfig(getConfig?.() || {});
    // 严格 window 档随时压过自动切换留下的粘性整屏状态，保证隐私设置立即生效
    if (cfg.viewMode === "window") state = { ...state, mode: "window" };
    else if (cfg.viewMode === "screen" && state.mode !== "screen") switchTo("screen", "config_screen");

    const targetRect = rectOfTarget(target);
    const { display, displayPhys } = displayInfoFor(targetRect);
    const baseCrop = computeWindowCropRect(targetRect, displayPhys, cfg.viewPadding);
    let popups = [];
    if (desktop?.listRelatedPopups) {
      try {
        popups = (desktop.listRelatedPopups(target) || []).filter((p) => p && p.rect && p.rect.width > 0 && p.rect.height > 0);
      } catch {
        popups = [];
      }
    }
    const outsidePopups = popups.filter((p) => !rectContains(baseCrop, p.rect, 2));

    // 关联弹窗或菜单超出窗口外扩裁剪框：auto 切整屏看全；window 严格档并入局部并集
    if (state.mode === "window" && outsidePopups.length) {
      if (cfg.viewMode === "window") {
        const unionCrop = computeWindowCropRect(targetRect, displayPhys, cfg.viewPadding, outsidePopups.map((p) => p.rect));
        const mapped = await grabWindowCrop(unionCrop, displayPhys, display, signal);
        if (!mapped) throw unhealthyError(lastFailureReason);
        return windowResult(mapped, displayPhys, cfg.viewPadding, "popup_union", true);
      }
      switchTo("screen", "popup_outside_window");
    }

    if (state.mode === "window") {
      const mapped = await grabWindowCrop(baseCrop, displayPhys, display, signal);
      if (mapped) return windowResult(mapped, displayPhys, cfg.viewPadding, state.reason || "window_crop", false);
      // 窗口局部裁剪连续坏帧：window 严格档先尝试并入关联弹窗的并集裁剪；auto 切换整屏兜底
      if (cfg.viewMode === "window") {
        if (popups.length) {
          const unionCrop = computeWindowCropRect(targetRect, displayPhys, cfg.viewPadding, popups.map((p) => p.rect));
          const uni = await grabWindowCrop(unionCrop, displayPhys, display, signal);
          if (uni) return windowResult(uni, displayPhys, cfg.viewPadding, "popup_union", true);
        }
        throw unhealthyError(lastFailureReason);
      }
      switchTo("screen", "window_bad_frames");
    }

    // 整屏视野分支：每次发送模型前同样过废帧检测，连续坏帧抛明确错误不喂模型
    let screenCapturedAt = 0;
    const screenImg = await grabWithRetry(async () => {
      screenCapturedAt = nowMono();
      const full = await getScreenImage(displayPhys, display, signal);
      if (!full || full.isEmpty?.()) return { value: null, health: { healthy: false, reason: "empty" } };
      return { value: full, health: inspectFrameHealth(full) };
    }, signal);
    if (!screenImg) throw unhealthyError(lastFailureReason);
    return {
      image: screenImg,
      frame: {
        viewMode: "screen",
        sourceKind: "screen",
        cropRect: { ...displayPhys },
        displayBounds: { ...displayPhys },
        paddingPx: 0,
        epoch: state.epoch,
        reason: state.reason,
        capturedAt: screenCapturedAt,
      },
    };
  }

  return {
    beginTask,
    endTask,
    captureFrame,
    getState: () => ({ ...state }),
  };
}

module.exports = { createVisionCapture };
