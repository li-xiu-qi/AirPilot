// 实时语音前台主进程管理器（不直接 require Electron，全部外部能力经 deps 注入，便于单测与隔离验证）。
// 负责：纯 Node 子进程生命周期、渲染进程采音与播报路由、前台工具分发、
// 确认门禁提醒事件、真实结果回灌、限流或异常时回落原语音识别模式。
const path = require("node:path");
const { fork } = require("node:child_process");
const { isLoud } = require("./speech");
const { chatVision } = require("./models");
const { DEFAULT_MODEL, DEFAULT_REALTIME_URL } = require("./o5-front");
const { isLocalWsUrl } = require("./openai-rt-front");

const REALTIME_PROFILE_ID = "realtime-o5";

class RealtimeVoiceManager {
  constructor(deps) {
    this.deps = deps;
    this.childScriptPath = deps.childScriptPath || path.join(__dirname, "rt-child.js");
    this.active = false; // 通话（含连接中）是否激活
    this.ready = false; // 服务端会话是否就绪（就绪后渲染进程开麦采集）
    this.voiceOut = true; // 是否输出语音；false 为纯控制静音模式
    this.epoch = 0; // 每次启动递增，渲染进程据此重置采音与播放器
    this.stopping = false;
    this.child = null;
    this._childExited = true;
    this._killTimer = null;
    this._loudRun = 0;
    this._lastBargeInAt = -Infinity;
    this._playbackEndAt = 0;
    this._speechEpisode = false;
    this._pauseForSpeech = false;
    this._speechToolSeen = false;
    this._resumeTimer = null;
    this._speechPauseTimer = null;
    this.resumeGraceMs = Number(deps.resumeGraceMs) >= 0 ? Number(deps.resumeGraceMs) : 600;
    this.maxSpeechPauseMs = Number(deps.maxSpeechPauseMs) > 0 ? Number(deps.maxSpeechPauseMs) : 12000;
    this._turnText = "";
    this._heardTimer = null;
    this._notifiedConfirms = new Set();
    this._confirmNotifyTimers = new Map();
    this.confirmNotifyDelayMs = Number.isFinite(deps.confirmNotifyDelayMs) ? Math.max(0, deps.confirmNotifyDelayMs) : 3000;
    this._activeDispatch = null; // { instruction, token, taskId, revision, startedAt, stopped }
    this._taskSeq = 0;
    this.lastDroppedSec = 0;
    this.metrics = { interrupts: 0, suppressedFallbacks: 0, toolCalls: [], standaloneSent: [], taskEvents: [] };
    this._connectOverrides = deps.connectOverrides || {};
  }

  isEnabled() {
    return this.deps.getConfig().voiceFront === "realtime";
  }

  setConnectOverrides(obj) {
    this._connectOverrides = { ...(obj || {}) };
  }

  getState() {
    return {
      rtActive: this.active,
      rtCapture: this.active && this.ready,
      rtEpoch: this.epoch,
    };
  }

  toggle() {
    if (this.active) {
      this.stop("已结束实时语音");
      return false;
    }
    return this.start();
  }

  start() {
    if (this.active) return true;
    const cfg = this.deps.getConfig();
    const rtProfile = cfg.profiles?.[REALTIME_PROFILE_ID] || {};
    const envKey = rtProfile.apiKeyEnv && process.env[rtProfile.apiKeyEnv] ? String(process.env[rtProfile.apiKeyEnv]).trim() : "";
    const apiKey = cfg.profileKeys?.[REALTIME_PROFILE_ID] || envKey;
    const rtUrl = rtProfile.url || DEFAULT_REALTIME_URL;
    const rtProtocol = rtProfile.protocol || "fc_v5";
    this.isLive = rtProtocol === "gpt_live";
    const localBackend = rtProtocol === "fc_backend";
    this.localBackend = localBackend;
    if (localBackend && !isLocalWsUrl(rtUrl)) {
      this.deps.setStatus("本地实时语音地址无效", "请使用回环地址，例如 ws://127.0.0.1:19095/backend");
      return false;
    }
    const allowNoKey = localBackend || (rtProtocol === "openai_realtime" || rtProtocol === "gpt_live") && isLocalWsUrl(rtUrl);
    if (!apiKey && !allowNoKey) {
      this.deps.startFallbackAsr?.();
      this.deps.setStatus("请填实时语音密钥", "已先切回普通语音识别，也可打字输入");
      this.deps.displayHeard("");
      return false;
    }

    this.active = true;
    this.ready = false;
    this.voiceOut = cfg.rtVoiceOut !== false;
    this.stopping = false;
    this.epoch++;
    this._loudRun = 0;
    this._playbackEndAt = 0;
    this._resetBargeState();
    this._turnText = "";
    this._notifiedConfirms = new Set();
    this._activeDispatch = null;
    this._taskSeq = 0;

    let child;
    try {
      child = (this.deps.forkChild || defaultForkChild)(this.childScriptPath);
    } catch (e) {
      this.active = false;
      this.deps.setStatus("实时语音启动失败", String(e.message || e).slice(0, 60));
      if (!localBackend) this.deps.startFallbackAsr?.();
      return false;
    }
    this.child = child;
    this._childExited = false;

    child.on("message", (m) => {
      if (this.child === child) this._onChildMessage(m);
    });
    child.on("exit", (code) => this._onChildExit(code, child));
    child.on("error", (err) => {
      if (this.child === child && this.active && !this.stopping) {
        this._onConnectFailure(false, String(err?.message || err).slice(0, 80));
      }
    });
    child.stderr?.on?.("data", () => {}); // 排空 stderr 防止管道阻塞，不输出到日志避免意外泄漏

    this.deps.setStatus("正在连接实时语音", "准备语音通道与麦克风");
    this.deps.escapeRegister?.();
    this._sendToChild({
      cmd: "start",
      apiKey: localBackend ? "" : apiKey,
      protocol: rtProtocol,
      model: rtProfile.model || DEFAULT_MODEL,
      realtimeUrl: rtUrl,
      voiceOut: this.voiceOut,
      ...this._connectOverrides,
    });
    this.deps.onChange?.();
    return true;
  }

  _sendToChild(obj) {
    const c = this.child;
    if (!c || c.exitCode !== null || c.connected === false) return false;
    try {
      c.send(obj);
      return true;
    } catch {
      return false;
    }
  }

  _onChildMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "event") {
      const f = msg.fields || {};
      if (msg.event === "voice_control" && this.isLive && this.active && this.ready && !this.stopping) {
        if (f.intent === "pause" || (f.intent === "resume" && this.voicePaused)) {
          this._resetBargeState();
          this.voicePaused = f.intent === "pause";
          if (this.voicePaused) {
            this.deps.invalidateReply?.();
            if (this.card) this.card.heard = false;
            this.deps.pauseActions?.("voice_pause");
          } else this.deps.resumeActions?.("voice_resume");
        }
        return;
      }
      if (msg.event === "status") {
        if (f.state === "ready" && this.active && !this.stopping) {
          this.ready = true;
          if (this.voiceOut) this.deps.setStatus("实时语音中", "直接说话，随时可插话或喊停");
          else this.deps.setStatus("静音纯控制中", "直接说话下指令，不输出语音");
          this.deps.onChange?.();
        }
      } else if (msg.event === "retry_wait" && this.active && !this.stopping) {
        const sec = Math.max(1, Math.ceil(f.waitMs / 1000));
        this.deps.setStatus(
          f.busy ? "语音名额正忙" : "语音连接重试中",
          f.busy ? `通道被占用，约 ${sec} 秒后重试（第 ${f.attempt}/${f.maxRetries} 次）` : `连接波动，约 ${sec} 秒后重试`,
        );
        this.deps.onChange?.();
      } else if (msg.event === "audio" && this.active && this.ready && this.voiceOut) {
        const durMs = (Number(f.durationSec) || 0) * 1000;
        this._playbackEndAt = Math.max(this._playbackEndAt, performance.now()) + durMs;
        this.deps.sendRenderer({ type: "audio", audio: f.audio, unitIndex: f.unitIndex });
      } else if (msg.event === "speech_text" && this.active && this.voiceOut) {
        this._turnText += f.text || "";
        const text = this._turnText.trim();
        if (text) {
          clearTimeout(this._heardTimer);
          this._heardTimer = setTimeout(() => {
            if (this.active) this.deps.displayHeard(text.slice(0, 120), "ai");
          }, 120);
        }
      } else if (msg.event === "turn_end" && this.active) {
        clearTimeout(this._heardTimer);
        const text = this._turnText.trim();
        if (text) this.deps.displayHeard(text.slice(0, 120), "ai");
        this._turnText = "";
        this.deps.sendRenderer?.({ type: "turn_end", epoch: this.epoch });
        // 疑似插话后 O5 未派新活也未喊停就结束了本轮：按误触发/普通应答恢复被暂停的后台任务
        if (this._pauseForSpeech && !this._speechToolSeen) this._scheduleSpeechResume("turn_end_no_tool", 400);
      } else if (msg.event === "disconnected" && this.active && !this.stopping) {
        this._onConnectFailure(false, "实时语音连接已断开", "实时语音已断开");
      } else if (msg.event === "session_error" && this.active && !this.stopping) {
        // 非致命会话错误先只在详情提示，不立即踢下线（连接断开由 disconnected 处理）
        this.deps.setStatus("实时语音提示", String(f.message || "会话提示").slice(0, 30));
      }
      return;
    }
    if (msg.type === "connect_failed") {
      if (this.active && !this.stopping) this._onConnectFailure(!!msg.busy, msg.message || "");
      return;
    }
    if (msg.type === "tool_call") {
      const child = this.child;
      if (!this.active || !this.ready || this.stopping || !child) return;
      this._handleToolCall(msg.name, msg.arguments || {})
        .then((result) => {
          if (this.child !== child) return;
          this._sendToChild({ type: "tool_result", callId: msg.callId, result: result || { status: "ok" } });
        })
        .catch((e) => {
          if (this.child !== child) return;
          this._sendToChild({ type: "tool_result", callId: msg.callId, result: { status: "error", message: String(e?.message || e).slice(0, 120) } });
        });
      return;
    }
    if (msg.type === "interrupt_done" && typeof msg.droppedSec === "number") {
      // 渲染进程回执到达后会用真实扬声器时钟数值覆盖这里
      if (!this._rendererDropReqId || msg.reqId === this._rendererDropReqId) this.lastDroppedSec = msg.droppedSec;
    }
  }

  _onChildExit(code, child) {
    if (child && child !== this.child) return;
    this._childExited = true;
    this.child = null;
    clearTimeout(this._killTimer);
    if (!this.active || this.stopping) return;
    this._onConnectFailure(false, "语音子进程意外退出 code=" + code, "实时语音已退出");
  }

  _onConnectFailure(busy, detailMsg, statusText) {
    if (!this.active || this.stopping) return;
    this.metrics.suppressedFallbacks++;
    this._cleanupSessionState();
    this._terminateChild();
    if (!this.localBackend) this.deps.startFallbackAsr?.();
    this.deps.setStatus(
      statusText || (busy ? "实时语音名额正忙" : "实时语音暂不可用"),
      this.localBackend ? "请检查本地语音服务和连接后重新开麦" : "已自动切回普通语音识别，说完一句即执行",
    );
    this.deps.displayHeard("");
    this.deps.onChange?.();
    return detailMsg;
  }

  _cleanupSessionState() {
    this.onConfirmClosed();
    this.active = false;
    this.ready = false;
    this._playbackEndAt = 0;
    this._loudRun = 0;
    this._resetBargeState();
    this.deps.resumeActions?.("session_cleanup");
    clearTimeout(this._heardTimer);
    this._clearConfirmTimers();
    this._turnText = "";
    this.deps.sendRenderer({ type: "session_stop", epoch: this.epoch });
    this.deps.escapeIdle?.(false);
  }

  _terminateChild() {
    const c = this.child;
    if (!c) return;
    this.child = null;
    if (c.exitCode !== null) {
      this._childExited = true;
      return;
    }
    try {
      c.send({ cmd: "close" });
    } catch {}
    // 优雅关闭兜底：1.5 秒后仍未退出则强杀，保证 0 残留进程与连接
    this._killTimer = setTimeout(() => {
      try {
        if (c.exitCode === null) c.kill();
      } catch {}
    }, 1500);
    this._killTimer.unref?.();
    c.once?.("exit", () => {
      clearTimeout(this._killTimer);
      this._childExited = true;
    });
  }

  stop(reason = "已结束实时语音") {
    if (!this.active) return false;
    this.stopping = true;
    if (this._activeDispatch) this._activeDispatch.stopped = true;
    this._cleanupSessionState();
    // 挂断语音时同步停掉仍在跑的后台任务与确认卡（与原有 stopMic 语义一致），绝不放行
    try {
      this.deps.cancelTask?.("voice_hangup");
    } catch {}
    try {
      this.deps.releaseHeldInput?.();
    } catch {}
    this._terminateChild();
    this.stopping = false;
    this.deps.setStatus(reason, "可再次点击麦克风开始，或打字输入");
    this.deps.displayHeard("");
    this.deps.onChange?.();
    return true;
  }

  // 应用退出或渲染进程崩溃时同步强杀子进程，确保 0 残留
  destroySync() {
    this._resetBargeState();
    const c = this.child;
    this.active = false;
    this.ready = false;
    clearTimeout(this._heardTimer);
    if (c && c.exitCode === null) {
      try {
        c.kill();
      } catch {}
    }
    this.child = null;
  }

  _vadAvailable() {
    const v = this.deps.isVadAvailable;
    return typeof v === "function" ? !!v() : !!v;
  }

  _resetBargeState() {
    this.voicePaused = false;
    clearTimeout(this._resumeTimer);
    clearTimeout(this._speechPauseTimer);
    this._resumeTimer = null;
    this._speechPauseTimer = null;
    this._speechEpisode = false;
    this._pauseForSpeech = false;
    this._speechToolSeen = false;
  }

  _scheduleSpeechResume(tag, delayMs) {
    clearTimeout(this._resumeTimer);
    this._resumeTimer = setTimeout(() => {
      this._resumeTimer = null;
      if (!this.active || !this._pauseForSpeech || this._speechToolSeen) return;
      this._pauseForSpeech = false;
      clearTimeout(this._speechPauseTimer);
      this._speechPauseTimer = null;
      this.deps.resumeActions?.(tag);
    }, delayMs);
    this._resumeTimer.unref?.();
  }

  // Silero VAD 起声：按语音段去抖，每段插话只打断一次停播并暂停后台动作，不取消任务
  onVadSpeechStart() {
    if (!this.active || this.stopping || this._speechEpisode) return false;
    this._speechEpisode = true;
    if (this.card) {
      this.deps.invalidateReply?.();
      this.card.heard = !this.voicePaused && (!this._playbackEndAt || performance.now() > this._playbackEndAt + 200);
    }
    this._speechToolSeen = false;
    clearTimeout(this._resumeTimer);
    this._resumeTimer = null;

    const now = performance.now();
    if (this.voiceOut && now < this._playbackEndAt + 200) this.interruptPlayback("vad_barge_in");

    if (this.voicePaused) return true;
    const hasTask = typeof this.deps.getActiveTask === "function" || typeof this.deps.hasPendingConfirm === "function"
      ? !!(this.deps.getActiveTask?.() || this.deps.hasPendingConfirm?.())
      : !!this.deps.pauseActions;
    if (hasTask && this.deps.pauseActions) {
      this._pauseForSpeech = true;
      this.deps.pauseActions("vad_barge_in");
      clearTimeout(this._speechPauseTimer);
      this._speechPauseTimer = setTimeout(() => {
        this._speechPauseTimer = null;
        if (!this.active || !this._pauseForSpeech || this._speechToolSeen) return;
        this._pauseForSpeech = false;
        this.deps.resumeActions?.("speech_pause_max");
      }, this.maxSpeechPauseMs);
      this._speechPauseTimer.unref?.();
    }
    return true;
  }

  onVadSpeechEnd() {
    if (!this.active) return;
    this._speechEpisode = false;
    if (this._pauseForSpeech && !this._speechToolSeen) {
      this._scheduleSpeechResume("speech_end_no_tool", this.resumeGraceMs);
    }
  }

  // 渲染进程 100ms 粒度 16kHz Int16LE 音频块：全部原样上行给 O5，绝不裁剪
  pushAudio(buf) {
    if (!this.active || !this.ready || !buf) return;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this._sendToChild({ cmd: "audio", buf: b });

    if (this.card && !this._vadAvailable() && (!this._playbackEndAt || performance.now() > this._playbackEndAt + 200)) {
      const card = this.card;
      card.loud = isLoud(b) ? card.loud + 1 : 0;
      if (card.loud === 2) {
        this.deps.invalidateReply?.();
        card.heard = !this.voicePaused;
      }
    }
    // VAD 可用时由 VAD 事件驱动打断；VAD 缺失/降级时回退原有能量检测
    if (this._vadAvailable()) {
      this._loudRun = 0;
      return;
    }
    const now = performance.now();
    if (this.voiceOut && now < this._playbackEndAt + 200) {
      const loud = isLoud(b);
      this._loudRun = loud ? this._loudRun + 1 : 0;
      if (this._loudRun >= 2 && now - this._lastBargeInAt > 1200) {
        this._loudRun = 0;
        this._lastBargeInAt = now;
        this.interruptPlayback("user_barge_in");
      }
    } else {
      this._loudRun = 0;
    }
  }

  // 由渲染进程报告的真实扬声器排程时钟未播秒数回执
  onRendererInterrupted(info) {
    if (typeof info?.droppedSec === "number" && info.droppedSec >= 0) this.lastDroppedSec = info.droppedSec;
  }

  interruptPlayback(reason = "user_barge_in") {
    if (!this.active) return 0;
    this.metrics.interrupts++;
    // 立即通知子进程设置丢弃窗口（不等渲染进程回执），同时让渲染进程立刻停止扬声器源
    this._sendToChild({ cmd: "interrupt", reason });
    this.deps.sendRenderer({ type: "interrupt", epoch: this.epoch });
    const dropped = this._playbackEndAt - performance.now();
    this._playbackEndAt = performance.now();
    return dropped > 0 ? dropped / 1000 : 0;
  }

  _nextTaskIdentity() {
    const revision = ++this._taskSeq;
    return { taskId: `rt-${this.epoch}-${revision}`, revision };
  }

  _taskSnapshot() {
    const disp = this._activeDispatch;
    if (!disp || disp.stopped) return { status: "idle", taskId: null, revision: null };
    if (disp.resultStatus) {
      return { status: disp.resultStatus, taskId: disp.taskId, revision: disp.revision, instruction: disp.instruction.slice(0, 120) };
    }
    const active = this.deps.getActiveTask?.();
    const pendingConfirmation = !!this.deps.hasPendingConfirm?.();
    const rawPaused = this.deps.isTaskPaused?.() === true;
    const paused = !!(this.voicePaused || (rawPaused && !this._pauseForSpeech));
    return {
      status: pendingConfirmation ? "waiting_confirmation" : paused ? "paused" : active ? "running" : "finishing",
      taskId: disp.taskId,
      revision: disp.revision,
      instruction: disp.instruction.slice(0, 120),
      elapsedMs: Math.max(0, Date.now() - disp.startedAt),
      stepCount: Array.isArray(active?.executedActions) ? active.executedActions.length : 0,
      pendingConfirmation,
      paused,
    };
  }

  async _handleToolCall(name, args) {
    this.metrics.toolCalls.push(name);
    if (name === "query_task") {
      const snapshot = this._taskSnapshot();
      this.metrics.taskEvents.push({ type: "query", at: Date.now(), ...snapshot });
      if (this._pauseForSpeech && !this.voicePaused) {
        this._scheduleSpeechResume("query_task_readonly", Math.min(this.resumeGraceMs, 150));
      }
      return snapshot;
    }
    if (name === "report_reply") {
      const card = this.card;
      if (!this.active || !this.ready || this.stopping || this.voicePaused || !card?.heard ||
          args.id !== card.id || typeof args.reply !== "string" || !args.reply.trim()) {
        return { status: "ignored", message: "当前没有可用的语音回复，请核对确认卡。" };
      }
      card.heard = false;
      const handled = await this.deps.answerCard(card.id, args.reply.trim());
      return handled ? { status: "received", message: "已处理回答，等待实际操作结果。" }
        : { status: "ignored", message: "没有放行操作，请核对确认卡。" };
    }
    if (name === "dispatch_task") {
      if (this.deps.hasPendingConfirm?.()) {
        return { status: "ignored", message: this.card ? "请先核对当前确认卡，通过语音回答或按钮处理。" : "请先在电脑上处理当前确认提示，语音不能代为批准。" };
      }
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (task.length > 300) return { status: "ignored", message: "任务超过 300 字，请缩短后重新下达。未执行任何操作。" };
      if (!task) return { status: "ignored", message: "没有明确的任务目标，本次未派活。" };
      this.voicePaused = false;
      this._speechToolSeen = true;
      this._pauseForSpeech = false;
      clearTimeout(this._resumeTimer);
      clearTimeout(this._speechPauseTimer);
      this._clearConfirmTimers();
      this.deps.resumeActions?.("dispatch_new_task");
      this.deps.setStatus("已派活，执行中", task.slice(0, 30));
      this.deps.displayHeard?.(task, "user");
      const rec = this.isLive ? this.deps.launchTask(task, { liveDelegation: true }) : this.deps.launchTask(task);
      const identity = this._nextTaskIdentity();
      this._activeDispatch = { instruction: task, token: rec?.token || null, stopped: false, ...identity, startedAt: Date.now() };
      this.metrics.taskEvents.push({ type: "dispatched", at: Date.now(), ...identity, instruction: task.slice(0, 120) });
      this.deps.onChange?.();
      return {
        status: "accepted",
        taskId: identity.taskId,
        revision: identity.revision,
        message: this.voiceOut
          ? "后台已开始执行该任务（如旧任务仍在跑已先停止），完成后会通过独立事件告诉你真实结果。现在只需简短承接用户，不要提前编造结果。"
          : "后台已开始执行该任务（如旧任务仍在跑已先停止）。当前为纯控制静音模式，你无需开口说话，结果由客户端直接显示。",
      };
    }
    if (name === "stop_task") {
      const hadActive = !!this.deps.getActiveTask?.() || !!this.deps.hasPendingConfirm?.();
      const stopped = this._activeDispatch && !this._activeDispatch.stopped
        ? { taskId: this._activeDispatch.taskId, revision: this._activeDispatch.revision }
        : { taskId: null, revision: null };
      if (this._activeDispatch) this._activeDispatch.stopped = true;
      this.voicePaused = false;
      this._speechToolSeen = true;
      this._pauseForSpeech = false;
      clearTimeout(this._resumeTimer);
      clearTimeout(this._speechPauseTimer);
      this._clearConfirmTimers();
      this.deps.resumeActions?.("stop_task");
      this.deps.cancelTask?.("voice_stop");
      this.deps.releaseHeldInput?.();
      this.deps.setStatus("已停止", this.ready ? "后台任务已刹住，继续听你说" : "已停止");
      this.deps.onChange?.();
      this.metrics.taskEvents.push({ type: "stop_requested", at: Date.now(), ...stopped, hadActive });
      return {
        status: "stopped",
        hadActive,
        ...stopped,
        message: hadActive
          ? "后台正在执行的任务和待确认卡片已停止，未批准任何确认。" + (this.voiceOut ? "" : "当前为静音纯控制模式，无需开口说话。")
          : "后台当前没有正在执行的任务。" + (this.voiceOut ? "" : "当前为静音纯控制模式，无需开口说话。"),
      };
    }
    return { status: "error", message: "不支持的工具" };
  }

  _clearConfirmTimers() {
    for (const timer of this._confirmNotifyTimers.values()) clearTimeout(timer);
    this._confirmNotifyTimers.clear();
  }

  onConfirmClosed() {
    if (this.card) {
      this.card = null;
      this.deps.invalidateReply?.();
      this._sendToChild({ cmd: "confirm_card", id: null });
    }
    this._clearConfirmTimers();
  }

  // 协作模式立即提问，其他档位只提醒使用按钮。
  onConfirmShown(view, confirmId) {
    if (!this.active || !this.ready) return false;
    if (view?.voice && confirmId && this.deps.answerCard) {
      if (this.card?.id === confirmId) return false;
      this.card = { id: confirmId, heard: false, loud: 0 };
      this._sendToChild({ cmd: "confirm_card", id: confirmId });
      const prompt = this.voiceOut ? "请简短询问用户是否允许这次操作，并提示核对屏幕。" : "保持静音。";
      this._sendStandalone("语音确认 id=" + confirmId + "，操作：" + String(view.label).slice(0, 42) +
        "。尚未执行。" + prompt + "不要读出编号，仅转交用户接下来的原话，不得自行同意。", "confirm_gate");
      return true;
    }
    if (!this.voiceOut) {
      this.deps.setStatus("待你亲自确认", "操作未执行，请到屏幕确认框亲自点允许或拒绝");
      return true;
    }
    const key = String(confirmId || view?.id || "");
    if (key && this._notifiedConfirms.has(key)) return false;
    if (key) {
      this._notifiedConfirms.add(key);
      if (this._notifiedConfirms.size > 50) {
        const first = this._notifiedConfirms.values().next().value;
        this._notifiedConfirms.delete(first);
      }
    }
    const label = String(view?.label || view?.title || "当前操作").slice(0, 50);
    const content =
      `屏幕上有个「${label}」需要用户本人点选允许或拒绝，在用户点击前该操作没有执行。你没有任何批准权限。` +
      "请用一句 15 字以内的自然中文口语轻声提醒用户去点一下确认，不要念「安全门禁」「拦截」等技术词，也不要说已经替他点了允许。";
    const sendNow = () => {
      if (!this.active || !this.ready) return;
      if (typeof this.deps.hasPendingConfirm === "function" && !this.deps.hasPendingConfirm()) return;
      this.metrics.standaloneSent.push(content);
      this._sendStandalone(content, "confirm_gate");
    };
    if (this.confirmNotifyDelayMs > 0 && typeof this.deps.hasPendingConfirm === "function") {
      const timerKey = key || String(Date.now());
      if (this._confirmNotifyTimers.has(timerKey)) clearTimeout(this._confirmNotifyTimers.get(timerKey));
      const t = setTimeout(() => {
        this._confirmNotifyTimers.delete(timerKey);
        sendNow();
      }, this.confirmNotifyDelayMs);
      if (typeof t.unref === "function") t.unref();
      this._confirmNotifyTimers.set(timerKey, t);
      return true;
    }
    sendNow();
    return true;
  }

  // 任务结束回灌：只处理本次实时前台派出的当前任务，事实驱动，不写死成功话术
  onTaskResult(instruction, target, result, token) {
    if (!this.active || !this.ready || !result) return;
    const disp = this._activeDispatch;
    if (!disp) return;
    const sameTask = token ? token === disp.token : instruction === disp.instruction;
    if (!sameTask || disp.stopped) return;
    disp.resultStatus = result.cancelled ? "cancelled" : result.clarification ? "clarification" : result.ok ? "completed" : "failed";
    this.metrics.taskEvents.push({
      type: "result",
      at: Date.now(),
      taskId: disp.taskId,
      revision: disp.revision,
      status: disp.resultStatus,
    });
    this._clearConfirmTimers();

    if (result.cancelled) {
      if (!this.voiceOut) {
        this.deps.setStatus("任务已取消", instruction.slice(0, 30));
        return;
      }
      this._sendStandalone(
        `【后台任务已取消】任务「${instruction.slice(0, 60)}」在用户完成前被取消，未确认全部完成。请如实简短告知用户任务已停下。`,
        "task_cancelled",
      );
      return;
    }

    if (result.clarification) {
      if (this.voiceOut) this._sendStandalone(result.reason, "clarification");
      return;
    }
    if (result.ok) {
      this._reportSuccessResult(instruction, target, result).catch(() => {});
    } else {
      const reasonText = String(result.reason || "任务未完成").slice(0, 90);
      if (!this.voiceOut) {
        this.deps.setStatus("未完成", reasonText.slice(0, 30));
        return;
      }
      const content =
        `【后台任务未完成】任务「${instruction.slice(0, 60)}」结束但没有完成，真实原因是「${reasonText}」。` +
        "请用一句 15 到 20 字的口语如实告诉用户这个情况，不要说成已经完成。";
      this.metrics.standaloneSent.push(content);
      this._sendStandalone(content, "task_failed");
    }
  }

  async _reportSuccessResult(instruction, target, result) {
    const dispatch = this._activeDispatch;
    let summary = typeof result.message === "string" ? result.message.trim() : "";
    if (!summary) {
      try {
        summary = await this.summarizeScreen(instruction, target);
      } catch {}
    }
    if (!this.active || !this.ready || this._activeDispatch !== dispatch || dispatch?.stopped) return;
    if (!summary) {
      const doneSteps = result.stats?.executedSteps?.length || (Array.isArray(result.steps) ? result.steps.length : 0);
      summary = `引擎判断操作已结束，共执行了 ${doneSteps} 个操作步骤，具体屏幕文字请核对当前画面`;
    }
    if (!this.voiceOut) {
      this.deps.setStatus("任务已结束", summary.slice(0, 30));
      return;
    }
    const content =
      `【后台任务结束】用户任务「${instruction.slice(0, 60)}」的后台执行已结束，任务结果摘要：「${summary.slice(0, 200)}」。` +
      "请严格只依据这句摘要，用一句 15 到 20 字的中文口语告诉用户实际结果，不要添加摘要里没有的细节。";
    this.metrics.standaloneSent.push(content);
    this._sendStandalone(content, "task_result");
  }

  // 抓当前真实画面并用视觉模型低推理档提炼一句话事实摘要；摘要失败返回空串由调用方走事实兜底
  async summarizeScreen(instruction, target) {
    if (typeof this.deps.summarizeScreen === "function") return this.deps.summarizeScreen(instruction, target);
    const img = await this.deps.captureScreenImage(target);
    if (!img) return "";
    const ep = this.deps.resolvePolicyEndpoint();
    if (!ep || !ep.key) return "";
    const url = img.toDataURL ? img.toDataURL() : String(img);
    const r = await (this.deps.chatVision || chatVision)(ep, {
      system:
        "只根据这张屏幕截图里当前真实可见的文字和状态，用不超过 28 个字的中文口语概括与用户任务直接相关的结果事实。" +
        "直接说事实内容，不要客套话，不要写截图里没有的东西，不要复述任务指令。",
      content: [
        { type: "text", text: "用户任务：" + instruction },
        { type: "image_url", image_url: { url } },
      ],
      signal: AbortSignal.timeout(12000),
      maxTokens: 120,
      extraBody: ep.provider === "kimi" ? { reasoning_effort: "low", max_tokens: 120 } : { temperature: 0, max_tokens: 120 },
    });
    return String(r?.choices?.[0]?.message?.content || "").trim();
  }

  _sendStandalone(content, tag) {
    this._sendToChild({ cmd: "standalone", content, tag });
  }
}

function defaultForkChild(scriptPath) {
  return fork(scriptPath, [], {
    execPath: process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    serialization: "advanced",
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
}

module.exports = { RealtimeVoiceManager, REALTIME_PROFILE_ID };
