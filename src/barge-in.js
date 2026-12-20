// 插话动作暂停门：疑似插话时只阻塞后续 GUI 动作下发，不中止任务 token。
// 恢复或取消（signal abort）时唤醒等待者；取消与确认门禁语义由外层 Gate/confirmAction 保证，绝不自动放行。
function cancelledErr(msg = "任务已取消") {
  return Object.assign(Error(msg), { code: "CANCELLED" });
}

class ActionPauseGate {
  constructor() {
    this.paused = false;
    this.reason = "";
    this.since = 0;
    this.version = 0;
    this._waiters = new Set();
  }

  isPaused() {
    return this.paused;
  }

  snapshot() {
    return { paused: this.paused, reason: this.reason, since: this.since, version: this.version };
  }

  pause(reason = "speech_barge_in") {
    if (this.paused) return false;
    this.paused = true;
    this.reason = reason;
    this.since = Date.now();
    this.version++;
    return true;
  }

  resume() {
    const was = this.paused;
    this.paused = false;
    this.reason = "";
    if (!was) return false;
    this.version++;
    const list = [...this._waiters];
    this._waiters.clear();
    for (const w of list) w.finish(true);
    return true;
  }

  waitIfPaused(signal) {
    if (signal?.aborted) return Promise.reject(cancelledErr());
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = {
        finish: (ok) => {
          signal?.removeEventListener("abort", onAbort);
          this._waiters.delete(w);
          if (ok) resolve();
          else reject(cancelledErr());
        },
      };
      const onAbort = () => w.finish(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      this._waiters.add(w);
    });
  }
}

module.exports = { ActionPauseGate };
