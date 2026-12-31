const $ = (id) => document.getElementById(id),
  send = window.air.send;
let current = {},
  stream,
  context,
  epoch = -1,
  node;
let draftProfiles = {},
  draftKeys = {}, // 只有用户在本次表单里改过的密钥才放进这里发给主进程
  currentProfileId = "",
  settingsView = "main";

// 实时语音前台专用的采音与扬声器播放状态（与上方传统 ASR 采音互不混用）
const rtPlayer = window.RtPlayer?.RtPlayer ? new window.RtPlayer.RtPlayer() : null;
let rtMic = { stream: null, context: null, node: null, epoch: -1 };

function stopRtCapture() {
  if (rtMic.stream) rtMic.stream.getTracks().forEach((t) => t.stop());
  rtMic.stream = null;
  rtMic.node?.disconnect();
  rtMic.node = null;
  if (rtMic.context) {
    try {
      rtMic.context.close();
    } catch {}
  }
  rtMic.context = null;
  rtMic.epoch = -1;
}

async function startRtCapture(s) {
  stopRtCapture();
  rtPlayer?.close();
  const myEpoch = s.rtEpoch;
  rtMic.epoch = myEpoch;
  try {
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        ...(s.cfg.device ? { deviceId: { exact: s.cfg.device } } : {}),
      },
    });
    if (!current.rtCapture || current.rtEpoch !== myEpoch) {
      micStream.getTracks().forEach((t) => t.stop());
      return;
    }
    rtMic.stream = micStream;
    const ctx = new AudioContext({ sampleRate: 16000 });
    rtMic.context = ctx;
    await ctx.audioWorklet.addModule("audio.js");
    await ctx.resume();
    if (!current.rtCapture || current.rtEpoch !== myEpoch) {
      ctx.close().catch(() => {});
      micStream.getTracks().forEach((t) => t.stop());
      return;
    }
    const node = new AudioWorkletNode(ctx, "pcm");
    rtMic.node = node;
    let pending = new Uint8Array(0);
    node.port.onmessage = (e) => {
      if (!current.rtCapture || current.rtEpoch !== myEpoch) return;
      const next = new Uint8Array(e.data);
      const merged = new Uint8Array(pending.length + next.length);
      merged.set(pending, 0);
      merged.set(next, pending.length);
      pending = merged;
      while (pending.length >= 3200) {
        const chunk = pending.slice(0, 3200);
        pending = pending.slice(3200);
        send("rtAudio", chunk.buffer);
      }
    };
    ctx.createMediaStreamSource(micStream).connect(node);
    node.connect(ctx.destination);
    // 同时预热扬声器播放上下文，确保用户点击授权手势内解锁出声
    rtPlayer?.ensureContext();
  } catch {
    if (rtMic.epoch === myEpoch) {
      stopRtCapture();
      send("end");
    }
  }
}

function syncRtCapture(s) {
  if (s.rtCapture) {
    if (rtMic.epoch !== s.rtEpoch) startRtCapture(s);
  } else if (rtMic.epoch !== -1 || rtPlayer?.ctx) {
    stopRtCapture();
    rtPlayer?.close();
  }
}

const RT_UI_DEFAULTS = {
  minicpm_local: { url: "ws://127.0.0.1:19095/backend", model: "MiniCPM-o-5_5" },
  modelbest: { url: "wss://api.modelbest.cn/v1/realtime", model: "minicpm-o5-realtime", keyHint: "面壁开放平台 API 密钥" },
  qwen_realtime: { url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", model: "qwen3.8-omni-flash-realtime", keyHint: "阿里云百炼 DashScope API 密钥" },
  stepfun_realtime: { url: "wss://api.stepfun.com/v1/realtime", model: "stepaudio-3-realtime", keyHint: "阶跃星辰 StepFun API 密钥" },
  gpt_live: { url: "wss://api.openai.com/v1/live/sessions", model: "gpt-live-1.2", keyHint: "OpenAI API Key" },
  openai_realtime: { url: "wss://api.openai.com/v1/realtime", model: "gpt-4o-realtime-preview", keyHint: "API 密钥（本机 ws:// 可留空）" },
};

let replacingRtKey = false;
function updateRtFields(resetPreset = false) {
  const isRt = $("voiceFront").value === "realtime";
  const prov = $("rtProvider")?.value || "modelbest";
  const preset = RT_UI_DEFAULTS[prov] || RT_UI_DEFAULTS.modelbest;
  const showCustom = isRt && prov !== "modelbest";
  if ($("asrBindItem")) $("asrBindItem").hidden = isRt;
  if ($("rtProviderRow")) $("rtProviderRow").hidden = !isRt;
  if ($("rtUrlRow")) $("rtUrlRow").hidden = !showCustom;
  if ($("rtModelRow")) $("rtModelRow").hidden = !showCustom || prov === "minicpm_local";
  $("rtKeyRow").hidden = !isRt || prov === "minicpm_local";
  $("rtVoiceOutRow").hidden = !isRt;
  $("liveHint").hidden = !isRt || prov !== "gpt_live";
  $("rtHint").hidden = !isRt || prov === "minicpm_local";
  $("localRtHint").hidden = !isRt || prov !== "minicpm_local";
  if (resetPreset && $("rtUrlInput") && $("rtModelInput")) {
    $("rtKeyInput").value = "";
    $("rtUrlInput").value = preset.url;
    $("rtModelInput").value = preset.model;
  }
  const saved = current.cfg?.profiles?.["realtime-o5"];
  const input = $("rtKeyInput");
  const same = saved?.provider === prov && saved.url === $("rtUrlInput").value.trim();
  const source = same && current.cfg?.profileKeySources?.["realtime-o5"];
  if (!source || resetPreset) replacingRtKey = false;
  const showStatus = !!source && !replacingRtKey;
  $("rtKeyStatus").hidden = !showStatus;
  $("rtKeyStatus").textContent = showStatus ? "••••••••　" + (source === "env" ? "来自环境变量" : "已配置") : "";
  input.hidden = showStatus;
  input.placeholder = source ? "输入新密钥，留空保留原密钥" : preset.keyHint;
  $("changeRtKey").hidden = !source;
  $("changeRtKey").textContent = replacingRtKey ? "取消" : "更换密钥";
}

// 内部角色 id 不变（供保存与评测兼容），界面一律用短中文标签
const ROLE_DEFS = [
  ["asr", "语音识别", "asr"],
  ["policy", "视觉模型", "vision"],
];

const MODE_TEXT = {
  push_to_talk: "按住说话",
  voice_vision: "持续听 · 说一句换一句",
  full_duplex: "持续听 · 随时插话改口",
  text: "只用键盘输入",
  hybrid: "边听边打字",
};

function localRoleActivity(cfg, role) {
  if (role === "asr") return cfg.mode === "text" ? ["off", "未用"] : ["on", "使用中"];
  if (role === "policy") return ["on", "使用中"];
  return ["off", "未用"];
}

async function listen(s) {
  epoch = s.listenEpoch;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  node?.disconnect();
  node = null;
  if (context) {
    try {
      await context.close();
    } catch {}
  }
  context = null;
  if (!s.mic || epoch !== s.listenEpoch) return;
  try {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        ...(s.cfg.device ? { deviceId: { exact: s.cfg.device } } : {}),
      },
    });
    if (epoch !== s.listenEpoch) {
      mic.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = mic;
    mic.getAudioTracks()[0].onended = () => send("micError", s.listenEpoch);
    const ctx = (context = new AudioContext({ sampleRate: 16000 }));
    await ctx.audioWorklet.addModule("audio.js");
    await ctx.resume();
    if (epoch !== s.listenEpoch) return;
    node = new AudioWorkletNode(ctx, "pcm");
    node.port.onmessage = (e) => send("audio", { id: s.listenEpoch, buf: e.data });
    ctx.createMediaStreamSource(mic).connect(node);
    node.connect(ctx.destination);
    send("listening", epoch);
  } catch {
    send("micError", s.listenEpoch);
  }
}

function tab(id) {
  document.querySelectorAll("#cfgMain .tab").forEach((el) => (el.hidden = el.id !== id));
  document.querySelectorAll("nav button").forEach((el) => el.classList.toggle("active", el.dataset.tab === id));
}

function fillSelect(sel, entries, value) {
  sel.replaceChildren(...entries.map(([v, label]) => new Option(label, v)));
  if (value !== undefined) sel.value = value;
}

function populateMeta(modes) {
  const mEntries = Object.keys(MODE_TEXT)
    .filter((id) => modes?.[id])
    .map((id) => [id, MODE_TEXT[id]]);
  if (!$("mode").options.length && mEntries.length) fillSelect($("mode"), mEntries);
}

// 下拉只显示「来源 · 短名」，不带括号解释或推荐后缀
function shortProfileLabel(p) {
  if (!p) return "";
  if (p.id === "local-asr") return "本地 · Qwen3-ASR";
  if (p.id === "deepseek") return "云端 · DeepSeek";
  if (p.id === "qwen4-local") return "本地 · Qwen4";
  if (p.id === "kimi") return "云端 · Kimi";
  if (p.id === "local-vision") {
    const m = String(p.model || "").match(/Qwen3[\w.-]*/i);
    return m ? "本地 · " + m[0].replace(/-Instruct.*$/i, "") : "本地 · 视觉服务";
  }
  const label = String(p.label || p.model || p.id).trim();
  return label.slice(0, 14);
}

function hasSavedKey(id, cfg = current.cfg) {
  const before = cfg?.profiles?.[id];
  const after = draftProfiles[id];
  return !!(cfg?.profileHasKey?.[id] && before && after && before.url === after.url &&
    before.provider === after.provider && before.kind === after.kind);
}

function updateKeyWarnings() {
  const hasKey = (id) => !!(hasSavedKey(id) || draftKeys[id]);
  const needKey = (id) => {
    const p = draftProfiles[id];
    return !!p && (p.provider === "kimi" || !!p.apiKeyEnv) && !hasKey(id);
  };
  $("asrKeyWarn").hidden = !needKey($("bindAsr").value);
  $("policyKeyWarn").hidden = !needKey($("bindPolicy").value);
}

function currentFormModeStrategy() {
  return {
    mode: $("mode").value,
    roles: Object.fromEntries(ROLE_DEFS.map(([k]) => [k, $("role_" + k)?.value || ""])),
  };
}

function renderRoleMatrix() {
  const c = currentFormModeStrategy();
  const box = $("roleMatrix");
  box.replaceChildren(
    ...ROLE_DEFS.map(([k, label]) => {
      const div = document.createElement("div");
      div.className = "mrow";
      const [st, txt] = localRoleActivity(c, k);
      const name = document.createElement("div");
      name.textContent = label;
      const em = document.createElement("em");
      em.className = "tag " + st;
      em.textContent = txt;
      div.append(name, em);
      return div;
    }),
  );
}

// 首屏两行绑定下拉 ↔ 内部角色下拉保持同步
function syncMainBindings() {
  const profiles = Object.keys(draftProfiles).length ? draftProfiles : current.cfg?.profiles || {};
  const build = (sel, kind, roleSel) => {
    const prev = sel.value || roleSel?.value;
    const opts = Object.values(profiles)
      .filter((p) => p.kind === kind)
      .map((p) => [p.id, shortProfileLabel(p)]);
    fillSelect(sel, opts, opts.some(([v]) => v === prev) ? prev : opts[0]?.[0]);
    if (roleSel && opts.some(([v]) => v === sel.value)) roleSel.value = sel.value;
  };
  if ($("role_asr")) build($("bindAsr"), "asr", $("role_asr"));
  else {
    const prev = $("bindAsr").value;
    fillSelect(
      $("bindAsr"),
      Object.values(profiles).filter((p) => p.kind === "asr").map((p) => [p.id, shortProfileLabel(p)]),
      prev,
    );
  }
  if ($("role_policy")) build($("bindPolicy"), "vision", $("role_policy"));
  else {
    const prev = $("bindPolicy").value;
    fillSelect(
      $("bindPolicy"),
      Object.values(profiles).filter((p) => p.kind === "vision").map((p) => [p.id, shortProfileLabel(p)]),
      prev,
    );
  }
  updateKeyWarnings();
}

function buildRoleSelectors(roles, profiles) {
  const container = $("roleRows");
  container.replaceChildren(
    ...ROLE_DEFS.map(([role, label, kind]) => {
      const wrap = document.createElement("div");
      wrap.className = "roleRow";
      const row = document.createElement("div");
      row.className = "roleLine";
      const name = document.createElement("span");
      name.textContent = label;
      const sel = document.createElement("select");
      sel.id = "role_" + role;
      sel.setAttribute("aria-label", label);
      const opts = Object.values(profiles)
        .filter((p) => p.kind === kind)
        .map((p) => [p.id, shortProfileLabel(p)]);
      for (const [v, t] of opts) sel.add(new Option(t, v));
      const desired = roles[role] || "";
      if (opts.some(([v]) => v === desired)) sel.value = desired;
      sel.onchange = () => {
        if (role === "asr" || role === "policy") syncMainBindings();
        renderRoleMatrix();
      };
      row.append(name, sel);
      wrap.append(row);
      return wrap;
    }),
  );
  syncMainBindings();
  renderRoleMatrix();
}

function switchVisionFields() {
  const isKimi = $("provider").value === "kimi" && $("p_kind").value === "vision";
  $("customFields").hidden = isKimi;
  $("profileView").querySelector(".boxDetails").hidden = $("p_kind").value === "asr";
}

function saveProfileFormToDraft() {
  if (!currentProfileId || !draftProfiles[currentProfileId]) return;
  const prev = draftProfiles[currentProfileId];
  const kind = $("p_kind").value === "asr" ? "asr" : "vision";
  const provider = kind === "asr" ? "custom" : $("provider").value === "kimi" ? "kimi" : "custom";
  draftProfiles[currentProfileId] = {
    ...prev,
    id: currentProfileId,
    label: $("p_label").value.trim() || currentProfileId,
    kind,
    provider,
    url: provider === "kimi" ? "https://api.moonshot.cn/v1" : $("p_url").value.trim(),
    model: $("p_model").value.trim(),
    protocol: $("p_protocol").value,
    coordinateSpace: $("p_coordinateSpace").value,
    timeoutMs: Number($("p_timeoutMs").value) || 30000,
    maxTokens: Number($("p_maxTokens").value) || (provider === "kimi" ? 4096 : 512),
  };
}

function loadProfileForm(id, cfg) {
  saveProfileFormToDraft();
  currentProfileId = id;
  const p = draftProfiles[id];
  if (!p) return;
  $("profileList").value = id;
  $("p_label").value = p.label || id;
  $("p_kind").value = p.kind || "vision";
  $("provider").value = p.provider === "kimi" ? "kimi" : "custom";
  $("p_url").value = p.url || "";
  $("p_model").value = p.model || "";
  $("p_protocol").value = p.protocol || "auto";
  $("p_coordinateSpace").value = p.coordinateSpace || "unit";
  $("p_timeoutMs").value = p.timeoutMs || 30000;
  $("p_maxTokens").value = p.maxTokens || (p.provider === "kimi" ? 4096 : 512);
  $("p_key").value = draftKeys[id] || "";
  $("p_key").placeholder = hasSavedKey(id, cfg) ? "已保存" : "可留空";
  $("checkResults").replaceChildren();
  switchVisionFields();
}

function rebuildProfileList(cfg, keepId) {
  const sel = $("profileList");
  const ids = Object.keys(draftProfiles).filter((id) => draftProfiles[id]?.kind !== "realtime");
  sel.replaceChildren(...ids.map((id) => new Option(draftProfiles[id].label + " · " + (draftProfiles[id].model || "未填模型"), id)));
  const target = ids.includes(keepId) ? keepId : ids[0];
  currentProfileId = "";
  if (target) loadProfileForm(target, cfg);
}

async function fill(c, full) {
  populateMeta(full.modes);
  $("mode").value = c.mode;
  $("approval").value = c.approval;
  $("maxSteps").value = c.maxSteps;
  $("maxBatchActions").value = c.maxBatchActions || 1;

  draftProfiles = JSON.parse(JSON.stringify(c.profiles || {}));
  draftKeys = {};
  buildRoleSelectors(c.roles || {}, draftProfiles);
  rebuildProfileList(c);
  syncMainBindings();

  $("mouseMode").value = c.takeMouse === true ? "take" : "quiet";
  $("voiceFront").value = c.voiceFront === "realtime" ? "realtime" : "asr";
  const rtProf = c.profiles?.["realtime-o5"] || {};
  const rtProv = RT_UI_DEFAULTS[rtProf.provider] ? rtProf.provider : rtProf.protocol === "openai_realtime" ? "openai_realtime" : "modelbest";
  if ($("rtProvider")) $("rtProvider").value = rtProv;
  if ($("rtUrlInput")) $("rtUrlInput").value = rtProf.url || RT_UI_DEFAULTS[rtProv].url;
  if ($("rtModelInput")) $("rtModelInput").value = rtProf.model || RT_UI_DEFAULTS[rtProv].model;
  $("rtKeyInput").value = "";
  replacingRtKey = false;
  $("rtVoiceOut").checked = c.rtVoiceOut !== false;
  updateRtFields();
  $("showTranscript").checked = c.showTranscript !== false;
  $("opaqueDrawCanvas").checked = c.opaqueDrawCanvas === true;
  $("overlayCaptureProtection").checked = c.overlayCaptureProtection !== false;
  $("viewMode").value = ["auto", "window", "screen"].includes(c.viewMode) ? c.viewMode : "auto";
  $("recordTrajectories").checked = c.recordTrajectories === true;
  $("clear").checked = false;
  $("labBox").open = false;
  $("profileView").querySelector(".boxDetails").open = false;

  const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  $("device").replaceChildren(new Option("系统默认", ""));
  list
    .filter((d) => d.kind === "audioinput" && d.deviceId)
    .forEach((d, i) => $("device").add(new Option(d.label || "麦克风 " + (i + 1), d.deviceId)));
  $("device").value = c.device || "";
}

function collectSavePayload() {
  saveProfileFormToDraft();
  const roles = Object.fromEntries(ROLE_DEFS.map(([k]) => [k, $("role_" + k).value]));
  roles.policy = $("bindPolicy").value || roles.policy;
  roles.asr = $("bindAsr").value || roles.asr;
  draftKeysCleanEmpty();
  const secrets = { ...draftKeys };
  const rtKey = $("rtKeyInput").value.trim();
  if (rtKey) secrets["realtime-o5"] = rtKey;
  const rtProv = $("rtProvider")?.value || "modelbest";
  const rtPreset = RT_UI_DEFAULTS[rtProv] || RT_UI_DEFAULTS.modelbest;
  draftProfiles["realtime-o5"] = {
    ...(draftProfiles["realtime-o5"] || {}),
    id: "realtime-o5",
    kind: "realtime",
    provider: rtProv,
    protocol: rtProv === "minicpm_local" ? "fc_backend" : rtProv === "gpt_live" ? "gpt_live" : rtProv === "modelbest" ? "fc_v5" : "openai_realtime",
    url: rtProv === "modelbest" ? rtPreset.url : ($("rtUrlInput")?.value.trim() || rtPreset.url),
    model: rtProv === "modelbest" ? rtPreset.model : ($("rtModelInput")?.value.trim() || rtPreset.model),
  };
  return {
    mode: $("mode").value,
    voiceFront: $("voiceFront").value,
    rtVoiceOut: $("rtVoiceOut").checked,
    strategy: "react",
    approval: $("approval").value,
    maxSteps: Number($("maxSteps").value) || 6,
    maxBatchActions: Number($("maxBatchActions").value) || 1,
    profiles: draftProfiles,
    roles,
    secrets,
    clear: $("clear").checked,
    device: $("device").value,
    showTranscript: $("showTranscript").checked,
    opaqueDrawCanvas: $("opaqueDrawCanvas").checked,
    overlayCaptureProtection: $("overlayCaptureProtection").checked,
    viewMode: $("viewMode").value,
    takeMouse: $("mouseMode").value === "take",
    recordTrajectories: $("recordTrajectories").checked,
  };
}

function showSettingsView(view) {
  if (settingsView === "profile" && view !== "profile") saveProfileFormToDraft();
  settingsView = view;
  $("cfgMain").hidden = view !== "main";
  $("profileView").hidden = view !== "profile";
  $("helpView").hidden = view !== "help";
  document.querySelector("#config nav").hidden = view !== "main";
  $("subTitle").hidden = view === "main";
  $("subTitle").textContent = view === "profile" ? "管理" : "帮助";
  $("helpBtn").hidden = view !== "main";
  $("profileView").scrollTop = 0;
  $("helpView").scrollTop = 0;
  if (view === "main") syncMainBindings();
}

$("bindAsr").onchange = () => {
  if ($("role_asr")) $("role_asr").value = $("bindAsr").value;
  updateKeyWarnings();
};
$("bindPolicy").onchange = () => {
  if ($("role_policy")) $("role_policy").value = $("bindPolicy").value;
  updateKeyWarnings();
};

for (const btn of document.querySelectorAll(".manageBtn")) {
  btn.onclick = () => {
    saveProfileFormToDraft();
    const isAsr = btn.dataset.kind === "asr";
    const selId = isAsr ? $("bindAsr").value : $("bindPolicy").value;
    const kind = isAsr ? "asr" : "vision";
    const target = draftProfiles[selId]?.kind === kind ? selId : Object.values(draftProfiles).find((p) => p.kind === kind)?.id;
    if (!target) return;
    rebuildProfileList(current.cfg || {}, target);
    showSettingsView("profile");
  };
}

$("mode").onchange = renderRoleMatrix;
$("voiceFront").onchange = () => updateRtFields(false);
$("changeRtKey").onclick = () => {
  replacingRtKey = !replacingRtKey;
  $("rtKeyInput").value = "";
  updateRtFields();
  if (replacingRtKey) $("rtKeyInput").focus();
};
$("rtUrlInput").addEventListener("input", () => {
  $("rtKeyInput").value = "";
  updateRtFields(false);
});
if ($("rtProvider")) $("rtProvider").onchange = () => updateRtFields(true);
$("provider").onchange = switchVisionFields;
$("p_kind").onchange = () => {
  if ($("p_kind").value === "asr") $("provider").value = "custom";
  switchVisionFields();
};
$("profileList").onchange = () => {
  loadProfileForm($("profileList").value, current.cfg || {});
};
for (const id of ["p_label", "p_url", "p_model", "p_protocol", "p_coordinateSpace", "p_timeoutMs", "p_maxTokens", "provider", "p_kind"])
  $(id).addEventListener("change", () => {
    const before = draftProfiles[currentProfileId];
    const kindBefore = before?.kind;
    saveProfileFormToDraft();
    if (currentProfileId && draftProfiles[currentProfileId]) {
      const after = draftProfiles[currentProfileId];
      if (before && (before.url !== after.url || before.provider !== after.provider || before.kind !== after.kind)) {
        delete draftKeys[currentProfileId];
        $("p_key").value = "";
        $("p_key").placeholder = "服务已切换，请按需重新填写";
      }
      const opt = [...$("profileList").options].find((o) => o.value === currentProfileId);
      if (opt) opt.textContent = draftProfiles[currentProfileId].label + " · " + draftProfiles[currentProfileId].model;
      if (kindBefore !== draftProfiles[currentProfileId].kind) {
        rebuildProfileList(current.cfg || {}, currentProfileId);
      }
      updateKeyWarnings();
    }
  });
$("p_key").addEventListener("input", () => {
  if (currentProfileId) {
    draftKeys[currentProfileId] = $("p_key").value;
    updateKeyWarnings();
  }
});

$("newProfile").onclick = () => {
  saveProfileFormToDraft();
  let n = Object.keys(draftProfiles).length + 1,
    id = "profile-" + n;
  while (draftProfiles[id]) id = "profile-" + ++n;
  const baseRole = $("bindPolicy")?.value || $("role_policy")?.value;
  draftProfiles[id] = {
    ...(draftProfiles[baseRole] || { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "", protocol: "auto", coordinateSpace: "unit", timeoutMs: 30000, maxTokens: 512 }),
    id,
    label: "自定义模型 " + n,
  };
  delete draftProfiles[id].apiKeyEnv;
  $("profileList").add(new Option(draftProfiles[id].label, id));
  loadProfileForm(id, current.cfg || {});
};

$("deleteProfile").onclick = () => {
  if (!currentProfileId) return;
  const id = currentProfileId;
  delete draftProfiles[id];
  delete draftKeys[id];
  $("profileList").remove([...$("profileList").options].findIndex((o) => o.value === id));
  const nextId = Object.keys(draftProfiles)[0] || "";
  currentProfileId = "";
  if (nextId) loadProfileForm(nextId, current.cfg || {});
  for (const [k, , kind] of ROLE_DEFS) {
    const sel = $("role_" + k);
    if (sel && sel.value === id) {
      const cand = Object.values(draftProfiles).find((p) => p.kind === kind);
      if (cand) sel.value = cand.id;
    }
  }
  syncMainBindings();
  renderRoleMatrix();
};

$("checkProfile").onclick = () => {
  saveProfileFormToDraft();
  draftKeysCleanEmpty();
  const v = collectSavePayload();
  send("check", { ...v, profileId: currentProfileId });
};

for (const el of document.querySelectorAll("nav button")) el.onclick = () => tab(el.dataset.tab);
for (const op of ["settings", "quit", "dismiss", "retry", "takeover_once"]) $(op).onclick = () => send(op);
$("helpBtn").onclick = () => showSettingsView("help");
$("noticeClose").onclick = () => send("noticeSeen");
$("resultClose").onclick = (e) => {
  e.stopPropagation();
  send("resultClose");
};
$("resultCard").onclick = () => {
  const rc = $("resultCard");
  const expanded = rc.classList.toggle("expanded");
  const hint = $("resultToggleHint");
  if (hint) hint.textContent = expanded ? "点击收起" : "点击展开";
  fit();
};
$("stopBtn").onclick = () => send("end");
$("save").onclick = () => {
  draftKeysCleanEmpty();
  send("save", collectSavePayload());
};

window.air.onRt((m) => {
  if (!m || typeof m !== "object") return;
  if (m.type === "audio") {
    if (current.rtActive && current.cfg?.rtVoiceOut !== false) rtPlayer?.enqueue(m.audio);
  } else if (m.type === "turn_end") {
    rtPlayer?.endTurn?.();
  } else if (m.type === "interrupt") {
    const droppedSec = rtPlayer ? rtPlayer.interrupt() : 0;
    send("rtInterrupted", { epoch: current.rtEpoch, droppedSec });
  } else if (m.type === "local_audio") {
    if (rtPlayer) {
      rtPlayer.enqueue(m.audio);
      send("localPlaybackState", {
        playing: rtPlayer.isPlaying(),
        sources: rtPlayer.sources.size,
        droppedSec: 0,
        interruptCount: rtPlayer.interruptCount,
      });
    }
  } else if (m.type === "local_interrupt") {
    const droppedSec = rtPlayer ? rtPlayer.interrupt() : 0;
    send("localPlaybackState", {
      playing: rtPlayer ? rtPlayer.isPlaying() : false,
      sources: rtPlayer ? rtPlayer.sources.size : 0,
      droppedSec,
      interruptCount: rtPlayer ? rtPlayer.interruptCount : 0,
    });
  } else if (m.type === "session_stop") {
    stopRtCapture();
    rtPlayer?.close();
  }
});
function draftKeysCleanEmpty() {
  for (const [k, v] of Object.entries(draftKeys)) if (!String(v).trim()) delete draftKeys[k];
}
for (const op of ["allow", "deny"]) $(op).onclick = () => send(op, current.confirm?.id);

document.querySelector(".back").onclick = () => {
  if (settingsView !== "main") showSettingsView("main");
  else send("cancel");
};

function syncGo() {
  $("go").hidden = !$("text").value.trim();
}

function submitInput() {
  const v = $("text").value.trim();
  if (!v) return;
  if (v.length > 400) {
    $("text").setCustomValidity("任务超过 400 字，请缩短后再提交。");
    $("text").reportValidity();
    return;
  }
  $("text").value = "";
  syncGo();
  send("command", v);
}
$("go").onclick = submitInput;
$("text").addEventListener("input", () => {
  $("text").setCustomValidity("");
  syncGo();
  if (current.notice) send("noticeSeen");
});
$("text").onkeydown = (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    send(current.panel === "settings" ? "cancel" : "end");
    return;
  }
  if (!e.isComposing && e.key === "Enter") {
    e.preventDefault();
    submitInput();
  }
};

const SETUP_VISION_PRESETS = {
  volc_deepseek: { id: "volc-deepseek", label: "火山 DeepSeek V4.1 Flash", provider: "custom", url: "https://ark.cn-beijing.volces.com/api/v3", model: "deepseek-v4-1-flash-261214", protocol: "assist", needKey: true },
  deepseek: { id: "deepseek", label: "DeepSeek 官方", provider: "custom", url: "https://api.deepseek.com/v1", model: "deepseek-flash", protocol: "assist", needKey: true },
  step5: { id: "step5", label: "阶跃 Step 5", provider: "custom", url: "https://api.stepfun.com/v1", model: "step-5", protocol: "assist", needKey: true },
  kimi: { id: "kimi", label: "Kimi", provider: "kimi", url: "https://api.moonshot.cn/v1", model: "kimi-k2.5", protocol: "assist", needKey: true },
  local_vision: { id: "qwen4-local", label: "本地视觉服务", provider: "custom", url: "http://127.0.0.1:8080/v1", model: "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL", protocol: "assist", needKey: false },
  custom_cloud: { id: "custom-vision", label: "自定义视觉模型", provider: "custom", url: "https://api.openai.com/v1", model: "gpt-4o", protocol: "assist", needKey: true },
};

let setupStep = 1;
let setupTrack = "cloud";

function updateSetupEnvNote() {
  const env = current.setupEnv || {};
  const ram = env.totalRamGb ? `本机内存约 ${env.totalRamGb} GB` : "";
  const vad = env.hasLocalVad ? "已启用本地语音打断检测" : "纯云端轻量模式（使用云端/能量打断检测）";
  const localTip = setupTrack === "local" ? "；本地视觉模型稍后可运行 npm run models -- start vlm-qwen4。" : "。";
  $("setupEnvNote").textContent = [ram, vad].filter(Boolean).join(" · ") + localTip;
}

function applySetupVisionPreset(presetId) {
  const p = SETUP_VISION_PRESETS[presetId] || SETUP_VISION_PRESETS.volc_deepseek;
  $("setupVisionUrlRow").hidden = p.provider === "kimi";
  $("setupVisionUrl").value = p.url;
  $("setupVisionModel").value = p.model;
  $("setupVisionKeyRow").hidden = !p.needKey;
  if (!p.needKey) $("setupVisionKey").value = "";
  $("setupCheckResults").replaceChildren();
  $("setupCheckInline").textContent = "";
}

function applySetupVoicePreset(presetId) {
  const showUrl = presetId === "minicpm_local" || presetId === "local_asr";
  const showKey = presetId === "stepfun_realtime" || presetId === "qwen_realtime" || presetId === "modelbest";
  $("setupVoiceExtra").hidden = !showUrl && !showKey;
  $("setupVoiceUrlRow").hidden = !showUrl;
  $("setupVoiceKeyRow").hidden = !showKey;
  if (presetId === "minicpm_local") $("setupVoiceUrl").value = "ws://127.0.0.1:19095/backend";
  else if (presetId === "local_asr") $("setupVoiceUrl").value = "http://127.0.0.1:8090/v1";
  if (!showKey) $("setupVoiceKey").value = "";
}

function buildSetupPayload() {
  const vp = SETUP_VISION_PRESETS[$("setupVisionPreset").value] || SETUP_VISION_PRESETS.volc_deepseek;
  const profiles = structuredClone(current.cfg?.profiles || {});
  const secrets = {};
  const visionUrl = vp.provider === "kimi" ? vp.url : $("setupVisionUrl").value.trim() || vp.url;
  const visionModel = $("setupVisionModel").value.trim() || vp.model;
  profiles[vp.id] = {
    ...(profiles[vp.id] || {}),
    id: vp.id,
    label: vp.label,
    kind: "vision",
    provider: vp.provider,
    url: visionUrl,
    model: visionModel,
    protocol: vp.protocol,
    coordinateSpace: "unit",
  };
  const vKey = $("setupVisionKey").value.trim();
  if (vKey) secrets[vp.id] = vKey;

  const voicePreset = $("setupVoicePreset").value;
  let mode = "full_duplex";
  let voiceFront = "asr";
  const roles = { ...(current.cfg?.roles || {}), policy: vp.id };

  if (voicePreset === "text_only") {
    mode = "text";
    voiceFront = "asr";
  } else if (voicePreset === "local_asr") {
    voiceFront = "asr";
    roles.asr = "local-asr";
    profiles["local-asr"] = {
      ...(profiles["local-asr"] || {}),
      id: "local-asr",
      label: "本地语音识别",
      kind: "asr",
      provider: "custom",
      url: $("setupVoiceUrl").value.trim() || "http://127.0.0.1:8090/v1",
      model: profiles["local-asr"]?.model || "Qwen3-ASR-1.7B",
    };
  } else {
    voiceFront = "realtime";
    const rtDef = RT_UI_DEFAULTS[voicePreset] || RT_UI_DEFAULTS.stepfun_realtime;
    const rtUrl = voicePreset === "minicpm_local" ? ($("setupVoiceUrl").value.trim() || rtDef.url) : rtDef.url;
    profiles["realtime-o5"] = {
      ...(profiles["realtime-o5"] || {}),
      id: "realtime-o5",
      kind: "realtime",
      provider: voicePreset,
      url: rtUrl,
      model: rtDef.model,
    };
    const rtKey = $("setupVoiceKey").value.trim();
    if (rtKey) secrets["realtime-o5"] = rtKey;
  }

  return {
    mode,
    voiceFront,
    approval: $("setupApproval").value || "low_risk",
    profiles,
    roles,
    secrets,
    profileId: vp.id,
  };
}

function renderSetupStep() {
  $("setupStepTag").textContent = `${setupStep} / 3`;
  $("setupStep1").hidden = setupStep !== 1;
  $("setupStep2").hidden = setupStep !== 2;
  $("setupStep3").hidden = setupStep !== 3;
  $("setupPrev").hidden = setupStep === 1;
  $("setupNext").hidden = setupStep === 3;
  $("setupFinish").hidden = setupStep !== 3;
  if (setupStep === 1) updateSetupEnvNote();
  if (setupStep === 3) {
    const vp = $("setupVisionPreset").selectedOptions[0]?.textContent || "";
    const voice = $("setupVoicePreset").selectedOptions[0]?.textContent || "";
    const appr = $("setupApproval").selectedOptions[0]?.textContent?.split("·")[0]?.trim() || "";
    $("setupSummary").textContent = `当前方案：视觉「${vp}」 · 语音「${voice}」 · 确认「${appr}」。保存后随时可在齿轮设置中调整。`;
  }
}

function openSetupWizardUi() {
  setupStep = 1;
  setupTrack = "cloud";
  document.querySelectorAll(".setupCard").forEach((c) => c.classList.toggle("active", c.dataset.track === setupTrack));
  $("setupVisionPreset").value = "volc_deepseek";
  applySetupVisionPreset("volc_deepseek");
  $("setupVoicePreset").value = "text_only";
  applySetupVoicePreset("text_only");
  $("setupApproval").value = current.cfg?.approval || "low_risk";
  renderSetupStep();
}

document.querySelectorAll(".setupCard").forEach((btn) => {
  btn.onclick = () => {
    setupTrack = btn.dataset.track === "local" ? "local" : "cloud";
    document.querySelectorAll(".setupCard").forEach((c) => c.classList.toggle("active", c === btn));
    if (setupTrack === "local") {
      $("setupVisionPreset").value = "local_vision";
      applySetupVisionPreset("local_vision");
      $("setupVoicePreset").value = "minicpm_local";
      applySetupVoicePreset("minicpm_local");
    } else {
      $("setupVisionPreset").value = "volc_deepseek";
      applySetupVisionPreset("volc_deepseek");
      $("setupVoicePreset").value = "text_only";
      applySetupVoicePreset("text_only");
    }
    updateSetupEnvNote();
  };
});
$("setupVisionPreset").onchange = () => applySetupVisionPreset($("setupVisionPreset").value);
$("setupVoicePreset").onchange = () => applySetupVoicePreset($("setupVoicePreset").value);
$("setupCheckBtn").onclick = () => {
  const payload = buildSetupPayload();
  $("setupCheckInline").textContent = "正在检查…";
  send("check", payload);
};
$("setupPrev").onclick = () => {
  if (setupStep > 1) { setupStep--; renderSetupStep(); }
};
$("setupNext").onclick = () => {
  if (setupStep < 3) { setupStep++; renderSetupStep(); }
};
$("setupSkip").onclick = () => send("setupSkip");
$("setupFinish").onclick = () => send("setupComplete", buildSetupPayload());
if ($("openSetupWizard")) $("openSetupWizard").onclick = () => send("setup");

window.air.on((s) => {
  const previous = current;
  current = s;
  populateMeta(s.modes);

  const settingsOpen = s.panel === "settings";
  const setupOpen = s.panel === "setup";
  const panelOpen = settingsOpen || setupOpen;
  $("barRow").hidden = panelOpen;
  $("recovery").hidden = !s.canRetry || !!s.panel || s.mic || s.busy;
  $("recoveryText").textContent = s.recoveryText || "任务未完成";
  $("retry").textContent = s.retryLabel || "重试";
  $("takeover_once").hidden = !s.canTakeover;

  $("noticeBar").hidden = !s.notice || panelOpen || !!s.confirm;
  $("noticeText").textContent = s.notice || "";

  const friendlyStatus = (raw) => {
    const t = String(raw || "");
    if (t === "模型判断任务已完成") return "已完成";
    if (t === "正在理解任务…") return "思考中";
    return t.slice(0, 8);
  };
  let badge = "";
  if (s.confirm) badge = "待确认";
  else if (s.busy) badge = "执行中";
  else if (s.rtActive && s.status) badge = friendlyStatus(s.status);
  else if (s.hold) badge = "说话中";
  else if (s.mic) badge = "";
  else if (s.status && !["就绪", "设置", "已保存设置", "已切换设置", "正在听"].includes(s.status)) badge = friendlyStatus(s.status);
  $("status").textContent = badge;
  $("status").hidden = !badge;
  $("status").classList.toggle("done", badge === "已完成");
  $("waveBars").hidden = !(s.mic || s.hold || s.rtActive) || panelOpen;

  const tr = $("transcript");
  tr.hidden = !s.heard || panelOpen;
  const isAi = s.heardRole === "ai";
  tr.classList.toggle("role-ai", isAi);
  tr.classList.toggle("role-user", !isAi);
  const roleEl = $("heardRole");
  if (roleEl) {
    roleEl.textContent = isAi ? "AirPilot" : "你";
    roleEl.hidden = !s.heard;
  }
  $("heard").textContent = s.heard || "";

  const rc = $("resultCard");
  if (s.resultText !== previous.resultText) {
    rc.classList.remove("expanded");
    const hint = $("resultToggleHint");
    if (hint) hint.textContent = "点击展开";
  }
  rc.hidden = !s.resultText || panelOpen || !!s.confirm;
  $("resultText").textContent = s.resultText || "";

  const btn = $("mic");
  btn.classList.toggle("on", (!!s.mic && !s.hold) || !!s.rtActive);
  btn.classList.toggle("holding", !!s.hold);
  btn.disabled = panelOpen;
  const micTip = s.mic ? "停止" : s.busy ? "插话" : "说话";
  btn.title = micTip;
  btn.setAttribute("aria-label", micTip);
  $("stopBtn").hidden = !s.busy || !!s.confirm;
  $("settings").hidden = !!s.confirm;
  $("quit").hidden = !!s.confirm;

  $("config").hidden = !settingsOpen;
  $("setupWizard").hidden = !setupOpen;
  $("permit").hidden = !s.confirm || panelOpen;
  if (s.confirm) {
    $("action").textContent = s.confirm.label;
    const cap = s.confirm.voice && (s.mic || s.rtCapture) ? "可说「确认执行」或「拒绝」，也可点按钮" : s.confirm.caption || "";
    $("caption").textContent = cap;
    $("caption").hidden = !cap;
    $("preview").textContent = s.confirm.text || "";
    $("preview").hidden = !s.confirm.text;
    const canvas = $("shot");
    canvas.hidden = !s.confirm.image;
    if (s.confirm.image) {
      const img = new Image();
      img.onload = () => {
        if (current.confirm?.id !== s.confirm.id) return;
        const c = canvas.getContext("2d"),
          scale = Math.min(canvas.width / img.width, canvas.height / img.height),
          w = img.width * scale,
          h = img.height * scale,
          x = (canvas.width - w) / 2,
          y = (canvas.height - h) / 2;
        c.clearRect(0, 0, canvas.width, canvas.height);
        c.drawImage(img, x, y, w, h);
        c.beginPath();
        c.arc(x + (s.confirm.x * w) / 1000, y + (s.confirm.y * h) / 1000, 15, 0, 2 * Math.PI);
        c.lineWidth = 9;
        c.strokeStyle = "white";
        c.stroke();
        c.lineWidth = 5;
        c.strokeStyle = "#ec2440";
        c.stroke();
      };
      img.src = s.confirm.image;
    }
  }

  $("text").placeholder = s.busy ? "补充指令" : s.mic ? "正在聆听" : "输入任务";

  if (s.panel === "input" && previous.panel !== "input" && !panelOpen) {
    $("text").focus();
  }
  if (settingsOpen && previous.panel !== "settings") {
    showSettingsView("main");
    tab("modelsTab");
    fill(s.cfg, s);
  }
  if (setupOpen && previous.panel !== "setup") {
    openSetupWizardUi();
  }
  if (panelOpen && Array.isArray(s.checkReport)) {
    const targetBox = setupOpen ? $("setupCheckResults") : $("checkResults");
    if (setupOpen && s.checkReport.length) $("setupCheckInline").textContent = "";
    targetBox.replaceChildren(
      ...s.checkReport.map((r) => {
        const d = document.createElement("div");
        d.className = "checkLine " + (r.ok ? "ok" : "err");
        d.textContent = (r.ok ? "通过 · " : "未通过 · ") + r.label + "：" + r.text;
        return d;
      }),
    );
  }
  if (s.listenEpoch !== epoch) listen(s);
  syncRtCapture(s);
});

const mic = $("mic");
let press = null,
  drag = false;
function outside(e) {
  const b = mic.getBoundingClientRect();
  return e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom;
}
mic.onpointerdown = (e) => {
  if (e.button !== 0 || !e.isPrimary || press || mic.disabled) return;
  if (current.cfg?.voiceFront === "realtime") {
    send(current.rtActive ? "end" : "rtToggle");
    return;
  }
  if (current.cfg?.mode === "text") {
    $("text").focus();
    return;
  }
  if (current.mic) {
    send("end");
    return;
  }
  mic.setPointerCapture(e.pointerId);
  press = { id: e.pointerId, time: e.timeStamp };
  drag = false;
  send("hold");
};
mic.onpointermove = (e) => {
  if (press?.id !== e.pointerId) return;
  drag = outside(e);
  if (current.hold) {
    $("status").textContent = drag ? "松开取消" : "松开发送";
    $("status").hidden = false;
  }
};
mic.onpointerup = (e) => {
  if (press?.id !== e.pointerId) return;
  const op = outside(e) ? "end" : e.timeStamp - press.time >= 350 ? "release" : "tap";
  press = null;
  drag = false;
  send(op);
};
function cancelPress() {
  if (press) {
    press = null;
    drag = false;
    send("end");
  }
}
mic.onlostpointercapture = mic.onpointercancel = cancelPress;
window.addEventListener("blur", cancelPress);
mic.onclick = (e) => {
  if (e.detail !== 0) return;
  if (current.cfg?.voiceFront === "realtime") send(current.rtActive ? "end" : "rtToggle");
  else send(current.cfg?.mode === "text" ? "input" : "mic");
};
window.addEventListener("beforeunload", () => {
  stopRtCapture();
  rtPlayer?.close();
});
send("ready");
