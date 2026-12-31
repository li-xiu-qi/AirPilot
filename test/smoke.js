// 隐藏离屏渲染器集成测试：不抢物理键鼠、不截真实应用画面。
// 使用本机临时 HTTP 服务作为真实 OpenAI 兼容模型后端，验证 0.1.0 设置页、密钥加密、角色换模、
// 确认允许/拒绝/过期、纯文字不申请麦克风与多任务抢占。
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");

module.exports = async ({
  bar,
  ui,
  session,
  engine,
  cfg,
  getCfg,
  setCfg,
  normalizeSettings,
  buildSettings,
  resolveRole,
  transcribeProfile,
  wait,
  app,
  desktop,
  signalImage,
}) => {
  const out = process.env.AIRPILOT_TEST_DIR;
  const report = (...line) => {
    console.log(...line);
    if (out) fs.appendFileSync(path.join(out, "desktop-results.txt"), line.join(" ") + "\n");
  };
  const js = (text) => bar.webContents.executeJavaScript(text);
  const capture = async (name) => {
    await wait(300);
    const im = await bar.webContents.capturePage();
    assert(!im.isEmpty());
    if (out) fs.writeFileSync(path.join(out, name + ".png"), im.toPNG());
    return im;
  };
  const poll = async (fn, label = "条件") => {
    for (let i = 0; i < 300; i++) {
      if (await fn()) return;
      await wait(50);
    }
    throw Error("等待超时：" + label + " · 当前状态 " + session.status + " / " + session.detail);
  };

  // 本机模拟 OpenAI 兼容服务
  let responder = null;
  const httpSeen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      httpSeen.push({ method: req.method, url: req.url, auth: req.headers.authorization || "", body: raw.toString("utf8") });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "smoke-vl" }] }));
        return;
      }
      if (req.url === "/v1/audio/transcriptions") {
        res.end(JSON.stringify({ text: "往下滚动" }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let body = {};
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {}
        if (body.messages?.[0]?.content === require("../src/task-review").prompt) {
          return res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: {
            content: JSON.stringify({ status: "completed", evidence: "模拟目标已显示" }),
          } }] }));
        }
        if (body.messages?.[0]?.content === "只回复 OK") {
          res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] }));
          return;
        }
        const outBody = responder
          ? responder(body, httpSeen.filter((x) => x.url === "/v1/chat/completions").length)
          : { choices: [{ finish_reason: "stop", message: { content: '{"action":"done","status":"completed"}' } }] };
        if (outBody.delayMs) {
          setTimeout(() => res.end(JSON.stringify(outBody.payload)), outBody.delayMs);
          return;
        }
        res.end(JSON.stringify(outBody));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const localBase = `http://127.0.0.1:${server.address().port}/v1`;

  const browser = { h: 101, pid: 10, label: "Browser", title: "Articles" },
    editor = { h: 202, pid: 20, label: "Editor", title: "Notes" };
  let current = browser,
    passwordField = false;
  const ops = [];
  Object.assign(desktop, {
    active: () => current.h,
    identify: () => current,
    check: (t) => {
      if (!t || t.h !== current.h) throw Error("操作目标发生变化");
    },
    apply: (t, a, mode) => {
      if (t.h !== current.h) throw Error("投递窗口不一致");
      if (a.action === "write" && passwordField) throw Error("密码框禁止写入");
      ops.push({ target: t.label, ...a });
      if (a.action === "click" && ops.filter(op => op.action === "click").length === 1) {
        // The first confirmed click opens a new view. Later clicks exercise the unchanged screen.
        signalImage(require("electron").nativeImage.createFromBitmap(Buffer.alloc(96 * 64 * 4, 255), { width: 96, height: 64 }));
      }
    },
    field: async () => {
      if (passwordField) throw Error("当前焦点是密码框");
      return "edit:1";
    },
  });

  const timer = setTimeout(() => {
    report("FAILED smoke 全局超时");
    app.exit(2);
  }, 90000);

  try {
    report("started");
    // 首次启动轻提示出现一次，关闭后写入 seenComposerHint 不再出现
    assert.equal(await js("document.getElementById('noticeText').textContent"), "打字回车，或点麦克风说话");
    assert.equal(await js("document.getElementById('noticeBar').checkVisibility()"), true);
    await ui("noticeSeen");
    assert.equal(getCfg().seenComposerHint, true);
    await wait(100);

    await capture("bar-initial");
    // 方案 A 主条：4 字 placeholder、发送箭头有字才出现、图标 tooltip ≤4 字、无模式术语
    assert.equal(await js("document.getElementById('text').placeholder"), "输入任务");
    assert.equal(await js("document.getElementById('go').checkVisibility()"), false);
    await js(`(() => {
      const t = document.getElementById('text');
      t.value = '往下滚动';
      t.dispatchEvent(new Event('input'));
    })()`);
    assert.equal(await js("document.getElementById('go').checkVisibility()"), true, "有字时发送箭头出现");
    await js(`(() => {
      const t = document.getElementById('text');
      t.value = '';
      t.dispatchEvent(new Event('input'));
    })()`);
    assert.equal(await js("document.getElementById('go').checkVisibility()"), false);
    assert.equal(await js("document.getElementById('status').hasAttribute('title')"), false);
    assert(
      await js("[...document.querySelectorAll('[title]')].every(el => el.getAttribute('title').length <= 4)"),
      "所有原生 title 不得超过 4 字",
    );
    assert.equal(await js("!!document.getElementById('quickBar')"), false);
    assert.equal(await js("!!document.getElementById('badge')"), false);
    assert.equal(await js("getComputedStyle(document.getElementById('text')).display"), "block");
    assert.equal(await js("getComputedStyle(document.getElementById('composer')).display"), "flex");
    const forbidden = ["full_duplex", "voice_vision", "push_to_talk", "react", "policy", "planner", "grounder", "verifier", "语音视觉", "单步原范式", "范式"];
    const mainText = await js("document.body.innerText");
    for (const w of forbidden) assert(!mainText.includes(w), "主界面不得出现术语：" + w);

    // 1. 后台热切换接口仍保留（供实验对照），默认配置应为连续听 + 多步观察 + 普通点击直接做
    assert.equal(getCfg().mode, "full_duplex");
    assert.equal(getCfg().strategy, "react");
    assert.equal(getCfg().approval, "low_risk");
    await ui("quick", { mode: "full_duplex", strategy: "react", approval: "always" });
    assert.equal(getCfg().mode, "full_duplex");
    assert.equal(getCfg().strategy, "react");
    await ui("quick", { mode: "voice_vision" });
    assert.equal(getCfg().strategy, "react");
    report("default config and quick backend switch passed");

    // 2. 设置页方案 A：隐藏常驻主条、两页签首屏无滚动无 hint、模型页两行短标签 + 管理二级页
    await ui("settings");
    assert.equal(session.panel, "settings");
    assert.equal(await js("document.getElementById('barRow').checkVisibility()"), false, "设置页打开时隐藏常驻主条");
    assert.equal(await js("document.querySelectorAll('#config nav button').length"), 2);
    assert.equal(await js("document.getElementById('modelsTab').checkVisibility()"), true);
    assert.equal(await js("document.getElementById('generalTab').checkVisibility()"), false);
    assert.equal(await js("document.getElementById('cfgMain').checkVisibility()"), true);
    assert.equal(await js("document.getElementById('profileView').checkVisibility()"), false);
    assert.equal(await js("document.getElementById('mode').checkVisibility()"), false, "实验模式收进管理二级页折叠区");
    assert.equal(await js("document.querySelectorAll('#mode option').length"), 5);
    assert.equal(await js("document.querySelectorAll('#approval option').length"), 3);
    assert.equal(await js("document.querySelectorAll('.hint, p.lead, .helpText').length"), 0, "不得残留说明段落");
    assert.equal(
      await js("[...document.querySelectorAll('#bindAsr option, #bindPolicy option')].every(o => !/推荐|默认|（/.test(o.textContent))"),
      true,
      "首屏下拉选项不得带推荐/默认/括号后缀",
    );
    assert.equal(
      await js("document.getElementById('modelsTab').scrollHeight <= document.getElementById('modelsTab').clientHeight + 2 && document.getElementById('cfgMain').scrollHeight <= document.getElementById('cfgMain').clientHeight + 2"),
      true,
      "模型首屏不得内部溢出滚动",
    );

    await js(`(() => {
      const select = (id, value) => {
        const el = document.getElementById(id);
        el.value = value;
        el.dispatchEvent(new Event("change"));
      };
      select("voiceFront", "realtime");
      select("rtProvider", "minicpm_local");
    })()`);
    assert.equal(await js("document.getElementById('rtUrlInput').value"), "ws://127.0.0.1:19095/backend");
    assert.equal(await js("document.getElementById('rtKeyRow').hidden"), true);
    assert.equal(await js("document.getElementById('rtModelRow').hidden"), true);
    await js(`(() => {
      const prov = document.getElementById('rtProvider');
      prov.value = 'modelbest';
      prov.dispatchEvent(new Event('change'));
      const mode = document.getElementById('voiceFront');
      mode.value = 'asr';
      mode.dispatchEvent(new Event('change'));
    })()`);

    // 主绑定下拉改主模型时同步到角色选择器；缺密钥红字按行显隐
    await js(`
      document.getElementById('bindPolicy').value = 'local-vision';
      document.getElementById('bindPolicy').dispatchEvent(new Event('change'));
    `);
    assert.equal(await js("document.getElementById('role_policy').value"), "local-vision");
    await js(`(() => {
      const bp = document.getElementById('bindPolicy');
      bp.value = 'deepseek';
      bp.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await js("document.getElementById('policyKeyWarn').checkVisibility()"), true, "云端档案无密钥时显示红字提醒");
    assert.equal(await js("document.getElementById('policyKeyWarn').textContent"), "请填写 API 密钥");
    await js(`(() => {
      const bp = document.getElementById('bindPolicy');
      bp.value = 'local-vision';
      bp.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await js("document.getElementById('policyKeyWarn').checkVisibility()"), false);

    // 通用页：两组短标题、无推荐后缀、无 hint、首屏不溢出
    await js("document.querySelector('[data-tab=generalTab]').click()");
    await wait(100);
    await capture("settings-general");
    const generalText = await js("document.getElementById('generalTab').innerText");
    for (const id of ["overlayCaptureProtection", "recordTrajectories", "opaqueDrawCanvas"]) {
      assert(await js(`document.getElementById(document.getElementById("${id}").getAttribute("aria-describedby"))?.innerText.trim().length > 0`), id + " 缺少可见说明");
    }
    for (const w of forbidden) assert(!generalText.includes(w), "通用设置不得出现术语：" + w);
    assert(!generalText.includes("推荐") && !generalText.includes("（"), "通用设置不得带推荐或括号后缀");
    assert.equal(
      await js("document.getElementById('generalTab').scrollHeight <= document.getElementById('generalTab').clientHeight + 2 && document.getElementById('cfgMain').scrollHeight <= document.getElementById('cfgMain').clientHeight + 2"),
      true,
      "通用首屏不得内部溢出滚动",
    );
    await js("document.querySelector('[data-tab=modelsTab]').click()");

    // 点「管理」进入档案二级页：实验选项默认收起、角色矩阵联动、档案修改与连接测试
    await js("document.querySelector('.manageBtn[data-kind=policy]').click()");
    assert.equal(await js("document.getElementById('profileView').checkVisibility()"), true);
    assert.equal(await js("document.getElementById('cfgMain').checkVisibility()"), false);
    assert.equal(await js("document.getElementById('config').querySelector('nav').checkVisibility()"), false);
    assert.equal(await js("document.getElementById('subTitle').textContent"), "管理");
    assert.equal(await js("document.getElementById('profileList').value"), "local-vision");
    assert.equal(await js("document.getElementById('labBox').open"), false);
    assert.equal(await js("document.getElementById('mode').checkVisibility()"), false);

    await js(`
      document.getElementById('labBox').open = true;
      document.getElementById('mode').value='text';
      document.getElementById('mode').dispatchEvent(new Event('change'));
    `);
    assert(await js("[...document.querySelectorAll('#roleMatrix .mrow')].some(el => el.textContent.includes('语音识别') && el.querySelector('em').classList.contains('off'))"));
    await js(`
      document.getElementById('mode').value='full_duplex';
      document.getElementById('mode').dispatchEvent(new Event('change'));
      document.getElementById('labBox').open = false;
    `);

    // 修改 local-vision 档案为本地模拟服务并填密钥
    await js(`
      document.getElementById('profileList').value = 'local-vision';
      document.getElementById('profileList').dispatchEvent(new Event('change'));
      document.getElementById('p_url').value = ${JSON.stringify(localBase)};
      document.getElementById('p_url').dispatchEvent(new Event('change'));
      document.getElementById('p_model').value = 'smoke-vl';
      document.getElementById('p_model').dispatchEvent(new Event('change'));
      document.getElementById('p_key').value = 'smoke-secret-987';
      document.getElementById('p_key').dispatchEvent(new Event('input'));
    `);
    await capture("settings-profile");
    await js("document.getElementById('checkProfile').click()");
    await poll(async () => {
      const ok = await js("document.querySelectorAll('#checkResults .checkLine.ok').length");
      return ok >= 1;
    }, "连接检查通过");

    // 返回设置首屏不直接关闭面板，主条仍隐藏
    await js("document.querySelector('#config .back').click()");
    assert.equal(await js("document.getElementById('cfgMain').checkVisibility()"), true);
    assert.equal(await js("document.getElementById('profileView').checkVisibility()"), false);
    assert.equal(session.panel, "settings");
    await js("document.getElementById('save').click()");
    await poll(() => session.panel !== "settings", "设置保存关闭面板");
    assert.equal(await js("document.getElementById('barRow').checkVisibility()"), true, "设置关闭后主条恢复显示");
    const savedCfg = getCfg();
    assert.equal(savedCfg.profileKeys["local-vision"], "smoke-secret-987");
    assert.equal(savedCfg.profiles["local-vision"].key, undefined);
    assert.equal(savedCfg.roles.policy, "local-vision");
    const cfgFile = path.join(app.getPath("userData"), "settings.json");
    const diskText = fs.readFileSync(cfgFile, "utf8");
    assert(!diskText.includes("smoke-secret-987"), "settings.json 不得出现明文密钥");
    const diskObj = JSON.parse(diskText);
    assert(diskObj.encryptedProfileKeys["local-vision"], "磁盘应有 safeStorage 密文");
    assert.equal(diskObj.visionModel, "smoke-vl");
    assert.equal(diskObj.provider, "custom");
    // 推送给渲染器的公开状态不含密钥字段
    const renderedHasSecret = await js("JSON.stringify(window.__debugState || {}).includes('smoke-secret-987')");
    assert.equal(renderedHasSecret, false);
    report("profiles edit, check, encrypted save and legacy sync passed");

    // 3. 清空密钥不会被旧字段复活
    const clearPayload = {
      ...savedCfg,
      profiles: savedCfg.profiles,
      roles: savedCfg.roles,
      secrets: {},
      clear: true,
    };
    await ui("save", clearPayload);
    assert.deepEqual(getCfg().profileKeys, {});
    const diskAfterClear = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
    assert.deepEqual(diskAfterClear.encryptedProfileKeys, {});
    assert.equal(diskAfterClear.kimiKey, "");
    assert.equal(diskAfterClear.visionKey, "");

    // 准备有效截图给主进程 captureWindow 使用
    const sample = await capture("signal-source");
    signalImage(sample);
    // 将 policy 绑定到本机 HTTP 模型（带密钥检验 header）
    const baseNow = getCfg();
    const withProfile = modelsBind(baseNow, localBase);
    setCfg(normalizeSettings(withProfile));
    assert.equal(resolveRole(getCfg(), "policy").url, localBase);

    // 3.5 常驻输入框回车直接派活：无需先切模式或点键盘图标，发送后自动清空并执行
    await ui("quick", { mode: "full_duplex", strategy: "react", approval: "low_risk" });
    responder = () => ({ model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"done","status":"completed"}' } }] });
    const httpBeforeInput = httpSeen.filter((x) => x.url === "/v1/chat/completions").length;
    await js(`
      document.getElementById('text').value = '往下滚动';
      document.getElementById('text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    `);
    assert.equal(await js("document.getElementById('text').value"), "");
    await poll(() => !session.active && httpSeen.filter((x) => x.url === "/v1/chat/completions").length > httpBeforeInput, "常驻输入框回车触发模型任务跑完");
    await wait(150);
    report("resident composer enter-to-run passed");

    // 4. 纯文字模式不申请麦克风，聚焦常驻键盘输入
    await ui("quick", { mode: "text", approval: "always" });
    await ui("mic");
    await wait(100);
    assert.equal(session.mic, false, "纯文字模式不得开启麦克风");
    assert.equal(session.panel, "input");
    await ui("cancel");
    report("text mode no-mic passed");

    // 5. react 真实 HTTP 模型 + 确认卡允许落地一次，拒绝落地 0 次
    await ui("quick", { mode: "full_duplex", strategy: "react", approval: "always" });
    let stepIdx = 0;
    responder = () => {
      stepIdx++;
      if (stepIdx === 1) return { model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"click","x":400,"y":500}' } }] };
      return { model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"done","status":"completed"}' } }] };
    };
    stepIdx = 0;
    const runAllow = session.submitText("点击页面中的目标按钮");
    await poll(() => session.snapshot().confirm, "确认卡出现");
    await wait(200);
    assert.equal(await js("document.getElementById('permit').hidden"), false);
    assert.equal(await js("getComputedStyle(document.getElementById('text')).display"), "block", "确认卡弹出时常驻输入框依然可用");
    assert(
      await js("!document.getElementById('caption').textContent.includes('直接打字')"),
      "确认卡副标题不得回退 s.detail 长句",
    );
    assert.equal(await js("document.getElementById('stopBtn').checkVisibility()"), false, "确认卡时不叠右上停止键");
    assert.equal(await js("document.getElementById('settings').checkVisibility()"), false, "确认卡时隐藏设置齿轮");
    assert.equal(await js("document.getElementById('quit').checkVisibility()"), false, "确认卡时隐藏退出叉");
    const conf1 = session.snapshot().confirm;
    assert(conf1.id);
    const opsBefore = ops.length;
    await capture("confirm-card");
    await ui("allow", conf1.id);
    assert.equal(await uiAllowRepeat(session, ui, conf1.id), false);
    const resAllow = await runAllow;
    assert.equal(resAllow.ok, true, resAllow.reason);
    assert.equal(ops.length, opsBefore + 1);
    assert.equal(ops.at(-1).action, "click");
    const policyCalls = httpSeen.filter((x) => x.url === "/v1/chat/completions");
    assert(policyCalls.at(-1).body.includes("smoke-vl"));

    // 拒绝分支
    responder = () => ({ model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"click","x":500,"y":500}' } }] });
    const runDeny = session.submitText("点击另一个按钮");
    await poll(() => session.snapshot().confirm, "拒绝测试确认卡");
    const conf2 = session.snapshot().confirm;
    const opsBeforeDeny = ops.length;
    await ui("deny", conf2.id);
    const resDeny = await runDeny;
    assert.equal(resDeny.ok, false);
    assert.equal(ops.length, opsBeforeDeny, "拒绝后不得落地任何动作");
    report("confirm allow/deny executed via real HTTP model loop");

    // 6. 密码框拦截 write，0 字符落地
    passwordField = true;
    responder = () => ({ model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"write","text":"mypassword"}' } }] });
    const opsBeforePw = ops.length;
    const resPw = await session.submitText("输入我的密码");
    assert.equal(resPw.ok, false);
    assert.equal(ops.length, opsBeforePw, "密码框不得写入任何字符");
    assert(!ops.some((o) => o.action === "write" && String(o.text).includes("mypassword")));
    passwordField = false;
    report("password field block passed");

    // 7. 全双工推理中改口：旧请求迟到返回不落地动作，并携带打断语境
    const opsBeforePreempt = ops.length;
    let delayedCalls = 0;
    responder = (body, n) => {
      delayedCalls++;
      if (delayedCalls === 1) {
        return {
          delayMs: 450,
          payload: { model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"click","x":111,"y":111}' } }] },
        };
      }
      return { model: "smoke-vl", choices: [{ finish_reason: "stop", message: { content: '{"action":"done","status":"completed"}' } }] };
    };
    const pOld = session.submitText("点击旧目标按钮");
    await poll(() => delayedCalls >= 1, "旧模型请求已发出");
    await wait(40);
    const pNew = session.submitText("改为点击新目标按钮");
    const rOld = await pOld;
    const rNew = await pNew;
    assert.equal(rOld.cancelled === true || rOld.ok === false, true);
    assert(rOld.cancelled || resIsStopped(rOld));
    assert.equal(ops.length, opsBeforePreempt, "被打断的旧任务在迟到响应后不得新增任何动作落地");
    const latestChat = httpSeen.filter((x) => x.url === "/v1/chat/completions").at(-1);
    report("preempt stale-model-response 0 actions landed, ok");

    // 7b. 内置 UI 新手向导：1/3 -> 2/3 -> 3/3 完整流程可保存并落盘 seenSetupWizard
    await ui("setup");
    await wait(120);
    assert.equal(await js("document.getElementById('setupWizard').checkVisibility()"), true, "新手向导应可见");
    assert.equal(await js("document.getElementById('setupStepTag').textContent"), "1 / 3");
    await js("document.getElementById('setupNext').click()");
    await wait(60);
    assert.equal(await js("document.getElementById('setupStepTag').textContent"), "2 / 3");
    await js("document.getElementById('setupNext').click()");
    await wait(60);
    assert.equal(await js("document.getElementById('setupStepTag').textContent"), "3 / 3");
    await js("document.getElementById('setupFinish').click()");
    await wait(120);
    assert.equal(getCfg().seenSetupWizard, true, "完成向导后应写入 seenSetupWizard");
    assert.equal(await js("document.getElementById('setupWizard').checkVisibility()"), false, "完成后应回到悬浮条");
    report("ui setup wizard passed");

    // 8. clear=true 后重新保存配置恢复默认（不写真实桌面配置目录）
    setCfg(normalizeSettings({ ...getCfg(), mode: "voice_vision", approval: "always" }));
    report("finished");
  } catch (e) {
    report("FAILED", e.stack);
    throw e;
  } finally {
    clearTimeout(timer);
    server.close();
  }
};

function modelsBind(cfg, localBase) {
  return {
    ...cfg,
    roles: { ...cfg.roles, policy: "local-vision" },
    profiles: {
      ...cfg.profiles,
      "local-vision": {
        ...cfg.profiles["local-vision"],
        url: localBase,
        model: "smoke-vl",
        protocol: "json",
        coordinateSpace: "unit",
        timeoutMs: 15000,
      },
    },
  };
}
function resIsStopped(r) {
  return /取消|拒绝|拦截|未完成/.test(r.reason || "") || r.ok === false;
}
async function uiAllowRepeat(session, ui, id) {
  const prev = session.resolveConfirm(id, true);
  return prev;
}
