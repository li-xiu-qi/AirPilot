// 交互会话管理：把麦克风收音会话（MicSession）与执行槽（TaskSlot）解耦。
// 支持按住说话、语音视觉、全双工、纯文字与语音文字混合五种模式，统一处理预抢占、语境合并、确认超时与口令。
const { Gate, Voice, control } = require("./core");
const { MODES } = require("./modes");
const { ActionPauseGate } = require("./barge-in");

const ACK_ONLY_RE = /^(嗯+|啊+|哦+|欸|好的?|行|可以|对|是的|知道了)[。！!,.，、~]*$/;

function cancelErr(msg = "任务已取消", code = "CANCELLED") {
  const e = Error(msg);
  e.code = code;
  return e;
}

class DuplexSession {
  constructor(deps) {
    this.deps = deps; // { getConfig, engine, transcribe, confirmHooks: {show, hide}, onChange, onStatus, identifyTarget, focusTarget, test, watchIO }
    this.gate = new Gate();
    this.active = null;
    this.mic = false;
    this.hold = false;
    this.listenEpoch = 0;
    this.asrSeq = 0;
    this.asrCtrl = null;
    this.interruptedContext = null;
    this.sessionApproved = new Set();
    this.pendingConfirm = null;
    this.confirmSeq = 0;
    this.heard = "";
    this.heardRole = "user";
    this.heardTimer = null;
    this.resultText = "";
    this.resultTimer = null;
    this.status = "就绪";
    this.detail = "直接打字或点麦克风说话";
    this.panel = "";
    this.utteranceTarget = null;
    this.watchTimer = null;
    this.pauseGate = deps.pauseGate || new ActionPauseGate();
    this.pauseMaxMs = Number(deps.pauseMaxMs) > 0 ? Number(deps.pauseMaxMs) : 15000;
    this._pauseTimer = null;

    this.voice = new Voice(
      () => this.onSpeechStart(),
      (pcm) => this.onVoiceDone(pcm),
    );
  }

  modeCfg() {
    return MODES[this.deps.getConfig().mode] || MODES.voice_vision;
  }

  emit() {
    this.deps.onChange?.(this.snapshot());
  }

  setStatus(status, detail) {
    if (status != null) this.status = status;
    if (detail !== undefined) this.detail = detail;
    this.emit();
  }

  snapshot() {
    return {
      mic: this.mic,
      hold: this.hold,
      listenEpoch: this.listenEpoch,
      status: this.status,
      detail: this.detail,
      heard: this.heard,
      heardRole: this.heardRole,
      resultText: this.resultText,
      panel: this.panel,
      confirm: this.pendingConfirm ? this.pendingConfirm.view : null,
      busy: !!this.active,
      paused: this.pauseGate.isPaused(),
      instruction: this.active?.instruction || "",
    };
  }

  setPanel(panel) {
    this.panel = panel;
    this.emit();
  }

  displayHeard(t, role = "user") {
    clearTimeout(this.heardTimer);
    const cfg = this.deps.getConfig();
    this.heard = cfg.showTranscript !== false ? t : "";
    this.heardRole = role === "ai" ? "ai" : "user";
    if (this.heard) {
      this.heardTimer = setTimeout(() => {
        this.heard = "";
        this.emit();
      }, 16000);
    }
    this.emit();
  }

  displayResult(t) {
    clearTimeout(this.resultTimer);
    this.resultText = typeof t === "string" ? t.trim().slice(0, 1200) : "";
    if (this.resultText) {
      this.resultTimer = setTimeout(() => {
        this.resultText = "";
        this.emit();
      }, 15000);
    }
    this.emit();
  }

  // 启动持续监听或按住说话（不切走当前面板状态以外的窗口）
  startMic({ hold = false } = {}) {
    if (this.deps.getConfig().mode === "text") {
      // 纯文字模式下点麦克风改为打开键盘输入面板，不申请麦克风权限
      this.openInputPanel();
      return false;
    }
    if (this.panel === "settings") return false;
    this.deps.escapeRegister?.();
    this.listenEpoch++;
    this.mic = true;
    this.hold = hold;
    this.voice.reset();
    this.setStatus(hold ? "按住说话" : "正在听", hold ? "松开执行 · 移出取消" : "说完自动执行");
    return true;
  }

  toggleMic() {
    // 处于按住锁存收音时，再点一下等同于松开（发送已录语音），不丢弃
    if (this.mic && this.hold) return this.releaseHold();
    if (this.mic) {
      this.stopMic();
      return;
    }
    return this.startMic({ hold: false });
  }

  markListening() {
    if (this.mic && !this.hold) this.setStatus("正在听", "直接开口说话，再点麦克风结束");
    else if (this.mic && this.hold) this.setStatus("正在听", "松开执行 · 移出取消");
  }

  stopMic(reason = "已停止") {
    this.mic = false;
    this.hold = false;
    this.listenEpoch++;
    this.asrSeq++;
    this.asrCtrl?.abort();
    this.asrCtrl = null;
    this.voice.reset();
    this.interruptedContext = null;
    this.engineClearGrants();
    this.cancelTask("mic_off");
    this.displayHeard("");
    this.displayResult("");
    this.deps.escapeIdle?.(this.hasEscapeNeed());
    this.setStatus(reason, "当前窗口");
  }

  engineClearGrants() {
    this.deps.engine.clearSessionGrants?.();
  }

  hasEscapeNeed() {
    return !!(this.mic || this.active || this.pendingConfirm);
  }

  // 取消当前任务槽，但默认不动麦克风会话（全双工核心：取消旧任务不等于关麦）
  cancelTask(reason = "cancel") {
    this.gate.stop();
    this._clearPauseTimer();
    this.pauseGate.resume("cancel_task");
    try { this.deps.releaseHeldInput?.(); } catch {}
    clearInterval(this.watchTimer);
    this.watchTimer = null;
    if (this.pendingConfirm) {
      const pc = this.pendingConfirm;
      this.pendingConfirm = null;
      clearTimeout(pc.timer);
      this.invalidateReply();
      this.deps.confirmHooks?.hide?.();
      pc.reject(cancelErr("确认已取消"));
    }
    const had = !!this.active;
    if (this.active) this.active = null;
    this.deps.escapeIdle?.(this.hasEscapeNeed());
    this.emit();
    return had;
  }

  // 起声回调：由能量 Voice 起声触发；有活动任务/确认卡时先暂停动作而非取消任务
  onSpeechStart() {
    const mc = this.modeCfg();
    if (!this.mic) return;
    this.spokenCard = this.pendingConfirm?.id || null;
    this.interruptReply();
    this.utteranceTarget = this.deps.identifyTarget?.() || null;
    if (this.hold) {
      this.setStatus("松开发送 · 移出取消", "当前窗口");
      return;
    }
    this.pauseTask("speech_barge_in", { stopPlayback: true });
    if (this.mic && !this.active) this.setStatus("正在听", mc.fullDuplex ? "说完自动执行 · 可随时插话" : "说完自动执行");
  }

  // VAD 或能量起声共用的疑似插话入口：停播 + 暂停后台后续动作 + 释放按住的键鼠，保留任务与确认门禁
  pauseTask(reason = "speech_barge_in", { stopPlayback = true, autoCancel = true } = {}) {
    const now = Date.now();
    if (stopPlayback && now - (this._lastStopPlayAt || 0) > 400) {
      this._lastStopPlayAt = now;
      this.deps.stopPlayback?.();
    }
    const hasWork = !!this.active || !!this.pendingConfirm;
    if (!hasWork) return false;
    this.pauseGate.pause(reason);
    try { this.deps.releaseHeldInput?.(); } catch {}
    if (autoCancel) this._armPauseTimer();
    else this._clearPauseTimer();
    if (this.active) this.setStatus("已暂停操作", "正在听：继续说话可改口或恢复，说「取消」停止");
    return true;
  }

  onSpeechBargeIn(ev = {}) {
    if (!this.mic || this.hold) return false;
    this.interruptReply();
    return this.pauseTask(ev.source || "vad_barge_in", { stopPlayback: true });
  }

  resumeTask(reason = "resume") {
    this._clearPauseTimer();
    const was = this.pauseGate.resume(reason);
    if (was) {
      if (this.active) this.setStatus("继续执行", this.active.instruction.slice(0, 30));
      else if (this.mic) this.setStatus("正在听", "说完自动执行");
      else this.setStatus("已恢复", "");
    }
    return was;
  }

  _armPauseTimer() {
    this._clearPauseTimer();
    this._pauseTimer = setTimeout(() => {
      this._pauseTimer = null;
      if (!this.pauseGate.isPaused()) return;
      this.cancelTask("pause_timeout");
      this.setStatus("暂停超时已停止", this.mic ? "持续监听，可重新下达指令" : "已停止");
    }, this.pauseMaxMs);
    this._pauseTimer.unref?.();
  }

  _clearPauseTimer() {
    clearTimeout(this._pauseTimer);
    this._pauseTimer = null;
  }

  onVoiceDone(pcm) {
    if (!this.mic) return;
    if (!pcm) {
      this.setStatus("语音过长，请分段", "仍在监听");
      return;
    }
    const target = this.utteranceTarget || this.deps.identifyTarget?.() || null;
    this.handleUtterance(pcm, target, this.spokenCard);
  }

  releaseHold() {
    if (!this.mic) return null;
    const pcm = this.voice.release();
    if (!pcm) {
      this.stopMic("没有听清，请按住再说");
      return null;
    }
    // 按住说话松开即关麦执行
    this.mic = false;
    this.hold = false;
    this.listenEpoch++;
    this.voice.reset();
    this.setStatus("已关麦，正在转写…", "");
    this.handleUtterance(pcm, this.utteranceTarget || this.deps.identifyTarget?.(), this.spokenCard);
    return pcm;
  }

  pushAudio(buf, epoch) {
    if (!this.mic || epoch !== this.listenEpoch) return;
    this.voice.push(buf, this.hold);
  }

  handleControlText(t, fallbackTarget) {
    const intent = control(t);
    if (!intent) return false;
    if (intent === "end") {
      this.stopMic();
      return true;
    }
    if (intent === "cancel") {
      this.deps.stopPlayback?.();
      this.interruptedContext = null;
      this.cancelTask("voice_cancel");
      this.setStatus("已取消任务", this.mic ? "持续监听" : "已停止");
      return true;
    }
    if (intent === "pause") {
      this.pauseTask("voice_pause", { stopPlayback: true });
      if (this.active) this.setStatus("已暂停", this.mic ? "说「继续」恢复，或说新任务" : "已暂停");
      else this.setStatus("当前没有正在执行的任务", this.mic ? "持续监听" : "");
      return true;
    }
    if (intent === "resume") {
      if (this.resumeTask("voice_resume")) return true;
      if (this.active) this.setStatus("任务正在执行中", this.active.instruction.slice(0, 30));
      else this.setStatus("没有待恢复的任务", this.mic ? "直接说新任务即可" : "");
      return true;
    }
    return false;
  }

  buildMergedContext(nextInstruction) {
    const mc = this.modeCfg();
    if (!mc.mergeContext) return null;
    const pieces = [];
    let doneActions = [];
    if (this.interruptedContext) {
      pieces.push(this.interruptedContext.instruction);
      doneActions = doneActions.concat(this.interruptedContext.doneActions || []);
    }
    if (this.active) {
      pieces.push(this.active.instruction);
      doneActions = doneActions.concat(this.active.executedActions.map((r) => r.action));
    }
    // 若旧任务和新指令文本基本相同且无已完成动作，不必强加打断说明
    if (!pieces.length || (pieces.length === 1 && pieces[0] === nextInstruction && !doneActions.length)) return null;
    return {
      instruction: pieces.join("；随后改口/补充为："),
      doneActions: dedupActions(doneActions),
    };
  }

  interruptReply() {
    if (!this.pendingConfirm?.view.voice) return;
    this.asrSeq++;
    this.asrCtrl?.abort();
    this.invalidateReply();
  }

  invalidateReply() {
    this.replyController?.abort();
    this.replyController = null;
  }

  async answerCard(id, text) {
    const pc = this.pendingConfirm;
    if (!pc?.view.voice || pc.id !== id || !text || text.length > 160 || !this.deps.judgeReply) return false;
    this.invalidateReply();
    const ac = new AbortController();
    this.replyController = ac;
    let decision;
    try {
      decision = await this.deps.judgeReply(pc.operation, text, ac.signal);
    } catch {
      decision = "unknown";
    }
    if (ac.signal.aborted || this.pendingConfirm !== pc || performance.now() >= pc.deadline ||
        pc.token?.signal.aborted || pc.signal?.aborted || !this.active || pc.token !== this.active.token ||
        this.deps.getConfig().approval !== "low_risk") return false;
    if (decision !== "allow" && decision !== "deny") {
      this.setStatus("未确认", "请明确回答或使用按钮");
      return false;
    }
    return this.resolveConfirm(id, decision === "allow");
  }

  async handleUtterance(pcm, target, card = this.pendingConfirm?.id) {
    const cfg = this.deps.getConfig();
    // 让上一次未完成的转写失效，避免先说慢回的字覆盖后说的新指令
    this.asrCtrl?.abort();
    const ac = new AbortController();
    this.asrCtrl = ac;
    const seq = ++this.asrSeq;
    const signal = ac.signal;
    try {
      this.setStatus("正在转写…", "语音服务");
      const text = (await this.deps.transcribe(pcm, signal)).trim();
      if (seq !== this.asrSeq) return { cancelled: true, reason: "转写已被更新的输入取代" };
      if (text) this.displayHeard(text);
      else this.displayHeard("");
      if (!text) {
        if (this.pauseGate.isPaused()) {
          this.resumeTask("empty_transcript");
          this.setStatus(this.active ? "未听清，已继续任务" : "未听清，请再说一次", this.mic ? "持续监听" : "");
        } else {
          this.setStatus(this.active ? "未听清，旧任务继续执行" : "未听清，请再说一次", this.mic ? "持续监听" : "");
        }
        return { ok: false, reason: "空转写" };
      }
      if (this.handleControlText(text, target)) return { ok: true, control: true };
      if (card && cfg.approval === "low_risk") {
        const ok = await this.answerCard(card, text);
        if (seq === this.asrSeq && (ok || this.pendingConfirm?.id === card) && this.pauseGate.isPaused()) this.resumeTask("voice_reply");
        return { ok, control: true };
      }
      if (this.pauseGate.isPaused() && this.active && ACK_ONLY_RE.test(text)) {
        this.resumeTask("ack_resume");
        return { ok: true, resumed: true };
      }
      const context = this.buildMergedContext(text);
      return this.launchTask(text, target, { interruptedContext: context });
    } catch (e) {
      if (ac.signal.aborted || seq !== this.asrSeq) return { cancelled: true, reason: "转写已取消" };
      if (this.pauseGate.isPaused()) this.resumeTask("transcribe_error");
      this.setStatus("转写失败", e.message?.slice(0, 80) || "语音服务异常");
      return { ok: false, reason: e.message };
    }
  }

  async submitText(text, target = null) {
    const clean = String(text || "").trim();
    if (clean.length > 400) {
      this.setStatus("指令过长", "请缩短至 400 字以内");
      return { ok: false, reason: "指令过长" };
    }
    if (!clean) return null;
    // 文字后到：作废尚未返回的旧语音转写与旧任务
    this.asrSeq++;
    this.asrCtrl?.abort();
    this.asrCtrl = null;
    this.setPanel("");
    if (this.handleControlText(clean, target)) return { ok: true, control: true };
    const context = this.buildMergedContext(clean);
    this.displayHeard(clean);
    return this.launchTask(clean, target || this.deps.identifyTarget?.(), { interruptedContext: context });
  }

  openInputPanel() {
    this.commandTarget = this.deps.identifyTarget?.() || null;
    this.setPanel("input");
    this.setStatus("输入指令", "当前窗口");
  }

  // 启动新任务（取消旧任务但保留持续开麦）
  launchTask(instruction, target, { interruptedContext = null, liveDelegation = false } = {}) {
    this.cancelTask("superseded");
    if (!this.mic) this.interruptedContext = null;
    else this.interruptedContext = interruptedContext;
    const token = this.gate.begin();
    token.target = target;
    const taskRecord = { token, instruction, executedActions: [], startedAt: Date.now() };
    this.active = taskRecord;
    this.displayResult("");
    this.deps.escapeRegister?.();
    this.deps.panelClosedForTask?.();
    this.setStatus("正在理解任务…", target?.label || "当前窗口");
    this.startWatch(taskRecord);

    const runPromise = this.deps.engine
      .runTask({
        instruction,
        target,
        gateToken: token,
        pauseGate: this.pauseGate,
        context: liveDelegation ? { liveDelegation, interruptedContext } : interruptedContext ? { interruptedContext } : null,
        saveStepImages: this.deps.getConfig().recordTrajectories === true,
        onEvent: (ev) => {
          if (this.active?.token !== token) return;
          if (ev.type === "action_done") taskRecord.executedActions.push({ action: ev.action, changed: ev.changed });
          if (ev.type === "confirm_request") this.setStatus("请核对操作", ev.label || "");
        },
      })
      .then((result) => {
        // 旧任务迟到返回：绝不覆盖新任务状态或清掉新确认卡
        if (this.active?.token !== token) return result;
        this.active = null;
        this._clearPauseTimer();
        this.pauseGate.resume("task_end");
        clearInterval(this.watchTimer);
        this.watchTimer = null;
        try { this.deps.releaseHeldInput?.(); } catch {}
        this.interruptedContext = null;
        this.deps.escapeIdle?.(this.hasEscapeNeed());
        if (this.pendingConfirm) {
          this.cancelPendingOnly();
        }
        if (result.cancelled) {
          this.setStatus("已取消任务", this.mic ? "持续监听" : "已停止");
        } else if (!result.ok) {
          // 失败/暂停时胶囊显示短分类词，副详情保留完整人话原因，不被「持续监听中」覆盖
          this.setStatus(result.shortReason || "未完成", result.reason || "任务未完成");
        } else {
          if (result.message) this.displayResult(result.message);
          this.setStatus(result.reason || "已完成", "结果 · " + (target?.label || "当前窗口"));
          if (this.mic) {
            this.detail = this.modeCfg().fullDuplex ? "持续监听中 · 可随时插话" : "点击麦克风继续";
            this.emit();
          }
        }
        this.deps.onTaskResult?.(instruction, token.target, result, token);
        return result;
      })
      .catch((e) => {
        if (this.active?.token !== token) return { cancelled: true };
        this.active = null;
        this._clearPauseTimer();
        this.pauseGate.resume("task_error");
        this.deps.escapeIdle?.(this.hasEscapeNeed());
        if (e.code !== "CANCELLED" && e.code !== "ABORTED") this.setStatus("已停止", e.message?.slice(0, 100) || "请重新发令");
        return { ok: false, reason: e.message };
      });
    taskRecord.promise = runPromise;
    return runPromise;
  }

  // 引擎调用的确认卡接口，返回 Promise<boolean>；signal（让权中断信号）中止时立即收起确认卡
  confirmAction({ action, label, sensitive, image, signal }, token) {
    this.cancelPendingOnly();
    const id = require("node:crypto").randomUUID();
    const t = token || this.active?.token;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelErr("确认已取消", "ABORTED"));
        return;
      }
      const view = this.deps.formatConfirmView
        ? this.deps.formatConfirmView(action, label, sensitive, image)
        : {
            action,
            label: label || action.action,
            sensitive: !!sensitive,
            image: action.action === "click" && image?.toDataURL ? image.toDataURL() : null,
            x: action.x,
            y: action.y,
          };
      view.id = id;
      view.voice = this.deps.getConfig().approval === "low_risk" && !!this.deps.judgeReply;
      const onAbort = () => {
        if (this.pendingConfirm?.id !== id) return;
        this.pendingConfirm = null;
        clearTimeout(pc.timer);
        signal?.removeEventListener("abort", onAbort);
        this.invalidateReply();
        this.deps.confirmHooks?.hide?.();
        pc.reject(cancelErr("确认已取消", "ABORTED"));
        this.emit();
      };
      const pc = {
        id,
        operation: { action: action.action, key: action.key, label: String(label || "").slice(0, 100) },
        view,
        token: this.active?.token || t || null,
        signal,
        onAbort,
        resolve: (v) => { signal?.removeEventListener("abort", onAbort); resolve(v); },
        reject: (e) => { signal?.removeEventListener("abort", onAbort); reject(e); },
        deadline: performance.now() + 20000,
        timer: setTimeout(() => {
          if (this.pendingConfirm?.id !== id) return;
          this.pendingConfirm = null;
          signal?.removeEventListener("abort", onAbort);
          this.invalidateReply();
          this.deps.confirmHooks?.hide?.();
          this.setStatus("确认超时", this.mic ? "仍在监听" : "确认超时，已停止");
          pc.reject(cancelErr("确认超时，已停止", "CONFIRM_TIMEOUT"));
        }, 20000),
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pendingConfirm = pc;
      this.deps.confirmHooks?.show?.(view);
      this.emit();
    });
  }

  cancelPendingOnly() {
    if (!this.pendingConfirm) return;
    const pc = this.pendingConfirm;
    this.pendingConfirm = null;
    clearTimeout(pc.timer);
    this.invalidateReply();
    this.deps.confirmHooks?.hide?.();
    pc.reject(cancelErr("确认已取消"));
  }

  resolveConfirm(id, allow) {
    const pc = this.pendingConfirm;
    if (!pc || pc.id !== id) return false;
    this.pendingConfirm = null;
    clearTimeout(pc.timer);
    this.invalidateReply();
    this.deps.confirmHooks?.hide?.();
    // 任务已过期或已切新任务时，拒绝旧允许（迟点 allow 绝不落地）
    const taskAlive = !!pc.token && !pc.token.signal.aborted && (!this.active || this.active.token === pc.token);
    if (allow && (performance.now() > pc.deadline || !taskAlive)) {
      if (performance.now() > pc.deadline) pc.reject(cancelErr("确认超时，已停止", "CONFIRM_TIMEOUT"));
      else pc.resolve(false);
    } else {
      if (allow && taskAlive) this.setStatus("执行中", this.active?.instruction?.slice(0, 30) || "");
      pc.resolve(!!allow);
    }
    this.emit();
    return true;
  }

  startWatch(taskRecord) {
    clearInterval(this.watchTimer);
    const w = this.deps.watchIO;
    if (!w || this.deps.test) return;
    let origin = w.pointer?.();
    this.watchTimer = setInterval(() => {
      if (this.active !== taskRecord) return;
      // 用户正在 AirPilot 浮窗输入框打字改令时，不把浮窗焦点/击键误判为外部手动接管
      if (this.deps.isSelfFocused?.()) return;
      const t = taskRecord.token.target;
      if (taskRecord.token.switchingApp) return;
      const curHwnd = w.active ? w.active() : null;
      const activeOk = !t || !w.active
        ? true
        : (typeof w.isAllowedActive === "function" ? !!w.isAllowedActive(t, curHwnd) : curHwnd === t.h);
      if (!activeOk) {
        const posNow = w.pointer?.();
        const synth = typeof w.syntheticActive === "function" && w.syntheticActive();
        const userMoved = !synth && origin && posNow && Math.hypot(origin.x - posNow.x, origin.y - posNow.y) > 15;
        const userBusy = !synth && !!(w.busy && w.busy());
        if (!taskRecord.token.boundApp && !userMoved && !userBusy && curHwnd && typeof w.identify === "function") {
          let nextTarget = null;
          try { nextTarget = w.identify(curHwnd); } catch {}
          if (nextTarget && nextTarget.h) {
            Object.assign(t, nextTarget);
            if (posNow) origin = { ...posNow };
            this.detail = nextTarget.label || nextTarget.title || this.detail;
            this.emit();
            return;
          }
        }
        this.interruptedContext = null;
        const instruction = taskRecord.instruction;
        this.cancelTask("manual_window");
        this.setStatus("窗口已切走", "窗口切走了，继续吗？");
        this.deps.onWindowSwitch?.(instruction, t);
        return;
      }
      if (this.pendingConfirm) return;
      const pos = w.pointer?.();
      // AirPilot 自身正在合成拖拽或刚完成合成位移时，不把自身光标移动误判为用户抢鼠标；同时把漂移基准刷新到最新光标位置
      if (typeof w.syntheticActive === "function" && w.syntheticActive()) {
        if (pos) origin = { ...pos };
        return;
      }
      const cfg = this.deps.getConfig();
      if (
        (cfg.takeMouse === true && origin && pos && Math.hypot(origin.x - pos.x, origin.y - pos.y) > 15) ||
        (w.busy && w.busy())
      ) {
        this.cancelTask("manual_input");
        this.setStatus("手动暂停", "你正在操作键鼠，已暂停");
        this.deps.onTaskResult?.(taskRecord.instruction, t, {
          ok: false,
          failureKind: "user_input",
          shortReason: "手动暂停",
          reason: "你正在操作键鼠，已暂停",
          steps: taskRecord.executedActions.map((r) => r.action),
        });
      }
    }, 40);
  }
}

function dedupActions(list) {
  const seen = new Set();
  const out = [];
  for (const a of list) {
    const k = JSON.stringify(a);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(a);
    }
  }
  return out;
}

module.exports = { DuplexSession };
