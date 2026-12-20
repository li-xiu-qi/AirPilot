// 主进程 Silero VAD 旁路服务：管理 vad-child 子进程、按 streamId 对齐音频帧与迟到结果、
// 把 32ms 帧概率聚合成语音段起止事件；模型或 onnxruntime-node 不可用时优雅降级，绝不影响主进程与音频上行。
const fs = require("node:fs");
const path = require("node:path");
const { fork } = require("node:child_process");

function defaultForkChild(scriptPath, opts) {
  return fork(scriptPath, [], {
    execPath: process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...(opts?.env || {}) },
    serialization: "advanced",
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
}

function resolveUnpacked(p) {
  const unpacked = p.replace(/app\.asar([\\/])/i, "app.asar.unpacked$1");
  return unpacked !== p && fs.existsSync(unpacked) ? unpacked : p;
}

class VadService {
  constructor(opts = {}) {
    this.modelPath = resolveUnpacked(opts.modelPath || path.join(__dirname, "..", "vendor", "silero_vad.onnx"));
    this.childScriptPath = opts.childScriptPath || path.join(__dirname, "vad-child.js");
    this.forkChild = opts.forkChild || defaultForkChild;
    this.childEnv = opts.childEnv || {};
    this.startThreshold = opts.startThreshold ?? 0.5;
    this.endThreshold = opts.endThreshold ?? 0.35;
    this.startFrames = opts.startFrames ?? 2; // 连续 2 帧（64ms）确认起声
    this.endFrames = opts.endFrames ?? 16; // 连续 16 帧（512ms）静音确认语音段结束
    this.queueLimit = opts.queueLimit || 60; // 子进程初始化期间最多缓存 6 秒音频
    this.available = opts.available !== false;
    this.degradedReason = "";
    this.child = null;
    this.childReady = false;
    this._queue = [];
    this._streamId = null;
    this._closed = false;
    this._listeners = new Set();
    this._resetDetector();
    this.metrics = { pushes: 0, frames: 0, droppedStale: 0, speechStarts: 0, speechEnds: 0 };
  }

  isAvailable() {
    return this.available;
  }

  onEvent(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }

  _emit(ev) {
    for (const cb of this._listeners) {
      try {
        cb(ev);
      } catch {}
    }
  }

  _resetDetector() {
    this._run = 0;
    this._silence = 0;
    this._speaking = false;
  }

  _ensureChild() {
    if (this.child) return true;
    if (!this.available || this._closed) return false;
    if (!fs.existsSync(this.modelPath)) {
      this._degrade("缺少 Silero VAD 模型文件");
      return false;
    }
    let c;
    try {
      c = this.forkChild(this.childScriptPath, { env: { AIRPILOT_VAD_MODEL: this.modelPath, ...this.childEnv } });
    } catch (e) {
      this._degrade("VAD 子进程启动失败：" + String(e?.message || e).slice(0, 80));
      return false;
    }
    this.child = c;
    this.childReady = false;
    c.on("message", (m) => {
      if (this.child !== c) return;
      this._onChildMessage(m || {});
    });
    c.on("exit", (code) => {
      if (this.child !== c) return;
      this.child = null;
      this.childReady = false;
      if (!this._closed) this._degrade("VAD 子进程退出 code=" + code);
    });
    c.on("error", (e) => {
      if (this.child !== c) return;
      this._degrade("VAD 子进程错误：" + String(e?.message || e).slice(0, 80));
    });
    c.stderr?.on?.("data", () => {}); // 排空 stderr 防止管道阻塞
    return true;
  }

  _onChildMessage(m) {
    if (m.type === "ready") {
      this.childReady = true;
      const pending = this._queue.splice(0);
      for (const item of pending) this._send(item);
      return;
    }
    if (m.type === "init_error" || m.type === "runtime_error") {
      this._degrade(m.message || "VAD 推理错误");
      return;
    }
    if (m.type === "frames" && Array.isArray(m.frames)) {
      if (m.streamId !== this._streamId) {
        this.metrics.droppedStale += m.frames.length;
        return;
      }
      for (const f of m.frames) this._onFrame(f);
    }
  }

  _onFrame(f) {
    this.metrics.frames++;
    const p = Number(f.prob) || 0;
    if (p >= this.startThreshold) {
      this._run++;
      this._silence = 0;
    } else {
      this._run = 0;
      this._silence = p < this.endThreshold ? this._silence + 1 : 0;
    }
    if (!this._speaking && this._run >= this.startFrames) {
      this._speaking = true;
      this._silence = 0;
      this.metrics.speechStarts++;
      this._emit({ type: "speech_start", prob: p, frameSeq: f.frameSeq, at: performance.now(), streamId: this._streamId });
    } else if (this._speaking && this._silence >= this.endFrames) {
      this._speaking = false;
      this._silence = 0;
      this.metrics.speechEnds++;
      this._emit({ type: "speech_end", prob: p, frameSeq: f.frameSeq, at: performance.now(), streamId: this._streamId });
    }
  }

  _send(obj) {
    const c = this.child;
    if (!c || c.exitCode !== null || c.connected === false) return false;
    try {
      c.send(obj);
      return true;
    } catch {
      return false;
    }
  }

  // 推入 16kHz PCM16 音频；streamId 变化时自动重置模型状态并隔离旧流迟到帧
  push(buf, streamId) {
    if (!this.available || this._closed || !buf) return;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (this._streamId !== streamId) this.reset(streamId);
    if (!this._ensureChild()) return;
    this.metrics.pushes++;
    const msg = { cmd: "pcm", streamId, buf: b };
    if (!this.childReady) {
      if (this._queue.length >= this.queueLimit) this._queue.shift();
      this._queue.push(msg);
      return;
    }
    this._send(msg);
  }

  reset(streamId = null) {
    this._streamId = streamId;
    this._resetDetector();
    this._queue.length = 0;
    if (this.child && this.childReady) this._send({ cmd: "reset", streamId });
    else if (this.child) this._queue.push({ cmd: "reset", streamId });
  }

  _degrade(reason) {
    this.available = false;
    this.degradedReason = reason;
    this._queue.length = 0;
    this._resetDetector();
    this._killChild();
    this._emit({ type: "degraded", reason });
  }

  _killChild() {
    const c = this.child;
    this.child = null;
    this.childReady = false;
    if (!c || c.exitCode !== null) return;
    try {
      c.kill();
    } catch {}
  }

  close() {
    this._closed = true;
    this._listeners.clear();
    this._killChild();
  }

  destroySync() {
    this.close();
  }
}

module.exports = { VadService };
