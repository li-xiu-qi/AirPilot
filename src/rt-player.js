// 实时语音前台扬声器播放器（UMD：浏览器 <script> 与 Node 单测共用）。
// 按 Web Audio 硬件时钟连续排程 24 kHz float32 PCM；打断时按排程时钟 nextTime 计算未播秒数并停止所有未播源。
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RtPlayer = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function decodeF32(base64) {
    let bytes;
    if (typeof atob === "function") {
      const bin = atob(base64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = Buffer.from(base64, "base64");
    }
    const n = Math.floor(bytes.byteLength / 4);
    const out = new Float32Array(n);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 4);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, true);
    return out;
  }

  const UNDERRUN_FADE_IN_SEC = 0.005;
  const UNDERRUN_STEP_SEC = 0.08;
  const UNDERRUN_MAX_EXTRA_SEC = 0.24;
  const UNDERRUN_MAX_BUFFER_SEC = 0.4;

  class RtPlayer {
    constructor(opts = {}) {
      this.sampleRate = opts.sampleRate || 24000;
      this.delayMs = Number.isFinite(opts.delayMs) ? opts.delayMs : 120;
      this.contextFactory = opts.contextFactory || (() => new AudioContext());
      this.setTimeoutFn = opts.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
      this.ctx = null;
      this.gain = null;
      this.nextTime = 0;
      this.inTurn = false;
      this.turnUnderruns = 0;
      this.underrunCount = 0;
      this.sources = new Set();
      this.interruptCount = 0;
      this.droppedSecTotal = 0;
    }

    ensureContext() {
      if (!this.ctx || this.ctx.state === "closed") {
        this.ctx = this.contextFactory();
        this.gain = this.ctx.createGain ? this.ctx.createGain() : null;
        if (this.gain) {
          try {
            this.gain.gain.setValueAtTime(1, this.ctx.currentTime);
          } catch {}
          this.gain.connect(this.ctx.destination);
        }
        this.nextTime = this.ctx.currentTime;
      }
      if (this.ctx.state === "suspended") this.ctx.resume?.();
      return this.ctx;
    }

    // 返回该段音频时长（秒）；若上下文已关闭或数据为空返回 0。
    // 仅在轮次首包或真实发生欠载（nextTime <= currentTime）时才重新施加预缓冲，杜绝反向抖动插静音。
    enqueue(base64) {
      if (!base64 || typeof base64 !== "string") return 0;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state === "closed") return 0;
      const samples = decodeF32(base64);
      if (!samples.length) return 0;
      const now = ctx.currentTime;
      const delaySec = this.delayMs / 1000;
      const isUnderrun = this.inTurn && this.nextTime <= now;
      let playSamples = samples;
      if (isUnderrun) {
        playSamples = new Float32Array(samples);
        const fadeSamples = Math.min(playSamples.length, Math.round(this.sampleRate * UNDERRUN_FADE_IN_SEC));
        for (let i = 0; i < fadeSamples; i++) playSamples[i] *= i / fadeSamples;
      }
      const buffer = ctx.createBuffer(1, playSamples.length, this.sampleRate);
      buffer.getChannelData(0).set(playSamples);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.gain || ctx.destination);
      let startAt;
      if (!this.inTurn) {
        this.turnUnderruns = 0;
        startAt = Math.max(this.nextTime, now + delaySec);
      } else if (this.nextTime > now) {
        // 缓冲区尚未播空，直接紧接前一片段末端，实现零缝隙连续播放
        startAt = this.nextTime;
      } else {
        // 真实欠载：按连续欠载次数自适应抬升重缓冲余量，配合 5ms 淡入消除爆音
        this.turnUnderruns++;
        this.underrunCount++;
        const extraSec =
          this.delayMs > 0 && this.turnUnderruns >= 2
            ? Math.min(UNDERRUN_MAX_EXTRA_SEC, (this.turnUnderruns - 1) * UNDERRUN_STEP_SEC)
            : 0;
        const rebufferSec =
          extraSec > 0 ? Math.max(delaySec, Math.min(UNDERRUN_MAX_BUFFER_SEC, delaySec + extraSec)) : delaySec;
        startAt = now + rebufferSec;
      }
      src.start(startAt);
      const dur = playSamples.length / this.sampleRate;
      this.inTurn = true;
      this.nextTime = startAt + dur;
      this.sources.add(src);
      src.onended = () => {
        this.sources.delete(src);
        try {
          src.disconnect?.();
        } catch {}
      };
      return dur;
    }

    endTurn() {
      this.inTurn = false;
      this.turnUnderruns = 0;
    }

    // 立即打断：按实际排程时钟计算未播时长，停止全部已排程源，返回未播秒数
    interrupt() {
      if (!this.ctx) return 0;
      const now = this.ctx.currentTime;
      const droppedSec = Math.max(0, this.nextTime - now);
      if (this.gain?.gain) {
        try {
          this.gain.gain.cancelScheduledValues(now);
          this.gain.gain.setValueAtTime(1, now);
          this.gain.gain.linearRampToValueAtTime(0, now + 0.012);
        } catch {}
      }
      for (const src of this.sources) {
        try {
          src.stop(now + 0.015);
        } catch {}
      }
      this.sources.clear();
      this.nextTime = 0;
      this.inTurn = false;
      this.turnUnderruns = 0;
      this.interruptCount++;
      this.droppedSecTotal += droppedSec;
      // 25ms 后恢复总线增益供下一句新播报使用
      this.setTimeoutFn(() => {
        if (!this.gain?.gain || !this.ctx) return;
        try {
          this.gain.gain.cancelScheduledValues(this.ctx.currentTime);
          this.gain.gain.setValueAtTime(1, this.ctx.currentTime);
        } catch {}
      }, 25);
      return droppedSec;
    }

    isPlaying() {
      if (!this.ctx || this.ctx.state !== "running") return false;
      return this.nextTime > this.ctx.currentTime + 0.05 || this.sources.size > 0;
    }

    close() {
      if (!this.ctx) return;
      try {
        this.interrupt();
      } catch {}
      const ctx = this.ctx;
      this.ctx = null;
      this.gain = null;
      this.nextTime = 0;
      this.sources.clear();
      try {
        ctx.close?.();
      } catch {}
    }
  }

  return { RtPlayer, decodeF32 };
});
