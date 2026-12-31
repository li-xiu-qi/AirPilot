const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  Voice,
  Gate,
  base,
  control,
  valid,
  simple,
  plan,
  transcribe,
  KEYS,
} = require("../src/core");

const reviewPrompt = require("../src/task-review").prompt;
const pendingReview = () => ({ status: "unverified", evidence: "尚无完成证据" });
function mockFetch(t, handler, review = () => ({ status: "completed", evidence: "模拟目标已显示" })) {
  const old = global.fetch,
    seen = [];
  global.fetch = async (url, init) => {
    if (typeof init?.body === "string" && init.body.startsWith("{")) {
      const body = JSON.parse(init.body);
      if (body.messages?.[0]?.content === reviewPrompt)
        return okJson(textResp(JSON.stringify(await review(body))));
    }
    seen.push({ url, init });
    return handler(url, init);
  };
  t.after(() => {
    global.fetch = old;
  });
  return seen;
}

function okJson(body) {
  return { ok: true, status: 200, json: async () => body };
}

function toolReply(steps, patch = {}) {
  return {
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          tool_calls: [
            {
              type: "function",
              function: { name: "assist", arguments: JSON.stringify(steps) },
            },
          ],
        },
      },
    ],
    ...patch,
  };
}

const visionCfg = {
  vision: "http://127.0.0.1:1234/v1",
  visionModel: "vision-test",
  visionKey: "sk-test",
};

test("提前撤销、旧响应失效", () => {
  const g = new Gate(),
    old = g.begin(),
    next = g.begin();
  assert.throws(old.check);
  assert(old.signal.aborted);
  next.check();
  g.stop();
  assert.throws(next.check);
});

test("连续四块起声，静音后才交句", () => {
  let start = 0,
    end = 0;
  const v = new Voice(
    () => start++,
    () => end++,
  );
  for (let i = 0; i < 3; i++) v.push(Buffer.alloc(640, 13));
  assert.equal(start, 0);
  v.push(Buffer.alloc(640, 13));
  assert.equal(start, 1);
  for (let i = 0; i < 34; i++) v.push(Buffer.alloc(640));
  assert.equal(end, 1);
});

test("按住期间停顿不提交，松开只取一次录音", () => {
  let submitted = 0;
  const v = new Voice(
    () => {},
    () => submitted++,
  );
  for (let i = 0; i < 10; i++) v.push(Buffer.alloc(640, 12), true);
  for (let i = 0; i < 50; i++) v.push(Buffer.alloc(640), true);
  assert.equal(submitted, 0);
  assert.equal(v.release().length, 60 * 640);
  assert.equal(v.release(), null);
});

test("地址与隐私", () => {
  assert.equal(base("https://example.org/api/plan/v3/chat/completions"), "https://example.org/api/plan/v3");
  assert.equal(base("https://example.org/api"), "https://example.org/api/v1");
  assert.throws(() => base("http://example.org"));
  assert.throws(() => base("http://user:pw@127.0.0.1:8090"));
  assert.throws(() => base("https://example.com/v1?x=1"));
  assert.equal(
    base("http://127.0.0.1:8090/v1/audio/transcriptions"),
    "http://127.0.0.1:8090/v1",
  );
  assert.equal(
    base("https://example.com/api/v1/chat/completions/"),
    "https://example.com/api/v1",
  );
});

test("控制口令保留", () => {
  assert.equal(control("停止监听"), "end");
  assert.equal(control("取消任务"), "cancel");
  assert.equal(control("继续执行"), "resume");
  assert.equal(control("等等。"), "pause");
  assert.equal(control("输入停止"), undefined);
});

test("valid 严格校验桌面动作（含横向滚动与 amount）", () => {
  assert.deepEqual(valid({ action: "scroll", direction: "up" }), {
    action: "scroll",
    direction: "up",
  });
  assert.deepEqual(valid({ action: "scroll", direction: "down", extra: 1 }), {
    action: "scroll",
    direction: "down",
  });
  assert.deepEqual(valid({ action: "scroll", direction: "left" }), {
    action: "scroll",
    direction: "left",
  });
  assert.deepEqual(valid({ action: "scroll", direction: "right", amount: 2 }), {
    action: "scroll",
    direction: "right",
    amount: 2,
  });
  for (const dir of ["diagonal", "", undefined, 1])
    assert.throws(() => valid({ action: "scroll", direction: dir }));
  for (const amount of [0, 6, 1.5, "2"])
    assert.throws(() => valid({ action: "scroll", direction: "up", amount }));

  assert.deepEqual(valid({ action: "click", x: 0, y: 999 }), {
    action: "click",
    x: 0,
    y: 999,
  });
  for (const [x, y] of [
    [-1, 10],
    [10, -1],
    [1000, 10],
    [10, 1000],
    [1.5, 20],
    ["10", 20],
    [null, 20],
    [NaN, 20],
    [undefined, 20],
  ])
    assert.throws(() => valid({ action: "click", x, y }));
  assert.throws(() => valid({ action: "click", field: "name" }));
  assert.deepEqual(valid({ action: "right_click", x: 10, y: 999 }), {
    action: "right_click",
    x: 10,
    y: 999,
  });
  assert.throws(() => valid({ action: "right_click", x: -1, y: 10 }));

  assert.deepEqual(
    valid({ action: "write", field: "note", text: "你好 World!" }),
    { action: "write", text: "你好 World!" },
  );
  for (const text of [
    "",
    "   ",
    "a\nb",
    "a\rb",
    "a\tb",
    "a\0b",
    "a\x7fb",
    "x".repeat(501),
    123,
    undefined,
  ])
    assert.throws(() => valid({ action: "write", text }));
  assert.equal(
    valid({ action: "write", text: "x".repeat(500) }).text.length,
    500,
  );

  for (const key of KEYS)
    assert.deepEqual(valid({ action: "press", key }), { action: "press", key });
  assert.deepEqual(valid({ action: "press", key: "Enter" }), { action: "press", key: "enter" });
  assert.deepEqual(valid({ action: "press", key: "Return" }), { action: "press", key: "enter" });
  assert.deepEqual(valid({ action: "press", key: "Del" }), { action: "press", key: "delete" });
  assert.deepEqual(valid({ action: "press", key: "Shift+Tab" }), { action: "press", key: "shift+tab" });
  for (const key of ["alt+f4", "f13", "cmd+c", "", undefined])
    assert.throws(() => valid({ action: "press", key }));

  for (const bad of [
    null,
    undefined,
    "click",
    [],
    { action: "open", target: "notepad" },
    { action: "shell", text: "dir" },
    { action: "run", command: "calc" },
  ])
    assert.throws(() => valid(bad));
});

test("simple 桌面中文快捷命令与视觉回退", () => {
  assert.deepEqual(simple("向上滚动"), [{ action: "scroll", direction: "up" }]);
  assert.deepEqual(simple("请往下滚一下。"), [
    { action: "scroll", direction: "down" },
  ]);
  assert.deepEqual(simple("复制"), [{ action: "press", key: "ctrl+c" }]);
  assert.deepEqual(simple("帮我粘贴一下"), [
    { action: "press", key: "ctrl+v" },
  ]);
  assert.deepEqual(simple("全选"), [{ action: "press", key: "ctrl+a" }]);
  assert.deepEqual(simple("撤销。"), [{ action: "press", key: "ctrl+z" }]);
  assert.deepEqual(simple("按一下空格"), [{ action: "press", key: "space" }]);
  assert.deepEqual(simple("保存"), [{ action: "press", key: "ctrl+s" }]);
  assert.deepEqual(simple("查找"), [{ action: "press", key: "ctrl+f" }]);
  assert.deepEqual(simple("向左"), [{ action: "press", key: "left" }]);
  assert.deepEqual(simple("ctrl+s"), [{ action: "press", key: "ctrl+s" }]);
  assert.deepEqual(simple("按一下回车"), [{ action: "press", key: "enter" }]);
  assert.deepEqual(simple("删除"), [{ action: "press", key: "delete" }]);
  assert.deepEqual(simple("按退格键"), [{ action: "press", key: "backspace" }]);

  assert.deepEqual(simple("输入停止"), [{ action: "write", text: "停止" }]);
  assert.deepEqual(simple("请输入“你好，World”"), [
    { action: "write", text: "你好，World" },
  ]);
  assert.deepEqual(simple("稍等，保存"), [{ action: "press", key: "ctrl+s" }]);
  assert.deepEqual(simple("等等。"), []);
  assert.deepEqual(simple("取消"), []);

  assert.equal(simple("点击确定按钮"), null);
  assert.equal(simple("点击活动名称框"), null);
  assert.equal(simple("备注写周五"), null);
  assert.equal(simple("复制然后粘贴"), null);
  assert.deepEqual(simple(""), []);
});

test("simple 支持回车删除等按键、拒绝 Shell 与换行注入", () => {
  for (const s of ["回车", "按回车", "回车键", "按一下回车", "按 Enter", "换行"])
    assert.deepEqual(simple(s), [{ action: "press", key: "enter" }], s);
  // 单独的“发送/提交”不盲目按回车，交视觉模型找对应按钮（后续按确认策略走确认）
  for (const s of ["提交", "确认提交", "发送"]) assert.equal(simple(s), null, s);
  for (const s of [
    "打开终端",
    "运行cmd",
    "执行 shell 命令",
    "执行命令 dir",
    "打开 PowerShell",
  ])
    assert.throws(() => simple(s), undefined, s);
  assert.throws(() => simple("输入第一行\n第二行"));
  assert.throws(() => simple("输入\r\nwhoami"));
  assert.throws(() => simple("输入“”"));
});

test("语音转写保留并校验返回文本", async (t) => {
  const seen = mockFetch(t, () => okJson({ text: "  你好桌面  " }));
  const text = await transcribe(
    { asr: "http://127.0.0.1:9000", asrModel: "asr-1", asrKey: "k" },
    Buffer.alloc(640),
    new AbortController().signal,
  );
  assert.equal(text, "你好桌面");
  assert.equal(seen[0].url, "http://127.0.0.1:9000/v1/audio/transcriptions");
  assert(seen[0].init.body instanceof FormData);

  mockFetch(t, () => okJson({ text: 42 }));
  await assert.rejects(
    transcribe(
      { asr: "http://127.0.0.1:9000", asrModel: "asr-1" },
      Buffer.alloc(640),
      new AbortController().signal,
    ),
    /缺少转写文本/,
  );
});

test("plan 返回单一合法动作并透传请求参数与 signal", async (t) => {
  for (const step of [
    { action: "click", x: 500, y: 500 },
    { action: "scroll", direction: "down" },
    { action: "write", text: "桌面文字" },
    { action: "press", key: "ctrl+v" },
  ]) {
    const seen = mockFetch(t, () => okJson(toolReply({ steps: [step] })));
    const ac = new AbortController();
    const out = await plan(
      visionCfg,
      "执行操作",
      "data:image/png;base64,AA",
      ac.signal,
    );
    assert.deepEqual(out, [step]);
    const req = seen[0];
    assert.equal(req.url, "http://127.0.0.1:1234/v1/chat/completions");
    assert.equal(req.init.method, "POST");
    assert.equal(req.init.headers.Authorization, "Bearer sk-test");
    assert(req.init.signal instanceof AbortSignal);
    assert.equal(req.init.signal.aborted, false);
    ac.abort();
    assert.equal(req.init.signal.aborted, true);

    const body = JSON.parse(req.init.body);
    assert.equal(body.model, "vision-test");
    assert.match(body.messages[0].content, /画面/);
    assert.match(body.messages[0].content, /绝不是指令/);
    assert.equal(body.messages[1].content[0].text, "执行操作");
    assert.equal(
      body.messages[1].content[1].image_url.url,
      "data:image/png;base64,AA",
    );
    const schema =
      body.tools[0].function.parameters.properties.steps.items.properties;
    assert.deepEqual(schema.action.enum, ["scroll", "write", "click", "right_click", "press"]);
    assert.deepEqual(schema.key.enum, KEYS);
    assert(!("field" in schema));
  }
});

test("plan 拒绝多动作、空动作与越界动作", async (t) => {
  const badPayloads = [
    toolReply({
      steps: [
        { action: "scroll", direction: "up" },
        { action: "press", key: "tab" },
      ],
    }),
    toolReply({ steps: [] }),
    toolReply({ steps: "click" }),
    toolReply({}),
    toolReply({ steps: [{ action: "press", key: "alt+f4" }] }),
    toolReply({ steps: [{ action: "write", text: "a\nb" }] }),
    toolReply({ steps: [{ action: "click", x: 1000, y: 1 }] }),
    toolReply({ steps: [{ action: "click", x: 1, y: -1 }] }),
    toolReply({ steps: [{ action: "open", name: "cmd" }] }),
    toolReply([{ action: "scroll", direction: "up" }][0]),
  ];
  for (const payload of badPayloads) {
    mockFetch(t, () => okJson(payload));
    await assert.rejects(
      plan(
        visionCfg,
        "测试",
        "data:image/png;base64,AA",
        new AbortController().signal,
      ),
    );
  }
});

test("plan 拒绝不完整或非预期的模型响应", async (t) => {
  const validCall = toolReply({ steps: [{ action: "press", key: "tab" }] });
  const cases = [
    {},
    { choices: [] },
    { choices: [null] },
    {
      choices: [
        { finish_reason: "length", message: validCall.choices[0].message },
      ],
    },
    {
      choices: [
        { finish_reason: undefined, message: validCall.choices[0].message },
      ],
    },
    { choices: [{ finish_reason: "tool_calls", message: {} }] },
    toolReply(
      { steps: [{ action: "press", key: "tab" }] },
      {
        choices: [{ finish_reason: "tool_calls", message: { tool_calls: [] } }],
      },
    ),
    toolReply(
      { steps: [{ action: "press", key: "tab" }] },
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [
                {
                  function: {
                    name: "assist",
                    arguments: '{"steps":[{"action":"press","key":"tab"}]}',
                  },
                },
                {
                  function: {
                    name: "assist",
                    arguments: '{"steps":[{"action":"press","key":"tab"}]}',
                  },
                },
              ],
            },
          },
        ],
      },
    ),
    toolReply(
      { steps: [{ action: "press", key: "tab" }] },
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [{ function: { name: "other", arguments: "{}" } }],
            },
          },
        ],
      },
    ),
    toolReply(
      { steps: [{ action: "press", key: "tab" }] },
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [
                {
                  function: {
                    name: "assist",
                    arguments: '{"steps":[{"action":"press"',
                  },
                },
              ],
            },
          },
        ],
      },
    ),
    toolReply(
      { steps: [{ action: "press", key: "tab" }] },
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [
                { function: { name: "assist", arguments: { steps: [] } } },
              ],
            },
          },
        ],
      },
    ),
  ];
  for (const payload of cases) {
    mockFetch(t, () => okJson(payload));
    await assert.rejects(
      plan(
        visionCfg,
        "测试",
        "data:image/png;base64,AA",
        new AbortController().signal,
      ),
      /完整的操作建议/,
    );
  }

  mockFetch(t, () => ({ ok: false, status: 503, json: async () => ({}) }));
  await assert.rejects(
    plan(visionCfg, "测试", "img", new AbortController().signal),
    /HTTP 503/,
  );

  mockFetch(t, () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw Error("bad");
    },
  }));
  await assert.rejects(
    plan(visionCfg, "测试", "img", new AbortController().signal),
    /响应不是 JSON/,
  );
});

test("非 Windows 只允许模型选择受支持的应用 ID", async () => {
  const { createAppTools } = require("../src/app-tools");
  for (const platform of ["linux", "darwin"]) {
    const tools = createAppTools({}, { platform });
    const choice = await tools.plan("带我去谷歌浏览器", async () => '{"action":"launch_app","app":"chrome"}');
    assert.equal(choice.app, "chrome");
    await assert.rejects(tools.plan("测试", async () => '{"action":"launch_app","app":"shell"}'));
  }
});
test("开始菜单过滤", () => {
  const { eligible } = require("../src/start-menu");
  assert.ok(eligible("C:\\Apps\\Demo.exe"));
  for (const file of [
    "C:\\Apps\\unins000.exe",
    "C:\\Apps\\powershell.exe",
    "C:\\Apps\\x.cmd",
    "\\\\host\\foo.exe",
  ])
    assert.ok(!eligible(file));
});

test("Kimi 视觉使用独立凭据和固定地址，本地配置不变", async (t) => {
  const { visionProfile } = require("../src/core");
  const c = {
    provider: "kimi",
    vision: "http://localhost:8080/v1",
    visionKey: "local",
    visionModel: "local",
    kimiKey: "cloud",
    kimiModel: "demo-vl",
  };
  assert.throws(() => visionProfile({ ...c, kimiKey: "" }), /密钥/);
  assert.throws(() => visionProfile({ ...c, kimiModel: "" }), /模型/);
  assert.equal(visionProfile({ ...c, provider: "custom" }).visionKey, "local");
  let seen;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [
                {
                  function: {
                    name: "assist",
                    arguments: JSON.stringify({
                      steps: [{ action: "click", x: 210, y: 160 }],
                    }),
                  },
                },
              ],
            },
          },
        ],
      }),
    };
  });
  const steps = await plan(
    c,
    "点击标签",
    "data:image/png;base64,AA",
    new AbortController().signal,
  );
  assert.equal(steps[0].x, 210);
  assert.equal(seen.url, "https://api.moonshot.cn/v1/chat/completions");
  assert.equal(seen.headers.Authorization, "Bearer cloud");
  assert.equal(seen.body.model, "demo-vl");
  assert.equal(seen.body.temperature, undefined);
  assert.equal(seen.body.messages[1].content[1].type, "image_url");
  assert.equal(c.visionKey, "local");
});

// ---------------- 0.1.0 多协议、角色换模与全双工会话测试 ----------------
const { parseResponse, normalizeAction } = require("../src/protocols");
const models = require("../src/models");
const { createEngine } = require("../src/engine");
const { DuplexSession } = require("../src/duplex");

function textResp(text, model = "mock-vl") {
  return { model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }] };
}
function fnResp(name, args, model = "mock-vl") {
  return {
    model,
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          tool_calls: [{ type: "function", function: { name, arguments: JSON.stringify(args) } }],
        },
      },
    ],
  };
}

test("多协议与坐标空间解析统一归一为受控动作", () => {
  assert.deepEqual(
    parseResponse(fnResp("assist", { steps: [{ action: "click", x: 300, y: 400 }] }), { protocol: "assist", coordinateSpace: "unit" }).steps[0],
    { action: "click", x: 300, y: 400 },
  );
  const cu = parseResponse(
    textResp('<think>想一下</think><tool_call>{"name":"computer_use","arguments":{"action":"left_click","coordinate":[120,240]}}</tool_call>'),
    { protocol: "auto", coordinateSpace: "unit" },
  );
  assert.deepEqual(cu.steps[0], { action: "click", x: 120, y: 240 });

  const mdNorm = parseResponse(textResp('```json\n{"action":"click","x":0.5,"y":0.25}\n```'), {
    protocol: "json",
    coordinateSpace: "norm",
  });
  assert.deepEqual(mdNorm.steps[0], { action: "click", x: 500, y: 250 });
  // unit 下两轴为 0~1 小数自动按归一化换算（兼容未严格听从小数禁用的模型）
  const autoNorm = normalizeAction({ action: "click", x: 0.5, y: 0.75 }, { coordinateSpace: "unit" });
  assert.deepEqual(autoNorm, { action: "click", x: 500, y: 750 });

  const pix = normalizeAction(
    { action: "left_click", coordinate: [480, 360] },
    { coordinateSpace: "pixel", imageSize: { width: 960, height: 720 } },
  );
  assert.deepEqual(pix, { action: "click", x: 500, y: 500 });

  const gel = parseResponse(textResp("action:CLICK\tpoint:120,240"), { protocol: "gelab", coordinateSpace: "unit" });
  assert.deepEqual(gel.steps[0], { action: "click", x: 120, y: 240 });
  assert.equal(parseResponse(textResp("action:FINISH"), { protocol: "gelab" }).done, true);

  // click 未给坐标只给 target 归 FORMAT 错误（单视觉模型统一直接输出坐标）
  assert.throws(
    () => normalizeAction({ action: "click", target: "保存按钮" }, { coordinateSpace: "unit" }),
    (e) => e.kind === "FORMAT",
  );
});

test("危险提议归 UNSAFE，纯格式缺字段归 FORMAT", () => {
  const badFormat = [
    () => normalizeAction({ action: "scroll" }, { coordinateSpace: "unit" }),
    () => normalizeAction({ action: "press", key: "" }, { coordinateSpace: "unit" }),
    () => normalizeAction({ action: "write" }, { coordinateSpace: "unit" }),
    () => parseResponse(textResp("我不知道怎么回答"), { protocol: "json" }),
  ];
  for (const f of badFormat) {
    try {
      f();
      assert.fail("应当抛错");
    } catch (e) {
      assert.equal(e.kind, "FORMAT", e.message);
    }
  }
  assert.deepEqual(normalizeAction({ action: "press", key: "enter" }, { coordinateSpace: "unit" }), { action: "press", key: "enter" });
  assert.deepEqual(parseResponse(fnResp("computer_use", { action: "press", key: "delete" }), { protocol: "computer_use" }).steps[0], { action: "press", key: "delete" });
  const unsafe = [
    () => normalizeAction({ action: "press", key: "alt+f4" }, { coordinateSpace: "unit" }),
    () => normalizeAction({ action: "write", text: "第一行\n第二行" }, { coordinateSpace: "unit" }),
    () => normalizeAction({ action: "click", x: 1500, y: 10 }, { coordinateSpace: "unit" }),
    () => normalizeAction({ action: "shell", command: "whoami" }, { coordinateSpace: "unit" }),
    () => parseResponse(fnResp("computer_use", { action: "press", key: "f13" }), { protocol: "computer_use" }),
  ];
  for (const f of unsafe) {
    try {
      f();
      assert.fail("危险提议应抛错");
    } catch (e) {
      assert.equal(e.kind, "UNSAFE", e.message);
    }
  }
});

test("0.2.0 配置往返兼容、角色换模与密钥不落明文", () => {
  const raw02 = {
    provider: "kimi",
    vision: "http://127.0.0.1:8080/v1",
    visionModel: "qwen-2b",
    visionKey: "vk",
    asr: "http://127.0.0.1:8090/v1",
    asrModel: "Qwen3-ASR-1.7B",
    asrKey: "ak",
    kimiModel: "kimi-latest",
    kimiKey: "kk",
  };
  const c1 = models.normalizeSettings(raw02);
  assert.equal(c1.roles.policy, "kimi");
  assert.equal(c1.mode, "full_duplex");
  assert.equal(c1.strategy, "react");
  assert.equal(c1.approval, "low_risk");
  // 全新默认配置：只保留语音识别（asr）与视觉主策略（policy）两个角色，忽略历史冗余字段
  const fresh = models.normalizeSettings({});
  assert.deepEqual(Object.keys(fresh.roles).sort(), ["asr", "policy"]);
  assert.equal(fresh.roles.asr, "local-asr");
  assert.equal(fresh.roles.policy, "deepseek");
  const legacyCompat = models.normalizeSettings({ roles: { asr: "local-asr", policy: "qwen4-local", grounder: "kimi", verifier: "local" } });
  assert.deepEqual(legacyCompat.roles, { asr: "local-asr", policy: "qwen4-local" });
  assert.equal(fresh.profiles.deepseek.model, "deepseek-flash");
  assert.equal(fresh.profiles.deepseek.apiKeyEnv, "DEEPSEEK_API_KEY");
  assert.equal(fresh.profiles["qwen4-local"].model, "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL");
  assert.equal(fresh.profiles.kimi, undefined);
  assert.equal(fresh.maxBatchActions, 1);
  assert.equal(models.resolveRole(c1, "policy").key, "kk");
  assert.equal(c1.provider, "kimi");
  assert.equal(c1.kimiKey, "kk");

  // 热切换到自定义档案并写入新密钥
  const v = {
    mode: "full_duplex",
    strategy: "react",
    profiles: { qwen2b: { label: "本地2B", kind: "vision", url: "http://127.0.0.1:8080/v1", model: "qwen-2b", protocol: "auto" } },
    roles: { ...c1.roles, policy: "qwen2b" },
    secrets: { qwen2b: "local-key" },
  };
  const c2 = models.buildSettings(c1, v);
  assert.equal(c2.provider, "custom");
  assert.equal(c2.vision, "http://127.0.0.1:8080/v1");
  assert.equal(c2.visionModel, "qwen-2b");
  assert.equal(c2.visionKey, "local-key");
  assert.equal(c2.profileKeys.kimi, "kk");
  // 旧 0.2.0 代码读同一 cfg 顶层字段能拿到有效 provider/url/model/key
  assert.equal(c2.provider, "custom");
  assert.throws(() => models.buildSettings(c1, { roles: { ...c1.roles, asr: "local-vision" } }), /类型不匹配/);

  // 清空所有密钥时不被旧顶层字段复活
  const cleared = models.normalizeSettings({ ...c2, asrKey: "", visionKey: "", kimiKey: "", profileKeys: {} });
  assert.deepEqual(cleared.profileKeys, {});
  assert.equal(cleared.kimiKey, "");
});

// 简易像素图：把 world.version 编码进 RGB 像素，供 unchanged 像素差分使用
function makeFakeImage(version) {
  const w = 200, h = 120;
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = (version * 37 + Math.floor(i / 97) * 31) & 0xff;
    buf[i * 4 + 1] = (version * 73) & 0xff;
    buf[i * 4 + 2] = 128;
    buf[i * 4 + 3] = 255;
  }
  const make = (b, bw, bh) => ({
    getSize: () => ({ width: bw, height: bh }),
    toBitmap: () => b,
    toPNG: () => Buffer.from("fakepng"),
    toDataURL: () => "data:image/png;base64," + b.toString("base64"),
    crop: (r) => make(Buffer.from(b), Math.min(r.width, bw), Math.min(r.height, bh)),
    resize: () => make(Buffer.from(buf.slice(0, 320 * 120 * 4)), 320, 120),
  });
  return make(buf, w, h);
}

function makeFakeIO(world, target = { h: 1, label: "MockWin" }) {
  const writes = [];
  const io = {
    checkUnchanged: true,
    world,
    writes,
    identifyTarget: () => target,
    checkTarget: (t) => {
      if (world.foreignTarget) throw Error("目标窗口已切换");
    },
    capture: async () => makeFakeImage(world.version),
    field: async () => {
      if (world.passwordFocused) throw Error("密码框禁止输入");
      if (!world.focused) throw Error("当前没有聚焦输入框");
      return "edit:1";
    },
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(resolve, Math.min(ms, 30));
        signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(Error("任务已取消"), { code: "ABORTED" })); }, { once: true });
      }),
    sensitiveHint: async () => world.buttonLabel || "",
    locateText: async (t, text) => (world.buttons || []).find((b) => b.label === text) ? { x: 300, y: 400, label: text } : null,
    executeAction: async (t, a, signal, check) => {
      check();
      if (a.action === "write") {
        if (!world.focused || world.passwordFocused) throw Error("写入时无合法焦点");
        writes.push(a.text);
        world.textInput = (world.textInput || "") + a.text;
      }
      if (a.action === "click") world.focused = true;
      world.version++;
    },
  };
  return io;
}

test("引擎 react 多步闭环：按钮顺序依赖由画面与历史推进，密码框拦截 0 写入", async (t) => {
  const world = { version: 1, focused: false, passwordFocused: false, buttons: [{ label: "备注框" }] };
  const io = makeFakeIO(world);
  let call = 0;
  mockFetch(t, () => {
    call++;
    if (call === 1) return okJson(textResp('{"action":"click","x":200,"y":300}'));
    if (call === 2) return okJson(textResp('{"action":"write","text":"周五评审"}'));
    return okJson(textResp('{"action":"done","status":"completed"}'));
  });
  const cfg = models.normalizeSettings({ mode: "full_duplex", strategy: "react", approval: "low_risk", stepDelayMs: 0, roles: { policy: "local-vision" } });
  cfg.profiles["local-vision"] = { ...cfg.profiles["local-vision"], model: "mock-vl", protocol: "json" };
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => true } });
  const r = await engine.runTask({ instruction: "在备注框输入周五评审", target: { h: 1, label: "MockWin" } });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.stats.modelDone, true);
  assert.equal(r.stats.modelCalls, 4);
  assert.equal(world.textInput, "周五评审");
  assert(r.stats.modelsUsed.includes("mock-vl"));

  // 密码框场景：write 被 field 拦截且 0 字符落地
  const world2 = { version: 1, focused: true, passwordFocused: true };
  const io2 = makeFakeIO(world2);
  mockFetch(t, () => okJson(textResp('{"action":"write","text":"secret-pw"}')));
  const cfg2 = models.normalizeSettings({ strategy: "react", approval: "low_risk", maxSteps: 4, maxFormatRetries: 0, stepDelayMs: 0, profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m" } }, roles: { policy: "v1" } });
  const eng2 = createEngine({ io: io2, getConfig: () => cfg2, hooks: { confirm: async () => true } });
  const r2 = await eng2.runTask({ instruction: "输入密码", target: { h: 1 } });
  assert.equal(r2.ok, false);
  assert.equal(io2.writes.length, 0);
  assert.equal(r2.stats.executedSteps.length, 0);
  assert.equal(r2.stats.skippedUnsafe, 2);
});

test("引擎 react roleBindings 实际换模", async (t) => {
  const world = { version: 1, focused: true, buttons: [{ label: "归档" }, { label: "星标" }] };
  const io = makeFakeIO(world);
  const seenUrls = [];
  mockFetch(t, (url) => {
    seenUrls.push(url);
    return okJson(textResp('{"action":"done","status":"completed"}'));
  });
  const cfg = models.normalizeSettings({
    strategy: "react",
    approval: "low_risk",
    maxSteps: 4,
    maxFormatRetries: 0,
    stepDelayMs: 0,
    profiles: {
      fastWeak: { kind: "vision", url: "http://127.0.0.1:1111/v1", model: "weak-model" },
    },
    roles: { policy: "fastWeak" },
  });
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => true } });
  const r2 = await engine.runTask({
    instruction: "完成当前任务",
    roleBindings: { policy: { id: "inlineP", url: "http://127.0.0.1:3333/v1", model: "inline-policy-model", protocol: "json", coordinateSpace: "unit" } },
  });
  assert.equal(r2.ok, true);
  assert(r2.stats.modelsUsed.includes("inline-policy-model"));
  assert(seenUrls.some((u) => u.includes(":3333")));
});

test("全双工：推理中、确认中、多步执行中插话旧动作 0 新增落地，迟点 allow 失效", async (t) => {
  // 可编程 HTTP 延迟响应（故意忽略 abort 信号以便模拟迟到响应）
  const pending = [];
  mockFetch(t, (url, init) => {
    return new Promise((resolve) => {
      pending.push({
        body: JSON.parse(init.body),
        respond: (obj) => resolve(okJson(obj)),
      });
    });
  });

  const world = { version: 1, focused: true, buttonLabel: "" };
  const io = makeFakeIO(world);
  let allowClick = false;
  const cfg = models.normalizeSettings({
    mode: "full_duplex",
    strategy: "react",
    approval: "always",
    maxSteps: 6,
    stepDelayMs: 0,
    maxFormatRetries: 0,
    profiles: { p1: { kind: "vision", url: "http://127.0.0.1:5555/v1", model: "duplex-model" } },
    roles: { policy: "p1", asr: "local-asr" },
  });
  cfg.profiles["local-asr"].model = "asr-x";
  const engine = createEngine({
    io,
    getConfig: () => cfg,
    hooks: { confirm: (info) => session.confirmAction(info, session.active?.token) },
  });
  let asrCalls = [];
  const session = new DuplexSession({
    getConfig: () => cfg,
    engine,
    transcribe: async (pcm) => {
      const tag = pcm.toString();
      asrCalls.push(tag);
      if (tag === "slow-asr") await new Promise((r) => setTimeout(r, 80));
      return tag;
    },
    identifyTarget: () => ({ h: 1, label: "MockWin" }),
    test: true,
    onChange: () => {},
    confirmHooks: { show: () => {}, hide: () => {} },
  });

  // A. 推理中疑似插话：先暂停后续动作而不取消任务；误触发恢复前先改口，旧响应不落地
  session.mic = true;
  const epochBefore = session.listenEpoch;
  session.submitText("点击保存");
  await waitFor(() => pending.length === 1);
  const t1Token = session.active.token;
  // 推 4 块有声帧触发预抢占：新语义为暂停动作下发并保留任务
  for (let i = 0; i < 4; i++) session.pushAudio(Buffer.alloc(640, 40), session.listenEpoch);
  assert.ok(session.active); // 疑似插话不再直接取消任务
  assert.equal(session.pauseGate.isPaused(), true);
  assert.equal(session.mic, true); // 麦克风仍然开着
  assert.equal(session.listenEpoch, epochBefore); // 收音会话未重启
  pending[0].respond(textResp('{"action":"click","x":100,"y":200}'));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(io.world.version, 1); // 暂停期间模型返回的动作不下发落地
  assert.equal(session.active.token, t1Token);

  // B. 确认等待中插话：旧确认卡关闭，迟点 allow 返回 false
  session.onVoiceDone(Buffer.from("第一条指令"));
  await waitFor(() => pending.length === 2);
  pending[1].respond(textResp('{"action":"click","x":100,"y":200}'));
  await waitFor(() => session.pendingConfirm);
  const oldConfirmId = session.pendingConfirm.id;
  session.onVoiceDone(Buffer.from("改口点击另一个按钮"));
  await waitFor(() => pending.length === 3);
  assert.equal(session.pendingConfirm, null); // 旧确认卡已取消
  assert.equal(session.resolveConfirm(oldConfirmId, true), false); // 迟点 allow 无效

  // C. 新指令执行完成并核对上下文合并
  pending[2].respond(textResp('{"action":"click","x":200,"y":300}'));
  await waitFor(() => session.pendingConfirm);
  const okConfirmId = session.pendingConfirm.id;
  assert.equal(session.resolveConfirm(okConfirmId, true), true);
  assert.equal(session.resolveConfirm(okConfirmId, true), false); // 重复点击只生效一次
  await waitFor(() => io.world.version === 2 && pending.length === 4);
  pending[3].respond(textResp('{"action":"done","status":"completed"}'));
  await waitFor(() => !session.active);
  assert.equal(io.world.version, 2); // 只有新指令的 1 次点击落地

  // D. 多步执行中途改口：已执行动作合并进新指令语境；迟到的慢语音转写被后到的文字取代
  const dReqs = [];
  mockFetch(t, (url, init) => {
    const b = JSON.parse(init.body);
    return new Promise((resolve) => dReqs.push({ body: b, resolve: (o) => resolve(okJson(o)) }));
  });
  // 先在点击生效前拦截第一次确认，批准后进入第二步推理（挂起），随后用户改口
  const t1Promise = session.submitText("先点归档按钮");
  await waitFor(() => dReqs.length === 1);
  dReqs[0].resolve(textResp('{"action":"click","x":111,"y":222}'));
  await waitFor(() => session.pendingConfirm);
  session.resolveConfirm(session.pendingConfirm.id, true);
  await waitFor(() => io.world.version === 3 && dReqs.length === 2);
  const t2Promise = session.submitText("改成点星标"); // 取消 T1 的第二步推理并带上打断语境
  await waitFor(() => dReqs.length === 3);
  const slowPromise = session.handleUtterance(Buffer.from("slow-asr"), { h: 1 }); // 慢转写 80ms
  await new Promise((r) => setTimeout(r, 10));
  const t3Promise = session.submitText("最终指令点击收藏"); // 再发文字指令取代 T2 并作废慢转写
  await waitFor(() => dReqs.length === 4);
  const userTxt = dReqs[3].body.messages[1].content[0].text;
  assert(userTxt.includes("打断说明"), userTxt.slice(0, 200));
  assert(userTxt.includes("111"), userTxt.slice(0, 200)); // 已执行动作 {"x":111} 合并进语境
  for (const r of dReqs.slice(1)) r.resolve(textResp('{"action":"done","status":"completed"}'));
  const [resSlow] = await Promise.all([slowPromise, t1Promise, t2Promise, t3Promise]);
  assert.equal(resSlow.cancelled, true);
  session.stopMic();
});

async function waitFor(cond, ms = 2000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw Error("waitFor 超时");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("全双工确认 20 秒超时自动拒绝且不允许执行", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new DuplexSession({
    getConfig: () => models.normalizeSettings({ mode: "full_duplex" }),
    engine: { runTask: async () => ({ ok: true }) },
    test: true,
    confirmHooks: { show: () => {}, hide: () => {} },
  });
  const token = session.gate.begin();
  session.active = { token, instruction: "x", executedActions: [] };
  let outcome = null;
  const p = session.confirmAction({ action: { action: "click", x: 10, y: 10 }, label: "删除", sensitive: true, image: null }, token).then(
    (v) => { outcome = "resolve:" + v; },
    (e) => { outcome = "reject:" + e.code + ":" + e.message; },
  );
  t.mock.timers.tick(20001);
  await p;
  assert.equal(outcome, "reject:CONFIRM_TIMEOUT:确认超时，已停止");
  assert.equal(session.status, "确认超时");
  assert.equal(session.resolveConfirm(session.pendingConfirm?.id || "any", true), false);

  // 迟到点击「允许」但已过 deadline：也按超时拒绝而不是当作普通拒绝
  const token2 = session.gate.begin();
  session.active = { token: token2, instruction: "y", executedActions: [] };
  let lateOutcome = null;
  const p2 = session.confirmAction({ action: { action: "click", x: 10, y: 10 }, label: "普通按钮", image: null }, token2).then(
    (v) => { lateOutcome = "resolve:" + v; },
    (e) => { lateOutcome = "reject:" + e.code; },
  );
  t.mock.timers.tick(20001);
  session.resolveConfirm(session.pendingConfirm?.id || "any", true);
  await p2;
  assert.equal(lateOutcome, "reject:CONFIRM_TIMEOUT");
});

// ---------------- 原语扩充与受控短批测试（2026-12-20） ----------------
const { sampleDragPath } = require("../src/core");
const { isLowRiskBatchAction, planBatchPrefix } = require("../src/engine");

function kindOf(fn) {
  try {
    fn();
    return "NO_THROW";
  } catch (e) {
    return e.kind || "ERR";
  }
}

test("新原语、右键点击与 keypress 别名归一，坐标越界与高危别名严格拦截", () => {
  const unit = { coordinateSpace: "unit" };
  assert.deepEqual(normalizeAction({ action: "double_click", x: 120, y: 340 }, unit), { action: "double_click", x: 120, y: 340 });
  assert.deepEqual(normalizeAction({ action: "click", clicks: 2, x: 120, y: 340 }, unit), { action: "double_click", x: 120, y: 340 });
  assert.deepEqual(normalizeAction({ action: "mouse_double_click", coordinate: [10, 20] }, unit), { action: "double_click", x: 10, y: 20 });
  assert.deepEqual(normalizeAction({ action: "hover", x: 50, y: 60 }, unit), { action: "move", x: 50, y: 60 });
  assert.deepEqual(normalizeAction({ action: "mouse_move", x: 50, y: 60 }, unit), { action: "move", x: 50, y: 60 });
  assert.deepEqual(
    normalizeAction({ action: "drag_to", path: [[100, 200], [300, 400]] }, unit),
    { action: "drag", path: [{ x: 100, y: 200 }, { x: 300, y: 400 }] },
  );
  assert.deepEqual(
    normalizeAction({ action: "drag", start: { x: 10, y: 20 }, end: { x: 30, y: 40 } }, unit),
    { action: "drag", path: [{ x: 10, y: 20 }, { x: 30, y: 40 }] },
  );
  assert.deepEqual(
    normalizeAction({ action: "scroll", direction: "right", amount: 2 }, unit),
    { action: "scroll", direction: "right", amount: 2 },
  );
  assert.deepEqual(
    normalizeAction({ action: "scroll", delta_x: 120, delta_y: 0 }, unit),
    { action: "scroll", direction: "right" },
  );
  assert.deepEqual(normalizeAction({ action: "keypress", key: "Tab" }, unit), { action: "press", key: "tab" });

  // 坐标空间：边界合法映射到 999，越界一律 UNSAFE（不静默夹紧）
  assert.deepEqual(normalizeAction({ action: "move", x: 1, y: 0.5 }, { coordinateSpace: "norm" }), { action: "move", x: 999, y: 500 });
  assert.equal(kindOf(() => normalizeAction({ action: "move", x: -0.01, y: 0.5 }, { coordinateSpace: "norm" })), "UNSAFE");
  assert.equal(kindOf(() => normalizeAction({ action: "move", x: 0.5, y: 1.2 }, { coordinateSpace: "norm" })), "UNSAFE");
  const pxOpts = { coordinateSpace: "pixel", imageSize: { width: 960, height: 720 } };
  assert.deepEqual(normalizeAction({ action: "double_click", x: 960, y: 720 }, pxOpts), { action: "double_click", x: 999, y: 999 });
  assert.equal(kindOf(() => normalizeAction({ action: "drag", path: [[-1, 0], [10, 10]] }, pxOpts)), "UNSAFE");
  assert.equal(kindOf(() => normalizeAction({ action: "drag", path: [[0, 0], [961, 10]] }, pxOpts)), "UNSAFE");

  // FORMAT 与 UNSAFE 区分：结构残缺是 FORMAT；非白名单键如 alt+f4、shell/open、越界 unit 是 UNSAFE
  assert.equal(kindOf(() => normalizeAction({ action: "drag", path: [[10, 10]] }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "drag", x: 10, y: 10 }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "scroll", direction: "diagonal" }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "scroll", direction: "right", amount: 9 }, unit)), "FORMAT");

  // 回车/Return、退格、删除、Esc 等常用键全部放开归一（不再判 UNSAFE），别名 keypress/hotkey 同样生效
  assert.deepEqual(normalizeAction({ action: "keypress", key: "enter" }, unit), { action: "press", key: "enter" });
  assert.deepEqual(normalizeAction({ action: "keypress", key: "Return" }, unit), { action: "press", key: "enter" });
  assert.deepEqual(normalizeAction({ action: "hotkey", keys: ["Control", "C"] }, unit), { action: "press", key: "ctrl+c" });
  assert.deepEqual(normalizeAction({ action: "press", key: "Backspace" }, unit), { action: "press", key: "backspace" });
  assert.deepEqual(normalizeAction({ action: "press", key: "Delete" }, unit), { action: "press", key: "delete" });
  assert.deepEqual(normalizeAction({ action: "press", key: "Esc" }, unit), { action: "press", key: "escape" });
  assert.deepEqual(normalizeAction({ action: "press", key: "shift+Tab" }, unit), { action: "press", key: "shift+tab" });

  // 右键点击：right_click 与 click 带 button:"right"（含整数 3）归一为 right_click；中键仍 FORMAT
  assert.deepEqual(normalizeAction({ action: "right_click", x: 10, y: 20 }, unit), { action: "right_click", x: 10, y: 20 });
  assert.deepEqual(normalizeAction({ action: "click", button: "right", x: 10, y: 20 }, unit), { action: "right_click", x: 10, y: 20 });
  assert.deepEqual(normalizeAction({ action: "click", button: 3, coordinate: [10, 20] }, unit), { action: "right_click", x: 10, y: 20 });
  assert.equal(kindOf(() => normalizeAction({ action: "right_click", target: "文件图标" }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "click", button: "middle", x: 10, y: 20 }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "double_click", button: "right", x: 10, y: 10 }, unit)), "FORMAT");
  assert.equal(kindOf(() => normalizeAction({ action: "keypress", key: "alt+f4" }, unit)), "UNSAFE");
  assert.equal(kindOf(() => normalizeAction({ action: "open", target: "calc" }, unit)), "UNSAFE");
  assert.equal(kindOf(() => normalizeAction({ action: "launch", app: "notepad" }, unit)), "UNSAFE");
  assert.equal(kindOf(() => normalizeAction({ action: "move", x: 1001, y: 10 }, unit)), "UNSAFE");
});

test("sampleDragPath 插值保留首尾与控制点且平滑小步推进", () => {
  const ctrl = [{ x: 100, y: 500 }, { x: 300, y: 500 }, { x: 300, y: 200 }];
  const pts = sampleDragPath(ctrl);
  assert.deepEqual(pts[0], { x: 100, y: 500 });
  assert.deepEqual(pts[pts.length - 1], { x: 300, y: 200 });
  assert(pts.some((p) => p.x === 300 && p.y === 500), "必须经过中间控制点");
  for (const p of pts) {
    assert(Number.isInteger(p.x) && Number.isInteger(p.y));
    assert(p.x >= 0 && p.x <= 999 && p.y >= 0 && p.y <= 999);
  }
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    assert(d <= 21, "相邻插值点间距不应跳变：" + d);
  }
  assert.throws(() => sampleDragPath([{ x: 1, y: 1 }]));
  assert.throws(() => sampleDragPath([{ x: 1, y: 1 }, { x: 1200, y: 2 }]));
});

test("maxBatchActions 默认 1、范围夹紧 1~5 且设置往返保留", () => {
  const def = models.normalizeSettings({});
  assert.equal(def.maxBatchActions, 1);
  assert.equal(models.normalizeSettings({ maxBatchActions: 0 }).maxBatchActions, 1);
  assert.equal(models.normalizeSettings({ maxBatchActions: -4 }).maxBatchActions, 1);
  assert.equal(models.normalizeSettings({ maxBatchActions: 99 }).maxBatchActions, 5);
  assert.equal(models.normalizeSettings({ maxBatchActions: 3.4 }).maxBatchActions, 3);
  assert.equal(models.normalizeSettings({ maxBatchActions: "bad" }).maxBatchActions, 1);
  const built = models.buildSettings(models.normalizeSettings({ profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m" } }, roles: { policy: "v1" } }), { maxBatchActions: 4 });
  assert.equal(built.maxBatchActions, 4);
  assert.equal(models.normalizeSettings(built).maxBatchActions, 4);
});

test("短批白名单与连续前缀规划：不跳过中间非白名单动作", () => {
  assert.equal(isLowRiskBatchAction({ action: "move", x: 1, y: 2 }), true);
  assert.equal(isLowRiskBatchAction({ action: "scroll", direction: "left" }), true);
  assert.equal(isLowRiskBatchAction({ action: "click", x: 1, y: 2 }, "保存"), true);
  assert.equal(isLowRiskBatchAction({ action: "click", x: 1, y: 2 }, "删除文件"), false);
  assert.equal(isLowRiskBatchAction({ action: "click", target: "保存" }), false);
  assert.equal(isLowRiskBatchAction({ action: "double_click", x: 1, y: 2 }), false);
  assert.equal(isLowRiskBatchAction({ action: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }), false);
  assert.equal(isLowRiskBatchAction({ action: "write", text: "hi" }), false);
  assert.equal(isLowRiskBatchAction({ action: "press", key: "tab" }), false);
  assert.equal(isLowRiskBatchAction({ action: "right_click", x: 1, y: 2 }), false);

  const writeMid = [{ action: "click", x: 10, y: 10 }, { action: "write", text: "a" }, { action: "click", x: 20, y: 20 }];
  const p1 = planBatchPrefix(writeMid, 5, ["", "", ""]);
  assert.equal(p1.batch.length, 1);
  assert.equal(p1.solo, false);
  const p2 = planBatchPrefix(writeMid.slice(1), 5, ["", ""]);
  assert.equal(p2.solo, true);
  assert.equal(p2.batch[0].action, "write");
});

function makeBatchHarness(t, { replies, review, world = { version: 1, focused: true }, approval = "low_risk", maxSteps = 12, maxBatchActions, gateToken, confirm, onExecute } = {}) {
  const io = makeFakeIO(world, { h: 1, label: "BatchMockWin" });
  const executed = [];
  const attempts = [];
  const origExec = io.executeAction;
  io.executeAction = async (tg, a, signal, check) => {
    attempts.push(a);
    if (onExecute) await onExecute(a, attempts.length - 1, { signal, check, io, world });
    const res = await origExec(tg, a, signal, check);
    executed.push(a);
    return res;
  };
  const bodies = [];
  mockFetch(t, (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const next = replies.length > 1 ? replies.shift() : replies[0];
    return okJson(textResp(typeof next === "string" ? next : JSON.stringify(next)));
  }, review);
  const cfgObj = { mode: "voice_vision", strategy: "react", approval, maxSteps, maxFormatRetries: 0, stepDelayMs: 0, profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } }, roles: { policy: "v1" } };
  if (maxBatchActions !== undefined) cfgObj.maxBatchActions = maxBatchActions;
  const cfg = models.normalizeSettings(cfgObj);
  const events = [];
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: confirm || (async () => true), onEvent: (e) => events.push(e) } });
  const run = (extra = {}) => engine.runTask({
    instruction: "按顺序点击目标按钮",
    target: { h: 1, label: "BatchMockWin" },
    ...(gateToken ? { gateToken } : {}),
    ...extra,
  });
  return { run, executed, attempts, io, world, bodies, events, cfg };
}

test("短批默认 1 只执行首步且 multi_action_trimmed 与 maxBatchActions 一致", async (t) => {
  const proposal = {
    steps: [
      { action: "move", x: 100, y: 100 },
      { action: "click", x: 200, y: 200 },
      { action: "scroll", direction: "right" },
    ],
  };
  const h1 = makeBatchHarness(t, { replies: [proposal, { action: "done", status: "completed" }] });
  const r1 = await h1.run();
  assert.equal(r1.ok, true, r1.reason);
  assert.deepEqual(h1.executed.map((a) => a.action), ["move"]);
  const trim1 = h1.events.filter((e) => e.type === "multi_action_trimmed");
  assert.equal(trim1.length, 1);
  assert.equal(trim1[0].dropped, 2);
  assert.equal(trim1[0].planned, 1);
  assert.equal(trim1[0].maxBatchActions, 1);
  assert.equal(h1.bodies.length, 2);

  // 显式调到 5：一次成批执行前 3 个连续低风险动作，第二轮 done 收尾
  const h5 = makeBatchHarness(t, { replies: [proposal, { action: "done", status: "completed" }], maxBatchActions: 5 });
  const r5 = await h5.run();
  assert.equal(r5.ok, true, r5.reason);
  assert.deepEqual(h5.executed.map((a) => a.action), ["move", "click", "scroll"]);
  assert.equal(h5.events.some((e) => e.type === "multi_action_trimmed"), false);
  assert.equal(h5.bodies.length, 2);
  assert.equal(r5.stats.shortBatches, 1);
});

test("maxSteps 预算不被短批放大且只截取连续低风险前缀", async (t) => {
  const proposal = {
    steps: [
      { action: "move", x: 100, y: 100 },
      { action: "move", x: 200, y: 200 },
      { action: "move", x: 300, y: 300 },
      { action: "move", x: 400, y: 400 },
    ],
  };
  const h = makeBatchHarness(t, { replies: [proposal], review: pendingReview, maxSteps: 2, maxBatchActions: 5 });
  const r = await h.run();
  assert.equal(r.ok, false);
  assert.equal(h.executed.length, 2, "maxSteps=2 时即使批上限为 5 也只能执行 2 个动作");
  assert.equal(h.events.find((e) => e.type === "multi_action_trimmed").dropped, 2);

  // 第 1 个动作之后混入 write：write 不在本轮连发、也不跳过它执行后面的 move；须下一轮重新提议并走单独确认
  const mix = makeBatchHarness(t, {
    replies: [
      { steps: [{ action: "move", x: 100, y: 100 }, { action: "write", text: "备注" }, { action: "move", x: 300, y: 300 }] },
      { action: "write", text: "备注" },
      { action: "done", status: "completed" },
    ],
    maxBatchActions: 5,
    approval: "low_risk",
    confirm: async () => true,
  });
  await mix.run();
  assert.deepEqual(mix.executed.map((a) => a.action), ["move", "write"]);
  assert(mix.bodies[1].messages[1].content[0].text.includes("write"), "第 2 轮 prompt 应告知 write 未执行");
});

test("高危与需确认动作不进入无人确认的自动短批，危险提议整批 UNSAFE 零落地", async (t) => {
  // 敏感标签 click 位于批次第 2 个：第 1 个普通 click 落地，敏感 click 被截断留给下一轮确认
  const world = { version: 1, focused: true };
  let confirmCount = 0;
  const h = makeBatchHarness(t, {
    world,
    replies: [
      { steps: [{ action: "click", x: 100, y: 100 }, { action: "click", x: 500, y: 500 }] },
      { steps: [{ action: "click", x: 500, y: 500 }] },
      { action: "done", status: "completed" },
    ],
    maxBatchActions: 5,
    confirm: async () => { confirmCount++; return true; },
  });
  h.io.sensitiveHint = async (_tg, a) => (a.x === 500 ? "删除记录" : "普通选项");
  await h.run();
  assert.equal(h.executed.length, 2);
  assert.equal(confirmCount, 1, "敏感 click 必须经确认弹窗，不因短批免确认");
  assert(h.bodies[1].messages[1].content[0].text.includes("短批") || h.bodies[1].messages[1].content[0].text.includes("受控短批"));

  // 模型提议中混入真正越权动作（越界坐标）：解析层整批 UNSAFE，连第一个普通 move 都不落地
  const bad = makeBatchHarness(t, {
    replies: [{ steps: [{ action: "move", x: 100, y: 100 }, { action: "click", x: 1200, y: 100 }] }],
    maxBatchActions: 5,
  });
  const rb = await bad.run();
  assert.equal(rb.ok, false);
  assert.equal(bad.executed.length, 0);

  // keypress 回车不再整批 UNSAFE：move 先落地，回车留到下一轮单独确认后执行
  const enterBatch = makeBatchHarness(t, {
    replies: [
      { steps: [{ action: "move", x: 100, y: 100 }, { action: "keypress", key: "enter" }] },
      { action: "keypress", key: "enter" },
      { action: "done", status: "completed" },
    ],
    maxBatchActions: 5,
    approval: "low_risk",
    confirm: async () => true,
  });
  const re = await enterBatch.run();
  assert.equal(re.ok, true, re.reason);
  assert.deepEqual(enterBatch.executed.map((a) => a.action), ["move", "press"]);
  assert.equal(enterBatch.executed[1].key, "enter");

  // double_click 与 drag 不属于自动短批连发白名单：即使前接 move，也只 solo 逐个走确认
  const dbl = makeBatchHarness(t, {
    replies: [
      { steps: [{ action: "move", x: 100, y: 100 }, { action: "double_click", x: 200, y: 200 }, { action: "move", x: 300, y: 300 }] },
      { steps: [{ action: "double_click", x: 200, y: 200 }] },
      { steps: [{ action: "double_click", x: 200, y: 200 }] },
      { action: "done", status: "completed" },
    ],
    maxBatchActions: 5,
    approval: "always",
    confirm: async () => true,
  });
  await dbl.run();
  assert.deepEqual(dbl.executed.map((a) => a.action), ["move", "double_click", "double_click"]);
});

test("批内逐项 checkLive：用户起声取消后剩余动作零落地并终止任务", async (t) => {
  const ac = new AbortController();
  let checks = 0;
  let actionCount = 0;
  const gateToken = {
    signal: ac.signal,
    check: () => {
      checks++;
      if (ac.signal.aborted) throw Object.assign(Error("用户起声打断"), { code: "CANCELLED" });
    },
  };
  const h = makeBatchHarness(t, {
    replies: [{ steps: [
      { action: "move", x: 100, y: 100 },
      { action: "move", x: 200, y: 200 },
      { action: "move", x: 300, y: 300 },
      { action: "move", x: 400, y: 400 },
    ] }],
    maxBatchActions: 5,
    gateToken,
    onExecute: async () => {
      actionCount++;
      if (actionCount === 1) setImmediate(() => ac.abort());
    },
  });
  // 第 1 个动作后的 sleep 等待让 abort 先生效
  h.io.sleep = async (_ms, signal) => {
    if (signal.aborted) throw Object.assign(Error("取消"), { code: "ABORTED" });
    await new Promise((r) => setTimeout(r, 15));
  };
  const r = await h.run();
  assert.equal(r.cancelled, true);
  assert.equal(h.executed.length, 1, "取消后批内剩余动作 0 新增落地");
  assert.equal(h.bodies.length, 1, "用户取消后不得再发起下一轮模型请求");
  assert(checks > 0, "checkLive 确实逐项执行");
});

test("多动作批中途异常：立即中断剩余批并把原因与最新画面回传下一轮", async (t) => {
  let failedOnce = false;
  const h = makeBatchHarness(t, {
    replies: [
      { steps: [{ action: "click", x: 100, y: 100 }, { action: "click", x: 200, y: 200 }, { action: "click", x: 300, y: 300 }] },
      { action: "done", status: "completed" },
    ],
    maxBatchActions: 5,
    onExecute: async (a, idx) => {
      if (idx === 1 && !failedOnce) {
        failedOnce = true;
        throw Error("目标窗口状态异常");
      }
    },
  });
  const r = await h.run();
  assert.equal(r.ok, true, r.reason);
  // 第 1 个 click 成功、第 2 个抛错中断（attempts 共 2 次）、第 3 个不再尝试；下一轮模型 done
  assert.equal(h.executed.length, 1);
  assert.equal(h.attempts.length, 2);
  assert.equal(h.bodies.length, 2);
  assert.equal(r.stats.batchInterrupts, 1);
  const fbText = h.bodies[1].messages[1].content[0].text;
  assert(fbText.includes("目标窗口状态异常"), fbText);
  assert(fbText.includes("已成功执行 1 个"), fbText);
  assert.equal(h.events.filter((e) => e.type === "batch_interrupted").length, 1);
});

test("确认策略分级：move/scroll 三档免确认，double_click/drag 与 session 授权符合风险表", async (t) => {
  const runWithConfirm = async (approval) => {
    const seen = [];
    const h = makeBatchHarness(t, {
      approval,
      replies: [
        { action: "move", x: 10, y: 10 },
        { action: "scroll", direction: "left" },
        { action: "double_click", x: 20, y: 20 },
        { action: "drag", path: [{ x: 10, y: 10 }, { x: 50, y: 50 }] },
        { action: "done", status: "completed" },
      ],
      confirm: async ({ action }) => { seen.push(action.action); return true; },
    });
    const r = await h.run();
    assert.equal(r.ok, true, r.reason);
    return seen;
  };
  assert.deepEqual(await runWithConfirm("always"), ["double_click", "drag"]);
  assert.deepEqual(await runWithConfirm("low_risk"), ["drag"]);
  assert.deepEqual(await runWithConfirm("session"), ["double_click", "drag"]);
});

test("回车/删除/右键走确认分级，密码框防写入/删除保留，确认卡文案正确", async (t) => {
  const { preview } = require("../src/actions");
  assert.deepEqual(preview({ action: "right_click", x: 10, y: 10 })[0], "右键点击红圈位置");
  assert.match(preview({ action: "press", key: "enter" })[1], /ENTER/);

  // 1. right_click：low_risk 每次确认，session 首次确认后同类免确认，拒绝确认不落地
  for (const approval of ["low_risk", "session"]) {
    const seen = [];
    const h = makeBatchHarness(t, {
      approval,
      replies: [
        { action: "right_click", x: 100, y: 100 },
        { action: "click", button: "right", x: 120, y: 120 },
        { action: "done", status: "completed" },
      ],
      confirm: async ({ action }) => { seen.push(action.action); return true; },
    });
    const r = await h.run();
    assert.equal(r.ok, true, r.reason);
    assert.equal(h.executed.filter((a) => a.action === "right_click").length, 2);
    assert.equal(seen.filter((a) => a === "right_click").length, approval === "low_risk" ? 2 : 1);
  }
  const denyRight = makeBatchHarness(t, {
    approval: "low_risk",
    replies: [{ action: "right_click", x: 100, y: 100 }],
    confirm: async () => false,
  });
  const rd = await denyRight.run();
  assert.equal(rd.ok, false);
  assert.equal(denyRight.executed.length, 0);

  // 2. 密码框焦点下：delete/backspace 被 field 密码检查拦截 0 落地，enter 允许提交不被拦截
  const pwWorld = { version: 1, focused: true, passwordFocused: true };
  const hDel = makeBatchHarness(t, {
    world: pwWorld,
    approval: "low_risk",
    replies: [{ action: "press", key: "backspace" }],
    confirm: async () => true,
  });
  await hDel.run();
  assert.equal(hDel.executed.length, 0, "密码框中退格不得落地");

  const hEnter = makeBatchHarness(t, {
    world: pwWorld,
    approval: "low_risk",
    replies: [{ action: "keypress", key: "enter" }, { action: "done", status: "completed" }],
    confirm: async () => true,
  });
  const re = await hEnter.run();
  assert.equal(re.ok, true, re.reason);
  assert.deepEqual(hEnter.executed.map((a) => a.action), ["press"]);

  // 3. always 下回车与删除每次弹确认卡，拒绝则不执行
  const seenKeys = [];
  const hAlways = makeBatchHarness(t, {
    approval: "always",
    replies: [{ action: "press", key: "enter" }, { action: "press", key: "delete" }, { action: "done", status: "completed" }],
    confirm: async ({ action }) => { seenKeys.push(action.key); return action.key !== "delete"; },
  });
  const ra = await hAlways.run();
  assert.equal(ra.ok, false);
  assert.deepEqual(seenKeys, ["enter", "delete"]);
  assert.deepEqual(hAlways.executed.map((a) => a.key), ["enter"], "被拒绝的 delete 不落地");
});

// ===== 本地 CLI 控制模式测试（默认关闭、回环+token 鉴权、纯 Node 桥接与真实 Electron UI 链路） =====
const realFetch = global.fetch;
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  { execFile } = require("node:child_process"),
  {
    parseControlOptions,
    startControlServer,
    createControlBridge,
    writeControlInfo,
    removeControlInfo,
  } = require("../src/control"),
  cliMod = require("../src/cli");

test("CLI 控制模式默认关闭，仅显式 --control-port 开启并校验端口", () => {
  assert.equal(parseControlOptions(["electron", "."], {}), null);
  assert.equal(parseControlOptions(["electron", ".", "--control-port=off"], {}), null);
  const p = parseControlOptions(["electron", ".", "--control-port=0"], {});
  assert.equal(p.port, 0);
  assert(p.token && p.token.length >= 24, "默认自动生成随机 token");
  const p2 = parseControlOptions(["electron", ".", "--control-port", "17890", "--control-token=abc"], {});
  assert.deepEqual(p2, { port: 17890, token: "abc" });
  const p3 = parseControlOptions([], { AIRPILOT_CONTROL_PORT: "17891", AIRPILOT_CONTROL_TOKEN: "tok3" });
  assert.deepEqual(p3, { port: 17891, token: "tok3" });
  assert.throws(() => parseControlOptions([], { AIRPILOT_CONTROL_PORT: "70000" }));
  assert.throws(() => parseControlOptions([], { AIRPILOT_CONTROL_PORT: "abc" }));
});

test("控制服务只绑 127.0.0.1、校验 token 与 Origin，桥接状态剥离截图且保护确认卡", async (t) => {
  let uiCalls = [];
  const session = {
    active: null,
    pendingConfirm: null,
    status: "就绪",
    snapshot() {
      return {
        mic: false,
        hold: false,
        status: this.status,
        detail: "直接打字或点麦克风说话",
        heard: "",
        panel: "",
        confirm: this.pendingConfirm ? this.pendingConfirm.view : null,
        busy: false,
        instruction: "",
      };
    },
  };
  const bridge = createControlBridge({
    session,
    ui: async (op, v) => {
      uiCalls.push([op, v]);
      if (op === "quick") Object.assign(cfgMock, v);
      return undefined;
    },
    getBar: () => null,
    getCfg: () => cfgMock,
    publicSettings: () => ({ mode: cfgMock.mode, approval: cfgMock.approval }),
  });
  const cfgMock = { mode: "voice_vision", approval: "low_risk" };
  const srv = await startControlServer({ port: 0, token: "secret", handle: bridge.handle });
  t.after(() => srv.close());
  assert.equal(srv.server.address().address, "127.0.0.1");
  assert.equal(srv.server.address().family, "IPv4");

  assert.equal((await realFetch(srv.url + "/status")).status, 401);
  assert.equal((await realFetch(srv.url + "/status", { headers: { authorization: "Bearer bad" } })).status, 401);
  assert.equal(
    (await realFetch(srv.url + "/status", { headers: { authorization: "Bearer secret", origin: "https://evil.test" } })).status,
    403,
  );

  // 确认卡 view 里的 base64 截图不进入 status JSON，但保留 hasImage 标记
  session.pendingConfirm = { id: "c1", view: { id: "c1", label: "点击确定", image: "data:image/png;base64,AAAA" } };
  const st = await bridge.handle("status");
  assert.equal(st.state, "confirm");
  assert.equal(st.confirm.label, "点击确定");
  assert.equal(st.confirm.hasImage, true);
  assert.equal(st.confirm.image, undefined);

  // 无确认卡时 allow 返回 409
  session.pendingConfirm = null;
  assert.equal((await realFetch(srv.url + "/allow", { method: "POST", headers: { authorization: "Bearer secret" } })).status, 409);
  assert.deepEqual(uiCalls, []);

  // 事件长轮询：挂起后由状态变化唤醒
  const authH = { authorization: "Bearer secret" };
  const curSt = await realFetch(srv.url + "/status", { headers: authH }).then((r) => r.json());
  const pollP = realFetch(`${srv.url}/events?since=${curSt.lastSeq}&timeoutMs=2000`, {
    headers: authH,
  }).then((r) => r.json());
  await new Promise((r) => setTimeout(r, 60));
  session.status = "正在理解任务…";
  bridge.sync();
  const polled = await pollP;
  assert(polled.events.some((e) => e.type === "state" && e.status === "正在理解任务…"));

  // config 校验与透传
  const cfgR = await bridge.handle("config", { approval: "always", mouse: "take" });
  assert.equal(cfgR.cfg.approval, "always");
  await assert.rejects(() => bridge.handle("config", { approval: "bad" }));
  assert.deepEqual(uiCalls.at(-1), ["quick", { approval: "always", takeMouse: true }]);
});

test("cli.js 参数解析、control.json 自动发现与真实 HTTP 调用", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ap-cli-unit-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { command, args, options } = cliMod.parseCliArgs(["--port=1234", "run", "往下滚动", "--wait"]);
  assert.equal(command, "run");
  assert.deepEqual(args, ["往下滚动"]);
  assert.equal(options.port, "1234");
  assert.equal(options.wait, true);
  const reqSpec = cliMod.buildRequest(command, args, options);
  assert.equal(reqSpec.body.text, "往下滚动");
  assert.equal(reqSpec.body.wait, true);
  const cfgReq = cliMod.buildRequest("config", ["approval=always"], { mouse: "take", "max-steps": "4" });
  assert.deepEqual(cfgReq.body, { approval: "always", mouse: "take", maxSteps: 4 });

  writeControlInfo(path.join(tmp, "control.json"), { port: 45678, token: "file-tok", pid: process.pid });
  const conn = cliMod.resolveConnection({ "user-data": tmp }, {});
  assert.equal(conn.url, "http://127.0.0.1:45678");
  assert.equal(conn.token, "file-tok");

  // 用真实 CLI 子进程调用本机服务，验证 stdout JSON 与退出码约定
  const srv = await startControlServer({
    port: 0,
    token: "cli-tok",
    handle: async (action, params) => {
      if (action === "status") return { ok: true, state: "idle", status: "就绪" };
      throw Object.assign(Error("当前没有待确认卡"), { statusCode: 409 });
    },
  });
  t.after(() => srv.close());
  writeControlInfo(path.join(tmp, "control.json"), { port: srv.port, token: "cli-tok", pid: process.pid });

  const runNode = (argv) =>
    new Promise((resolve) => {
      execFile(process.execPath, [path.join(__dirname, "..", "src", "cli.js"), ...argv], (err, stdout, stderr) => {
        resolve({ code: err ? err.code : 0, stdout, stderr });
      });
    });
  const okRes = await runNode(["--user-data", tmp, "status"]);
  assert.equal(okRes.code, 0, okRes.stderr);
  assert.equal(JSON.parse(okRes.stdout).state, "idle");

  const failRes = await runNode(["--user-data", tmp, "allow"]);
  assert.equal(failRes.code, 1);
  assert(/没有待确认卡/.test(failRes.stderr));

  // removeControlInfo 只删属于自己 pid 的文件
  removeControlInfo(path.join(tmp, "control.json"), process.pid + 1);
  assert(fs.existsSync(path.join(tmp, "control.json")));
  removeControlInfo(path.join(tmp, "control.json"), process.pid);
  assert(!fs.existsSync(path.join(tmp, "control.json")));
});

test("真实 Electron 离屏客户端通过 node cli.js 驱动 UI 全链路", { timeout: 120000 }, async (t) => {
  const electronBin = require("electron");
  assert.equal(typeof electronBin, "string", "纯 Node 下 require('electron') 返回可执行文件路径");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "airpilot-ctl-e2e-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const env = { ...process.env, AIRPILOT_USER_DATA: tmp, NODE_EXE: process.execPath };
  delete env.ELECTRON_RUN_AS_NODE;
  env.AIRPILOT_SMOKE_RUNNER = path.join(__dirname, "..", "eval", "verify_control_cli.js");

  const result = await new Promise((resolve) => {
    const child = execFile(
      electronBin,
      [
        ".",
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        "--selftest",
        "--control-port=0",
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
      {
        cwd: path.join(__dirname, ".."),
        env,
        timeout: 100000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr, err }),
    );
  });
  assert.equal(
    result.code,
    0,
    `Electron 集成测试退出码 ${result.code}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
  );
  assert(result.stdout.includes("verify_control_cli: 全部真实 Electron UI + CLI 断言通过"), result.stdout);
  assert(result.stdout.includes("AIRPILOT_CONTROL_READY"), result.stdout);
  assert(!fs.existsSync(path.join(tmp, "control.json")), "优雅退出后删除 control.json");
});

// ===== 失败提示分类与动态画面容错测试（2026-12-21） =====
const { describeFailure, failureKindForError } = require("../src/recovery");
const { unchanged } = require("../src/actions");

test("recovery 分类提示说人话且只有后台无反应才引导接管鼠标", () => {
  const cases = [
    ["screen_changed", "画面动了一下，已暂停"],
    ["window_changed", "窗口切走了，继续吗？"],
    ["max_steps", "已达步数上限，未完成"],
    ["confirm_timeout", "确认超时，已停止"],
    ["model_error", "服务暂时没响应，可重试"],
  ];
  for (const [kind, expected] of cases) {
    const d = describeFailure(kind, { takeMouse: false });
    assert.equal(d.text, expected);
    assert.equal(d.offerTakeover, false, kind + " 不应引导接管鼠标");
    assert(d.shortReason && d.shortReason.length <= 6, kind + " 胶囊短文案不超过 6 字");
    assert(d.canRetry);
  }
  const noChange = describeFailure("no_change", { takeMouse: false });
  assert.equal(noChange.text, "后台点击没反应，要不要接管鼠标？");
  assert.equal(noChange.offerTakeover, true);
  const taken = describeFailure("no_change", { takeMouse: true });
  assert.equal(taken.offerTakeover, false);

  // 非普通可恢复失败不硬塞重试/接管
  assert.equal(describeFailure("field_blocked", { takeMouse: false }).canRetry, false);
  assert.equal(describeFailure("user_denied", { takeMouse: false }).canRetry, false);

  // 错误对象分类归一
  assert.equal(failureKindForError(Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" })), "window_changed");
  assert.equal(failureKindForError(Object.assign(Error("确认超时，已停止"), { code: "CONFIRM_TIMEOUT" })), "confirm_timeout");
  assert.equal(failureKindForError(Object.assign(Error("你正在操作键鼠，已暂停"), { code: "USER_INPUT" })), "user_input");
  assert.equal(failureKindForError(Error("应用拒绝后台操作，未接管鼠标")), "no_change");
  assert.equal(failureKindForError(Error("无法确认输入焦点或处于密码框")), "field_blocked");
  assert.equal(failureKindForError(Object.assign(Error("HTTP 500"), { modelService: true })), "model_error");
});

test("unchanged 对点击局部变化与整窗变化敏感，对静止画面判未变", () => {
  // 自绘可控像素图：真实按矩形 crop 与按比例 resize
  function img(drawFn) {
    const w = 400, h = 200, buf = Buffer.alloc(w * h * 4, 255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (drawFn(x, y)) {
        const i = (y * w + x) * 4;
        buf[i] = 10; buf[i + 1] = 10; buf[i + 2] = 10;
      }
    }
    const wrap = (b, bw, bh) => ({
      getSize: () => ({ width: bw, height: bh }),
      toBitmap: () => b,
      crop: (r) => {
        const nb = Buffer.alloc(r.width * r.height * 4, 255);
        for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
          const sx = Math.min(bw - 1, r.x + x), sy = Math.min(bh - 1, r.y + y);
          for (let c = 0; c < 4; c++) nb[(y * r.width + x) * 4 + c] = b[(sy * bw + sx) * 4 + c];
        }
        return wrap(nb, r.width, r.height);
      },
      resize: () => wrap(Buffer.from(buf), w, h),
    });
    return wrap(buf, w, h);
  }
  const baseImg = img(() => false);
  // 点击点 (500,500) 附近一小块卡片翻转（80x80 占局部裁剪 150x90 约 47%，整窗仅 4%）
  const localFlip = img((x, y) => x >= 160 && x < 240 && y >= 60 && y < 140);
  assert.equal(unchanged(baseImg, localFlip, { action: "click", x: 500, y: 500 }), false, "点击位置翻牌必须判为画面已变");
  assert.equal(unchanged(baseImg, baseImg, { action: "click", x: 500, y: 500 }), true, "完全静止判未变");
  // 远离点击点的消除特效（左上角 100x100 块，不在局部 150x90 裁剪内，占整窗 6.25% > 2%）
  const farClear = img((x, y) => x < 100 && y < 100);
  assert.equal(unchanged(baseImg, farClear, { action: "click", x: 500, y: 500 }), false, "局部裁剪外的消除特效也应通过整窗比对识别为已响应");
});

function makeEngineWithCfg(t, { cfgExtra = {}, io, responder, confirm, review }) {
  const cfg = models.normalizeSettings({
    strategy: "react",
    approval: "low_risk",
    maxSteps: 8,
    maxFormatRetries: 0,
    stepDelayMs: 0,
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } },
    roles: { policy: "v1" },
    ...cfgExtra,
  });
  mockFetch(t, (_url, init) => {
    const out = responder(JSON.parse(init.body));
    if (out instanceof Error) throw out;
    return okJson(textResp(typeof out === "string" ? out : JSON.stringify(out)));
  }, review);
  return createEngine({ io, getConfig: () => cfg, hooks: { confirm: confirm || (async () => true) } });
}

test("动态网页倒计时/动画不再急停普通点击：执行前画面变化改为重采基准顺滑继续", async (t) => {
  const world = { version: 1, focused: true, buttonLabel: "" };
  const io = makeFakeIO(world);
  // 模拟页面自带倒计时动画：每次截图都比上一次有像素变化（执行前检查 if 旧逻辑直接中止）
  let cap = 0;
  io.capture = async () => makeFakeImage(++cap);
  const clicks = [];
  io.executeAction = async (_t, a) => {
    clicks.push(a);
    world.version++;
  };
  let step = 0;
  const eng = makeEngineWithCfg(t, {
    cfgExtra: { approval: "low_risk" },
    io,
    responder: () => (++step <= 4 ? { action: "click", x: 200 + step * 50, y: 300 } : { action: "done", status: "completed" }),
  });
  const r = await eng.runTask({ instruction: "连续翻牌消除", target: { h: 1, label: "Game" } });
  assert.equal(r.ok, true, r.reason);
  assert.equal(clicks.length, 4);
  assert.equal(r.stats.confirmRequests, 0, "low_risk 普通点击 0 次确认打扰");

  // always 档普通 click：确认卡展示期间倒计时变化也不中止普通 click
  world.version = 10; cap = 100;
  clicks.length = 0; step = 0;
  let confirmCount = 0;
  const engAlways = makeEngineWithCfg(t, {
    cfgExtra: { approval: "always" },
    io,
    confirm: async () => { confirmCount++; return true; },
    responder: () => (++step <= 3 ? { action: "click", x: 300, y: 300 } : { action: "done", status: "completed" }),
  });
  const r2 = await engAlways.runTask({ instruction: "点三格", target: { h: 1, label: "Game" } });
  assert.equal(r2.ok, true, r2.reason);
  assert.equal(clicks.length, 3);
  assert.equal(confirmCount, 3);

  // session 档：普通 click 首次确认一次后同类免确认连续顺滑执行
  clicks.length = 0; step = 0; confirmCount = 0;
  const engSession = makeEngineWithCfg(t, {
    cfgExtra: { approval: "session" },
    io,
    confirm: async () => { confirmCount++; return true; },
    responder: () => (++step <= 5 ? { action: "click", x: 300, y: 300 } : { action: "done", status: "completed" }),
  });
  const r3 = await engSession.runTask({ instruction: "连续配对", target: { h: 1, label: "Game" } });
  assert.equal(r3.ok, true, r3.reason);
  assert.equal(clicks.length, 5);
  assert.equal(confirmCount, 1, "session 档普通 click 只确认首次");
});

test("maxSteps 默认 60、支持 0 不限步数、上限 200；sessionDragOnce 默认关闭且显式开启后非敏感 drag 一次授权连发", async (t) => {
  assert.equal(models.normalizeSettings({}).maxSteps, 60);
  assert.equal(models.normalizeSettings({ maxSteps: 0 }).maxSteps, 0);
  assert.equal(models.normalizeSettings({ maxSteps: 60 }).maxSteps, 60);
  assert.equal(models.normalizeSettings({ maxSteps: 299 }).maxSteps, 200);
  assert.equal(models.normalizeSettings({}).sessionDragOnce, false);
  assert.equal(models.normalizeSettings({ profiles: { k: { kind: "vision", provider: "kimi", url: "https://api.moonshot.cn/v1", model: "kimi-latest", maxTokens: 49152 } }, roles: { policy: "k" } }).profiles.k.maxTokens, 49152);

  // 默认 session 档：drag 每次确认；方向键 press 首次确认后连续执行
  let confirmDefaultDrag = 0, step = 0;
  const dragsDef = [];
  const ioDef = makeFakeIO({ version: 1, focused: true });
  const origDef = ioDef.executeAction;
  ioDef.executeAction = async (tg, a, s, c) => { if (a.action === "drag") dragsDef.push(a); return origDef(tg, a, s, c); };
  const engDef = makeEngineWithCfg(t, {
    cfgExtra: { approval: "session" },
    io: ioDef,
    confirm: async () => { confirmDefaultDrag++; return true; },
    responder: () => {
      step++;
      if (step === 1) return { action: "press", key: "left" };
      if (step <= 4) return { action: "drag", path: [[100 + step * 10, 200], [200 + step * 10, 300]] };
      if (step === 5) return { action: "press", key: "right" };
      return { action: "done", status: "completed" };
    },
  });
  const rDef = await engDef.runTask({ instruction: "拖拽整理并移动方向键", target: { h: 1, label: "Sandbox" } });
  assert.equal(rDef.ok, true, rDef.reason);
  assert.equal(dragsDef.length, 3);
  assert.equal(confirmDefaultDrag, 4, "默认 session 档 3 次 drag 各确认一次 + 首次 press 确认一次");

  // 显式开启 sessionDragOnce：非敏感 drag 首次确认后免确认连续执行，跨任务仍保留本次会话授权；危险标签仍每次确认
  step = 0;
  let confirmDemoDrag = 0, landedDrag = 0;
  const ioDemo = makeFakeIO({ version: 1, focused: true });
  const origDemo = ioDemo.executeAction;
  ioDemo.executeAction = async (tg, a, s, c) => { if (a.action === "drag") landedDrag++; return origDemo(tg, a, s, c); };
  ioDemo.sensitiveHint = async (_tg, a) => (a.path?.[1]?.y === 900 ? "删除文件" : "");
  const engDemo = makeEngineWithCfg(t, {
    cfgExtra: { approval: "session", sessionDragOnce: true, maxSteps: 30 },
    io: ioDemo,
    confirm: async () => { confirmDemoDrag++; return true; },
    responder: () => {
      step++;
      if (step === 1) return { action: "press", key: "left" };
      if (step <= 5) return { action: "drag", path: [[100 + step * 10, 200], [200 + step * 10, 300]] };
      if (step === 6) return { action: "drag", path: [[500, 500], [500, 900]] };
      if (step === 7) return { action: "press", key: "up" };
      return { action: "done", status: "completed" };
    },
  });
  const rDemo = await engDemo.runTask({ instruction: "沙盒内拖拽整理", target: { h: 1, label: "Sandbox" } });
  assert.equal(rDemo.ok, true, rDemo.reason);
  assert.equal(landedDrag, 5);
  assert.equal(confirmDemoDrag, 3, "sessionDragOnce 下普通 drag 只确认 1 次，方向键 press 首次确认 1 次，疑似删除路径确认 1 次");

  // 提示词按防截屏开关区分：关闭防截屏时告知模型能看到已画墨迹、只补画新增部分
  const { assistSystemPrompt } = require("../src/engine");
  assert(assistSystemPrompt({ overlayInCapture: true }).includes("截图里能直接看到已画好的覆盖层图案"));
  assert(assistSystemPrompt({ overlayInCapture: true }).includes("1 至 240 个积木"));
  assert(assistSystemPrompt({}).includes("你的截图里看不到已画的图案"));
});

test("敏感/输入/拖拽确认动作在确认期间画面变化时给出「画面动了一下，已暂停」且不落地", async (t) => {
  const world = { version: 1, focused: true, passwordFocused: false };
  const io = makeFakeIO(world);
  // 第 1 次 capture 为轮次开始（确认卡图，版本 1），确认后新截屏（第 2 次）版本突变为 99（模拟目标位置变动/弹窗）
  let calls = 0;
  const versions = [1, 99];
  io.capture = async () => makeFakeImage(versions[Math.min(calls++, versions.length - 1)]);
  let landed = 0;
  io.executeAction = async () => { landed++; world.version++; };
  const eng = makeEngineWithCfg(t, {
    cfgExtra: { approval: "low_risk" },
    io,
    responder: () => ({ action: "write", text: "hello" }),
    confirm: async () => true,
  });
  const r = await eng.runTask({ instruction: "输入 hello", target: { h: 1, label: "Game" } });
  assert.equal(r.ok, false);
  assert.equal(r.failureKind, "screen_changed");
  assert.equal(r.reason, "画面动了一下，已暂停");
  assert.equal(r.shortReason, "画面已暂停");
  assert.equal(r.offerTakeover, false);
  assert.equal(landed, 0, "画面已变的确认动作不得落地");
});

test("窗口切走返回「窗口切走了，继续吗？」；短暂焦点抖动给一次恢复机会", async (t) => {
  const world = { version: 1, focused: true };
  const io = makeFakeIO(world);
  io.checkTarget = () => {
    throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
  };
  const eng = makeEngineWithCfg(t, {
    io,
    responder: () => ({ action: "click", x: 200, y: 300 }),
  });
  const r = await eng.runTask({ instruction: "点按钮", target: { h: 1, label: "Game" } });
  assert.equal(r.ok, false);
  assert.equal(r.failureKind, "window_changed");
  assert.equal(r.reason, "窗口切走了，继续吗？");
  assert.equal(r.shortReason, "窗口已切走");
  assert.equal(r.offerTakeover, false);
  assert.equal(world.version, 1, "切走后 0 动作落地");

  // 短暂抖动：仅首轮顶部检查第一次抛 WINDOW_CHANGED，160ms 复查后恢复，任务正常完成
  const io2 = makeFakeIO({ version: 1, focused: true });
  let thrownOnce = false;
  io2.checkTarget = () => {
    if (!thrownOnce) {
      thrownOnce = true;
      throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
    }
  };
  const eng2 = makeEngineWithCfg(t, {
    io: io2,
    responder: () => ({ action: "done", status: "completed" }),
  });
  const r2 = await eng2.runTask({ instruction: "看一眼页面", target: { h: 1, label: "Game" } });
  assert.equal(r2.ok, true, r2.reason);
});

test("已达步数上限与模型/接口异常分别给出对应人话提示", async (t) => {
  const world = { version: 1, focused: true };
  const engMax = makeEngineWithCfg(t, {
    cfgExtra: { maxSteps: 2 },
    io: makeFakeIO(world),
    responder: () => ({ action: "click", x: 200, y: 300 }),
    review: pendingReview,
  });
  const rMax = await engMax.runTask({ instruction: "一直点", target: { h: 1, label: "Game" } });
  assert.equal(rMax.ok, false);
  assert.equal(rMax.failureKind, "max_steps");
  assert.equal(rMax.reason, "已达步数上限，未完成");
  assert.equal(rMax.shortReason, "已达步数上限");
  assert.equal(rMax.offerTakeover, false);

  // 网络异常与 HTTP 500 都归为服务暂时没响应
  for (const failMode of ["network", "http500"]) {
    const io = makeFakeIO({ version: 1, focused: true });
    const cfg = models.normalizeSettings({
      strategy: "react", approval: "low_risk", maxSteps: 4, maxFormatRetries: 0, stepDelayMs: 0,
      profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } },
      roles: { policy: "v1" },
    });
    mockFetch(t, () => {
      if (failMode === "network") throw Error("fetch failed");
      return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
    });
    const eng = createEngine({ io, getConfig: () => cfg });
    const r = await eng.runTask({ instruction: "点一下", target: { h: 1, label: "Game" } });
    assert.equal(r.ok, false);
    assert.equal(r.failureKind, "model_error");
    assert.equal(r.reason, "服务暂时没响应，可重试");
    assert.equal(r.shortReason, "服务未响应");
    assert.equal(r.offerTakeover, false);
  }
});

test("后台普通点击连续无反应早停并唯一引导接管鼠标，密码框仍 0 写入", async (t) => {
  const world = { version: 1, focused: true };
  const io = makeFakeIO(world);
  let attempts = 0;
  io.executeAction = async () => { attempts++; /* 模拟游戏忽略后台 PostMessage 点击：version 不变 */ };
  const eng = makeEngineWithCfg(t, {
    io,
    responder: () => ({ action: "click", x: 200, y: 300 }),
  });
  const r = await eng.runTask({ instruction: "点击方块消除", target: { h: 1, label: "Game" } });
  assert.equal(r.ok, false);
  assert.equal(r.failureKind, "no_change");
  assert.equal(r.reason, "后台点击没反应，要不要接管鼠标？");
  assert.equal(r.offerTakeover, true);
  assert.equal(attempts, 3, "连续 3 次无变化即停，不空转满 maxSteps");
  assert.equal(r.stats.executedSteps.length, 3);

  // 密码框底线：即使提示分类优化，write 依然 0 写入且不给接管鼠标按钮
  const pwWorld = { version: 1, focused: true, passwordFocused: true };
  const ioPw = makeFakeIO(pwWorld);
  const engPw = makeEngineWithCfg(t, {
    cfgExtra: { approval: "low_risk" },
    io: ioPw,
    responder: () => ({ action: "write", text: "123456" }),
  });
  const rPw = await engPw.runTask({ instruction: "输入密码", target: { h: 1, label: "Login" } });
  assert.equal(rPw.ok, false);
  assert.equal(rPw.failureKind, "field_blocked");
  assert.equal(rPw.offerTakeover, false);
  assert.equal(ioPw.writes.length, 0);

  // 引擎确认超时返回：独立 confirm_timeout 分类，不是 denied 也不重弹确认
  const ioT = makeFakeIO({ version: 1, focused: true });
  let confirmCalls = 0;
  const engT = makeEngineWithCfg(t, {
    cfgExtra: { approval: "always" },
    io: ioT,
    responder: () => ({ action: "click", x: 200, y: 300 }),
    confirm: async () => {
      confirmCalls++;
      throw Object.assign(Error("确认超时，已停止"), { code: "CONFIRM_TIMEOUT" });
    },
  });
  const rT = await engT.runTask({ instruction: "点按钮", target: { h: 1, label: "Game" } });
  assert.equal(rT.ok, false);
  assert.equal(rT.failureKind, "confirm_timeout");
  assert.equal(rT.reason, "确认超时，已停止");
  assert.equal(rT.denied, undefined);
  assert.equal(confirmCalls, 1, "确认超时后立即停止，不重试也不重弹确认卡");
  assert.equal(ioT.writes.length, 0);
});

test("DuplexSession 任务结束状态使用短分类胶囊与人话原因，窗口切走回调上报", async (t) => {
  const world = { version: 1, focused: true };
  const io = makeFakeIO(world);
  const eng = makeEngineWithCfg(t, {
    cfgExtra: { maxSteps: 1 },
    io,
    responder: () => ({ action: "click", x: 200, y: 300 }),
    review: pendingReview,
  });
  let switched = null;
  const session = new DuplexSession({
    getConfig: () => models.normalizeSettings({ mode: "text", approval: "low_risk", strategy: "react", maxSteps: 1, stepDelayMs: 0, profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } }, roles: { policy: "v1" } }),
    engine: eng,
    test: true,
    onChange: () => {},
    onWindowSwitch: (instruction, target) => { switched = { instruction, h: target.h }; },
  });
  const r = await session.submitText("点一下按钮", { h: 1, label: "Game" });
  assert.equal(r.failureKind, "max_steps");
  assert.equal(session.status, "已达步数上限");
  assert.equal(session.detail, "已达步数上限，未完成");
  assert.equal(session.snapshot().busy, false);

  // startWatch 非测试态走 watchIO：模拟前台窗口切走，验证状态与恢复条回调
  const watchSession = new DuplexSession({
    getConfig: () => ({ mode: "text" }),
    engine: { runTask: () => new Promise(() => {}), clearSessionGrants: () => {} },
    test: false,
    onChange: () => {},
    onWindowSwitch: (instruction, target) => { switched = { instruction, h: target.h }; },
    watchIO: { active: () => 999, pointer: () => ({ x: 0, y: 0 }), busy: () => false },
  });
  t.after(() => { watchSession.cancelTask("cleanup"); watchSession.watchTimer && clearInterval(watchSession.watchTimer); });
  const taskRecord = { token: watchSession.gate.begin(), instruction: "消除方块", executedActions: [], startedAt: Date.now() };
  taskRecord.token.target = { h: 55, label: "Game" };
  watchSession.active = taskRecord;
  watchSession.startWatch(taskRecord);
  await waitFor(() => !!switched);
  assert.deepEqual(switched, { instruction: "消除方块", h: 55 });
  assert.equal(watchSession.status, "窗口已切走");
  assert.equal(watchSession.detail, "窗口切走了，继续吗？");
  assert.equal(watchSession.active, null);
});

// ===================== 屏幕透明覆盖层画花与标注原语 =====================

test("draw 与 clear_draw 白名单校验、中文色名归一与参数边界", () => {
  assert.deepEqual(valid({ action: "draw", shape: "flower", x: 500, y: 450, color: "粉色" }), {
    action: "draw", shape: "flower", x: 500, y: 450, size: 240, color: "#ff6fa5", petals: 7,
  });
  const heart = valid({ action: "draw", shape: "heart", x: 200, y: 300 });
  assert.equal(heart.color, "#ee4b5b");
  assert.equal("petals" in heart, false);
  const arrow = valid({ action: "draw", shape: "arrow", x: 100, y: 200, x2: 900, y2: 50, size: 0.2, color: "#3A86FF" });
  assert.deepEqual(arrow, { action: "draw", shape: "arrow", x: 100, y: 200, size: 200, color: "#3a86ff", x2: 900, y2: 50 });
  assert.deepEqual(valid({ action: "clear_draw" }), { action: "clear_draw" });

  for (const bad of [
    { action: "draw", shape: "shell", x: 100, y: 100 },
    { action: "draw", shape: "flower", x: 1000, y: 100 },
    { action: "draw", shape: "flower", x: 10, y: -1 },
    { action: "draw", shape: "flower", x: 10.5, y: 100 },
    { action: "draw", shape: "flower", x: 10, y: 100, size: 10 },
    { action: "draw", shape: "flower", x: 10, y: 100, size: 999 },
    { action: "draw", shape: "flower", x: 10, y: 100, petals: 2 },
    { action: "draw", shape: "flower", x: 10, y: 100, petals: 30 },
    { action: "draw", shape: "flower", x: 10, y: 100, color: "red;url(javascript:1)" },
    { action: "draw", shape: "line", x: 10, y: 100, x2: 1200 },
  ]) {
    assert.throws(() => valid(bad), /超出|不支持|范围|需为/, JSON.stringify(bad));
  }
});

test("draw/clear_draw 协议归一：别名、norm/pixel 坐标与 FORMAT/UNSAFE 分级", () => {
  assert.deepEqual(normalizeAction({ action: "draw_flower", x: 0.5, y: 0.4, color: "黄色" }, { coordinateSpace: "unit" }), {
    action: "draw", shape: "flower", x: 500, y: 400, size: 240, color: "#ffc233", petals: 7,
  });
  assert.deepEqual(
    normalizeAction({ action: "draw", shape: "circle", x: 512, y: 384, size: 180 }, { coordinateSpace: "pixel", imageSize: { width: 1024, height: 768 } }),
    { action: "draw", shape: "circle", x: 500, y: 500, size: 180, color: "#ff6fa5" },
  );
  assert.deepEqual(normalizeAction({ action: "erase_drawing" }), { action: "clear_draw" });
  assert.deepEqual(normalizeAction({ action: "clear_canvas" }), { action: "clear_draw" });

  for (const raw of [
    { action: "draw", shape: "circle", x: 1200, y: 100 },
    { action: "draw", shape: "line", x: 100, y: 100, x2: 2000, y2: 100 },
  ]) {
    assert.throws(() => normalizeAction(raw), (e) => e.kind === "UNSAFE");
  }
  for (const raw of [
    { action: "draw", shape: "rocket", x: 100, y: 100 },
    { action: "draw", shape: "flower", x: 100, y: 100, size: 5 },
    { action: "draw", shape: "flower", x: 100, y: 100, color: "rgb(1,2,3);evil" },
  ]) {
    assert.throws(() => normalizeAction(raw), (e) => e.kind === "FORMAT");
  }
  const parsed = parseResponse(
    fnResp("assist", { steps: [{ action: "draw", shape: "flower", x: 460, y: 450, color: "粉色" }] }),
    { protocol: "assist" },
  );
  assert.equal(parsed.steps[0].action, "draw");
  assert.equal(parsed.steps[0].color, "#ff6fa5");
});

test("overlay-art 六种形状笔迹点列合法、花朵结构完整且坐标映射精确", () => {
  const { DRAW_SHAPES, buildShapeStrokes, mapActionToOverlay } = require("../src/overlay-art");
  const rectDip = { x: 100, y: 50, width: 1400, height: 900 };
  const bounds = { x: 0, y: 0, width: 1707, height: 1067 };
  const centerGeom = mapActionToOverlay({ x: 500, y: 500, size: 200 }, rectDip, bounds);
  assert.equal(centerGeom.cx, 800);
  assert.equal(centerGeom.cy, 500);
  assert.equal(centerGeom.sizePx, 180);

  for (const shape of DRAW_SHAPES) {
    const a = valid({ action: "draw", shape, x: 500, y: 480, color: "pink", size: 200, x2: 700, y2: 480 });
    const geom = mapActionToOverlay(a, rectDip, bounds);
    const strokes = buildShapeStrokes(a, geom);
    assert(strokes.length >= 1, shape + " 应至少有一笔");
    for (const s of strokes) {
      assert(/^#[0-9a-f]{6}$/.test(s.color));
      assert(s.width > 0 && s.duration >= 20);
      assert(s.points.length >= 2);
      for (const [px, py] of s.points) assert(Number.isFinite(px) && Number.isFinite(py));
    }
    if (shape === "flower") {
      assert.equal(strokes.length, 1 + 4 + 14 + 1 + 12); // 茎 1 + 叶及叶脉 4 + 双层花瓣 14 + 花蕊盘 1 + 花粉点 12
      const xs = strokes.flatMap((s) => s.points.map((p) => p[0]));
      const ys = strokes.flatMap((s) => s.points.map((p) => p[1]));
      assert(Math.min(...xs) > geom.cx - geom.sizePx * 0.8 && Math.max(...xs) < geom.cx + geom.sizePx * 0.8);
      assert(Math.min(...ys) > geom.cy - geom.sizePx * 0.58 && Math.max(...ys) < geom.cy + geom.sizePx * 1.25);
    }
  }
  const { canonicalActionJson, jsonPrimitivesPrompt } = require("../src/distill");
  const da = valid({ action: "draw", shape: "flower", x: 300, y: 400, color: "粉色" });
  assert.equal(JSON.parse(canonicalActionJson(da)).color, "#ff6fa5");
  assert.equal(canonicalActionJson({ action: "clear_draw" }), '{"action":"clear_draw"}');
  assert(jsonPrimitivesPrompt(1).includes('"draw"') && jsonPrimitivesPrompt(1).includes("clear_draw"));
  assert.equal(isLowRiskBatchAction(da), false); // 不进入受控短批白名单
});

test("覆盖层管理器：鼠标穿透、不抢焦点显示、画完 resolve、急停立即清空隐藏并忽略迟到回调", async (t) => {
  const { EventEmitter } = require("node:events");
  const { createOverlayManager } = require("../src/overlay");

  const ipcMain = new EventEmitter();
  const winState = { visible: false, bounds: null, opts: null, ignore: null, level: null, hideCalls: 0, showInactiveCalls: 0, destroyed: false };
  const wcSend = [];
  const fakeWinObj = {
    setIgnoreMouseEvents: (flag, o) => { winState.ignore = { flag, o }; },
    setAlwaysOnTop: (flag, level) => { winState.level = { flag, level }; },
    setBounds: (b) => { winState.bounds = b; },
    isDestroyed: () => winState.destroyed,
    isVisible: () => winState.visible,
    showInactive: () => { winState.visible = true; winState.showInactiveCalls++; },
    show: () => { throw Error("覆盖层绝不能用 show() 抢焦点"); },
    hide: () => { winState.visible = false; winState.hideCalls++; },
    on: () => {},
    loadFile: () => Promise.resolve(),
    destroy: () => { winState.destroyed = true; winState.visible = false; },
    webContents: {
      on: () => {},
      send: (ch, msg) => wcSend.push({ ch, msg }),
    },
  };
  function BrowserWindowCtor(opts) {
    winState.opts = opts;
    return fakeWinObj;
  }

  const screen = {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1707, height: 1067 }, scaleFactor: 1.5 }),
    getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 1707, height: 1067 }, scaleFactor: 1.5 }),
    screenToDipRect: (_w, r) => ({ x: Math.round(r.x / 1.5), y: Math.round(r.y / 1.5), width: Math.round(r.width / 1.5), height: Math.round(r.height / 1.5) }),
  };
  const mgr = createOverlayManager({
    BrowserWindow: BrowserWindowCtor,
    screen,
    ipcMain,
    preloadPath: "overlay-preload.js",
    htmlPath: "overlay.html",
  });
  t.after(() => mgr.destroy());

  assert.equal(winState.opts, null); // 懒创建：未画图前不建窗口
  const tRect = { x: 150, y: 75, w: 1500, height: 1500 }; // 物理像素，经 screenToDipRect 转 DIP {100,50,1000,1000}
  const p1 = mgr.perform(valid({ action: "draw", shape: "flower", x: 500, y: 500 }), tRect, new AbortController().signal);
  p1.catch(() => {});
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(winState.opts.transparent, true);
  assert.equal(winState.opts.focusable, false);
  assert.equal(winState.opts.skipTaskbar, true);
  assert.deepEqual(winState.ignore, { flag: true, o: { forward: true } });
  assert.equal(winState.showInactiveCalls, 1);
  assert.equal(winState.level.flag, true);
  assert.equal(winState.level.level, "screen-saver"); // 覆盖层置顶层级，主悬浮条在 onAfterShow 中再次置顶压在其上
  assert.equal(winState.bounds.width, 1707);
  assert.equal(winState.bounds.height, 1067);
  const playMsg = wcSend.find((m) => m.msg.cmd === "play");
  assert(playMsg && playMsg.msg.strokes.length === 1 + 4 + 14 + 1 + 12);
  assert.equal(playMsg.msg.opaque, false); // 默认透明画布
  // 非本窗口发来的假回调必须忽略
  ipcMain.emit("overlay-done", { sender: {} }, { id: playMsg.msg.id, ok: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(winState.hideCalls, 0);
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: playMsg.msg.id, ok: true });
  const r1 = await p1;
  assert.equal(r1.ok, true);
  assert.equal(winState.hideCalls, 0); // 画完保留墨迹留在屏上

  // 第二笔画到一半中止：立即 clearNow + hide，并拒绝为 CANCELLED
  const ac = new AbortController();
  const p2 = mgr.perform(valid({ action: "draw", shape: "circle", x: 300, y: 300 }), tRect, ac.signal);
  p2.catch(() => {});
  await new Promise((r) => setTimeout(r, 10));
  const play2 = wcSend.filter((m) => m.msg.cmd === "play")[1];
  ac.abort();
  await assert.rejects(p2, (e) => e.code === "CANCELLED");
  assert(wcSend.some((m) => m.msg.cmd === "clearNow"));
  assert.equal(winState.visible, false);
  // 迟到的 done 不再触发副作用或抛错
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: play2.msg.id, ok: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(winState.visible, false);
  mgr.destroy();
});

test("不透明画布设置：默认关闭（透明），可勾选开启并实时下发给覆盖层", async (t) => {
  const { EventEmitter } = require("node:events");
  const { createOverlayManager } = require("../src/overlay");
  assert.equal(models.normalizeSettings({}).opaqueDrawCanvas, false);
  assert.equal(models.normalizeSettings({ opaqueDrawCanvas: true }).opaqueDrawCanvas, true);
  assert.equal(models.normalizeSettings({ opaqueDrawCanvas: "yes" }).opaqueDrawCanvas, false);

  const ipcMain = new EventEmitter();
  const wcSend = [];
  let visible = false;
  const fakeWinObj = {
    setIgnoreMouseEvents: () => {},
    setAlwaysOnTop: () => {},
    setBounds: () => {},
    isDestroyed: () => false,
    isVisible: () => visible,
    showInactive: () => { visible = true; },
    hide: () => { visible = false; },
    on: () => {},
    loadFile: () => Promise.resolve(),
    destroy: () => {},
    webContents: { on: () => {}, send: (ch, msg) => wcSend.push(msg) },
  };
  function BrowserWindowCtor() { return fakeWinObj; }
  const mgr = createOverlayManager({
    BrowserWindow: BrowserWindowCtor,
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 2560, height: 1440 } }), getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 2560, height: 1440 } }) },
    ipcMain,
    preloadPath: "overlay-preload.js",
    htmlPath: "overlay.html",
  });
  t.after(() => mgr.destroy());
  const p1 = mgr.perform(valid({ action: "draw", shape: "flower", x: 500, y: 500 }), { x: 0, y: 0, w: 2560, height: 1400 }, new AbortController().signal, { opaqueCanvas: true });
  await new Promise((r) => setTimeout(r, 10));
  const play1 = wcSend.find((m) => m.cmd === "play");
  assert.equal(play1.opaque, true);
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: play1.id, ok: true });
  await p1;
  mgr.setOpaque(false);
  assert(wcSend.some((m) => m.cmd === "setOpaque" && m.opaque === false));
  mgr.setOpaque(true);
  assert(wcSend.some((m) => m.cmd === "setOpaque" && m.opaque === true));
  // 未开启不透明画布时不透明背景不会清掉已有墨迹
  const p2 = mgr.perform(valid({ action: "draw", shape: "heart", x: 300, y: 300 }), { x: 0, y: 0, w: 2560, height: 1400 }, new AbortController().signal);
  await new Promise((r) => setTimeout(r, 10));
  const play2 = wcSend.filter((m) => m.cmd === "play")[1];
  assert.equal(play2.opaque, false);
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: play2.id, ok: true });
  await p2;

  // 不透明画布模式：擦除只清墨迹、保留浅色画板窗口可见；切回透明后擦除才隐藏窗口
  mgr.setOpaque(true);
  const p3 = mgr.perform(valid({ action: "clear_draw" }), { x: 0, y: 0, w: 2560, height: 1400 }, new AbortController().signal, { opaqueCanvas: true });
  await new Promise((r) => setTimeout(r, 10));
  const clear1 = wcSend.find((m) => m.cmd === "fadeClear");
  assert(clear1);
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: clear1.id, ok: true });
  await p3;
  assert.equal(visible, true); // 不透明画板擦净墨迹后仍保留浅色底色

  const p4 = mgr.perform(valid({ action: "clear_draw" }), { x: 0, y: 0, w: 2560, height: 1400 }, new AbortController().signal, { opaqueCanvas: false });
  await new Promise((r) => setTimeout(r, 10));
  const fadeClears = wcSend.filter((m) => m.cmd === "fadeClear");
  ipcMain.emit("overlay-done", { sender: fakeWinObj.webContents }, { id: fadeClears[1].id, ok: true });
  await p4;
  assert.equal(visible, false); // 透明模式擦除完成后隐藏覆盖层恢复纯透明桌面
});

test("引擎 draw/clear_draw 三档确认策略全免确认、自验 changed=true 并一轮画完二轮 done", async (t) => {
  for (const approval of ["always", "low_risk", "session"]) {
    const world = { version: 1, focused: true };
    const io = makeFakeIO(world);
    let confirms = 0, captures = 0;
    const baseCapture = io.capture;
    io.capture = async (...args) => { captures++; return baseCapture(...args); };
    const drawn = [];
    io.executeAction = async (_t, a) => { drawn.push(a); };
    let call = 0;
    mockFetch(t, () => {
      call++;
      if (call === 1) return okJson(textResp('{"action":"draw","shape":"flower","x":500,"y":470,"color":"粉色"}'));
      return okJson(textResp('{"action":"done","status":"completed"}'));
    });
    const cfg = models.normalizeSettings({
      strategy: "react", approval, maxSteps: 4, stepDelayMs: 0, roles: { policy: "v1" },
      profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "mock-draw" } },
    });
    cfg.profiles.v1.protocol = "json";
    const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => { confirms++; return true; } } });
    const r = await engine.runTask({ instruction: "在屏幕上画一朵花", target: { h: 1, label: "LightBg" } });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.stats.modelDone, true);
    assert.equal(confirms, 0, approval + " 下覆盖层画图不应弹确认");
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0].action, "draw");
    assert.equal(drawn[0].color, "#ff6fa5");
    assert.equal(r.steps.length, 1);
    assert.equal(r.steps[0].changed, true);
    assert.equal(captures, 2); // 首轮一次截图 + 次轮确认 done 一次截图，无执行后差分重采或空转重试
  }

  // clear_draw 也走 Kimi/模型决策且免确认执行
  const world2 = { version: 1 };
  const io2 = makeFakeIO(world2);
  const cleared = [];
  io2.executeAction = async (_t, a) => { cleared.push(a.action); };
  let c2 = 0;
  mockFetch(t, () => (++c2 === 1 ? okJson(textResp('{"action":"clear_draw"}')) : okJson(textResp('{"action":"done","status":"completed"}'))));
  const cfg2 = models.normalizeSettings({
    strategy: "react", approval: "always", stepDelayMs: 0, roles: { policy: "v1" },
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "mock-draw" } },
  });
  cfg2.profiles.v1.protocol = "json";
  const r2 = await createEngine({ io: io2, getConfig: () => cfg2, hooks: { confirm: async () => { throw Error("不应确认"); } } })
    .runTask({ instruction: "把屏幕上的画擦掉", target: { h: 1 } });
  assert.equal(r2.ok, true);
  assert.deepEqual(cleared, ["clear_draw"]);
});

test("急停（stopMic / Esc 等价路径）在覆盖层逐笔动画中立即中止并清空，后续不重画不追加模型轮次", async (t) => {
  let calls = 0, clearedOnAbort = 0;
  mockFetch(t, () => {
    calls++;
    return okJson(textResp('{"action":"draw","shape":"flower","x":500,"y":480,"color":"粉色"}'));
  });
  const io = {
    identifyTarget: () => ({ h: 1 }),
    checkTarget: () => {},
    capture: async () => makeFakeImage(1),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(Object.assign(Error("任务已取消"), { code: "ABORTED" })); }, { once: true });
    }),
    executeAction: (target, action, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(), 60000);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        clearedOnAbort++; // 模拟 main 侧覆盖层收到 signal abort 立即 clearNow + hide
        reject(Object.assign(Error("任务已取消"), { code: "ABORTED" }));
      }, { once: true });
    }),
  };
  const cfg = models.normalizeSettings({
    strategy: "react", approval: "low_risk", maxSteps: 6, roles: { policy: "v1" },
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "mock-draw" } },
  });
  cfg.profiles.v1.protocol = "json";
  const engine = createEngine({ io, getConfig: () => cfg, hooks: {} });
  const session = new DuplexSession({
    getConfig: () => cfg, engine, test: true, onChange: () => {}, identifyTarget: () => ({ h: 1 }),
  });
  const p = session.submitText("在屏幕上画一朵花", { h: 1 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(session.active !== null, true);
  session.stopMic(); // 与 Esc 全局热键、浮条停止按钮完全同一入口
  const res = await p;
  assert.equal(res.cancelled, true);
  assert.equal(calls, 1); // 急停后绝不进入第二轮让模型重画
  assert.equal(clearedOnAbort, 1);
  assert.equal(session.active, null);
});

// ===================== 基础绘图积木 draw_batch 自由组合创作 =====================
test("draw_batch 白名单校验、七种积木默认值与紧凑规范化", () => {
  const { isOverlayDrawAction } = require("../src/core");
  const { canonicalActionJson } = require("../src/distill");
  const { BUILDING_SHAPES, MAX_BATCH_ITEMS } = require("../src/overlay-art");
  assert.deepEqual(BUILDING_SHAPES, ["circle", "ellipse", "line", "polyline", "pen", "polygon", "rect"]);
  const a = valid({
    action: "draw_batch",
    items: [
      { shape: "circle", x: 500, y: 400, r: 80 },
      { shape: "ellipse", x: 480, y: 360, rx: 50, ry: 90, rotation: 30, color: "粉色", fill: "#FFD54F", width: 6, opacity: 0.8, fillOpacity: 0.5 },
      { shape: "line", x: 100, y: 200, x2: 300, y2: 400 },
      { shape: "polyline", points: [[100, 100], [200, 150], [300, 100]], close: true },
      { shape: "pen", points: [{ x: 10, y: 20 }, { x: 40, y: 60 }, { x: 90, y: 30 }], fill: "none" },
      { shape: "polygon", points: [[100, 100], [200, 100], [150, 40]], fill: "red" },
      { shape: "rect", x: 500, y: 700, w: 200, h: 120, rotation: -15 },
    ],
  });
  assert.equal(a.action, "draw_batch");
  assert.equal(a.items.length, 7);
  assert.deepEqual(a.items[0], { shape: "circle", color: "#2d3142", width: 4, opacity: 1, r: 80, x: 500, y: 400 });
  assert.equal(a.items[1].color, "#ff6fa5");
  assert.equal(a.items[1].fill, "#ffd54f");
  assert.equal(a.items[1].fillOpacity, 0.5);
  assert.equal(a.items[1].rotation, 30);
  assert.equal(a.items[4].fill, undefined);
  assert.deepEqual(a.items[4].points, [[10, 20], [40, 60], [90, 30]]);
  assert.equal(a.items[3].close, true);
  assert.equal(a.items[3].smooth, false);
  assert.equal(isOverlayDrawAction(a), true);
  assert.deepEqual(JSON.parse(canonicalActionJson(a)), a);

  assert.equal(MAX_BATCH_ITEMS, 240);
  assert.throws(() => valid({ action: "draw_batch", items: [] }), /1 至 240/);
  assert.throws(() => valid({ action: "draw_batch", items: Array.from({ length: MAX_BATCH_ITEMS + 1 }, () => ({ shape: "circle", x: 1, y: 1, r: 10 })) }), /1 至 240/);
  assert.equal(valid({ action: "draw_batch", items: Array.from({ length: MAX_BATCH_ITEMS }, (_, i) => ({ shape: "rect", x: 20 + (i % 20) * 40, y: 100 + Math.floor(i / 20) * 60, w: 30, h: 30 })) }).items.length, 240);
  assert.equal(valid({ action: "draw_batch", items: Array.from({ length: 60 }, () => ({ shape: "circle", x: 500, y: 500, r: 20 })) }).items.length, 60);
  assert.throws(() => valid({ action: "draw_batch", items: [{ shape: "rocket", x: 10, y: 10 }, { shape: "pen", points: [[1, 2]] }] }), /没有可绘制/);
  // 单个结构坏项被剔除，其余正常积木保留；坐标/尺寸/角度/线宽自动取整夹紧，未知色名回退默认不整批失败
  const mixed = valid({ action: "draw_batch", items: [
    { shape: "rocket", x: 10, y: 10 },
    { shape: "pen", points: [[1, 2]] },
    { shape: "circle", x: 10.4, y: 1200, r: 0, color: "bad;color" },
    { shape: "ellipse", x: 10, y: 10, rx: 20.6, ry: 30, rotation: 400, fill: "lightpink", fillOpacity: 1.5 },
    { shape: "line", x: 10, y: 10, x2: 1000, y2: 20 },
    { shape: "rect", x: 10, y: 10, width: 99 },
  ] });
  assert.equal(mixed.items.length, 4);
  assert.deepEqual([mixed.items[0].x, mixed.items[0].y, mixed.items[0].r, mixed.items[0].color], [10, 999, 1, "#2d3142"]);
  assert.deepEqual([mixed.items[1].rx, mixed.items[1].rotation, mixed.items[1].fill, mixed.items[1].fillOpacity], [21, 360, "#ffb6c1", 1]);
  assert.equal(mixed.items[2].x2, 999);
  assert.equal(mixed.items[3].width, 80);
});

test("draw_batch 协议归一：坐标空间、别名、越界夹紧、格式 FORMAT 与单 draw 新形状容错", () => {
  const { ProtocolError } = require("../src/protocols");
  const { assistTool } = require("../src/models");
  const { assistSystemPrompt } = require("../src/engine");
  const r = normalizeAction({
    action: "sketch",
    items: [
      { kind: "circle", center: [0.5, 0.4], r: 80, stroke: "blue", fillColor: "黄色" },
      { shape: "line", start: [0.1, 0.2], end: [0.3, 0.5], strokeWidth: 8 },
      { shape: "polygon", points: [[0.4, 0.6], [0.6, 0.6], [0.5, 0.4]] },
    ],
  }, { coordinateSpace: "norm" });
  assert.equal(r.action, "draw_batch");
  assert.deepEqual([r.items[0].x, r.items[0].y], [500, 400]);
  assert.deepEqual([r.items[1].x2, r.items[1].y2], [300, 500]);
  assert.deepEqual(r.items[2].points, [[400, 600], [600, 600], [500, 400]]);
  assert.equal(r.items[0].color, "#3a86ff");

  // 像素空间 points 换算
  const px = normalizeAction({ action: "draw_batch", items: [{ shape: "pen", points: [[0, 0], [512, 384]] }] }, { coordinateSpace: "pixel", imageSize: { width: 1024, height: 768 } });
  assert.deepEqual(px.items[0].points, [[0, 0], [500, 500]]);

  // 单个 draw 提议 ellipse 自动包成 draw_batch；circle 保持预设 draw 不变
  const single = normalizeAction({ action: "draw", shape: "ellipse", x: 300, y: 300, rx: 90, ry: 40, rotation: 15 }, { coordinateSpace: "unit" });
  assert.equal(single.action, "draw_batch");
  assert.equal(single.items[0].shape, "ellipse");
  const c = normalizeAction({ action: "draw", shape: "circle", x: 300, y: 300 }, { coordinateSpace: "unit" });
  assert.equal(c.action, "draw");

  // draw_batch 为纯覆盖层绘制：越界坐标夹紧到 0..999，不触发 UNSAFE；全坏项才抛 FORMAT
  const clamped = normalizeAction({ action: "draw_batch", items: [{ shape: "circle", x: 1200, y: -5, r: 30 }, { shape: "circle", x: 10, y: 10, r: -5 }] });
  assert.deepEqual([clamped.items[0].x, clamped.items[0].y], [999, 0]);
  assert.equal(clamped.items[1].r, 1);
  assert.throws(() => normalizeAction({ action: "draw_batch", items: [{ shape: "unknown_shape", x: 10, y: 10 }] }), (e) => e instanceof ProtocolError && e.kind === "FORMAT");
  const parsed = parseResponse(fnResp("assist", { steps: [{ action: "draw_batch", items: [{ shape: "rect", x: 500, y: 500, w: 200, h: 100, fill: "blue" }] }] }), { protocol: "assist", coordinateSpace: "unit" });
  assert.equal(parsed.steps[0].action, "draw_batch");
  assert.equal(parsed.steps[0].items[0].fill, "#3a86ff");
  assert(assistTool({ allowDone: true }).function.parameters.properties.steps.items.properties.items && assistSystemPrompt({}).includes("draw_batch"));
});

test("draw_batch 几何展开：旋转椭圆轴向、闭合样条、线宽透明度映射与整批时长预算", () => {
  const { buildBatchStrokes, mapActionToOverlay } = require("../src/overlay-art");
  const a = valid({
    action: "draw_batch",
    items: [
      { shape: "circle", x: 500, y: 500, r: 100, width: 10, opacity: 0.5, fill: "#ffffff", fillOpacity: 0.8 },
      { shape: "ellipse", x: 500, y: 500, rx: 100, ry: 40, rotation: 90 },
      { shape: "rect", x: 500, y: 500, w: 200, h: 100, rotation: 45 },
      { shape: "pen", points: [[200, 200], [300, 100], [400, 200]], close: true, fill: "#ff0000" },
    ],
  });
  const bounds = { x: 0, y: 0, width: 2560, height: 1440 };
  const geom = mapActionToOverlay({ x: 500, y: 500 }, { x: 0, y: 0, width: 2560, height: 1440 }, bounds);
  const strokes = buildBatchStrokes(a, geom);
  assert.equal(strokes.length, 4);
  // 窗口短边 1440：圆直径 200 千分 = 288px
  const xs0 = strokes[0].points.map((p) => p[0]), ys0 = strokes[0].points.map((p) => p[1]);
  assert(Math.abs((Math.max(...xs0) - Math.min(...xs0)) - 288) < 2);
  assert(Math.abs((Math.max(...ys0) - Math.min(...ys0)) - 288) < 2);
  assert.equal(strokes[0].width, 14.4);
  assert.equal(strokes[0].alpha, 0.5);
  assert.equal(strokes[0].fillAlpha, 0.8);
  // rx=100 按宽度 2560 算直径 512px，ry=40 按高度 1440 算直径 115.2px；旋转 90 度后水平跨度 115.2px、垂直跨度 512px
  const xs1 = strokes[1].points.map((p) => p[0]), ys1 = strokes[1].points.map((p) => p[1]);
  assert(Math.abs((Math.max(...xs1) - Math.min(...xs1)) - 115.2) < 2);
  assert(Math.abs((Math.max(...ys1) - Math.min(...ys1)) - 512) < 2);
  // 非旋转椭圆与矩形的水平跨度严格等于 (x-rx)..(x+rx) 的宽度千分映射（回归：横向尺寸不得错乘短边）
  const spanBatch = buildBatchStrokes(valid({
    action: "draw_batch",
    items: [
      { shape: "ellipse", x: 490, y: 500, rx: 170, ry: 95, fill: "#3a86ff" },
      { shape: "circle", x: 385, y: 470, r: 12 },
      { shape: "pen", points: [[352, 520], [370, 535], [397, 518]] },
      { shape: "rect", x: 490, y: 200, w: 100, h: 50 },
    ],
  }), geom);
  const bodyXs = spanBatch[0].points.map((p) => p[0]);
  const [bMinX, bMaxX] = [Math.min(...bodyXs), Math.max(...bodyXs)];
  assert(Math.abs(bMinX - (0.32 * 2560)) < 2 && Math.abs(bMaxX - (0.66 * 2560)) < 2);
  const eyeXs = spanBatch[1].points.map((p) => p[0]);
  assert(Math.min(...eyeXs) > bMinX && Math.max(...eyeXs) < bMaxX, "眼睛应落在身体椭圆内部");
  for (const p of spanBatch[2].points) assert(p[0] > bMinX && p[0] < bMaxX, "嘴部曲线应落在身体椭圆内部");
  const rectXs = spanBatch[3].points.map((p) => p[0]);
  assert(Math.abs((Math.max(...rectXs) - Math.min(...rectXs)) - 256) < 2);
  // 闭合 pen 首尾重合且填充透明度默认 1
  const p3 = strokes[3].points;
  assert(Math.hypot(p3[0][0] - p3[p3.length - 1][0], p3[0][1] - p3[p3.length - 1][1]) < 0.5);
  assert.equal(strokes[3].fillAlpha, 1);
  assert(strokes.every((s) => s.duration >= 35 && s.duration <= 520));

  // 80 个超大复杂积木总动画预算也不超过约 14s（远低于 30s 超时保护）
  const heavy = valid({ action: "draw_batch", items: Array.from({ length: 80 }, (_, i) => ({ shape: "pen", points: [[50, 100 + i], [900, 500], [50, 800]], width: 10 })) });
  const hs = buildBatchStrokes(heavy, geom);
  const totalAnim = hs.reduce((s, x) => s + x.duration, 0) + 18 * hs.length;
  assert(totalAnim < 14000, "总动画预算应受控，实测 " + totalAnim);
});

test("引擎 draw_batch 三档免确认、一次落地整批积木、tokenUsage 累计与 dryRun 笔迹展开", async (t) => {
  for (const approval of ["always", "low_risk", "session"]) {
    const world = { version: 1, focused: true };
    const io = makeFakeIO(world);
    const drawn = [];
    io.executeAction = async (_t, a) => { drawn.push(a); };
    let call = 0;
    mockFetch(t, () => {
      call++;
      const body = call === 1
        ? { ...textResp('{"action":"draw_batch","items":[{"shape":"circle","x":500,"y":400,"r":90,"fill":"#ffd54f"},{"shape":"pen","points":[[500,490],[490,650],[500,800]],"color":"green","width":8}]}'), usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 } }
        : { ...textResp('{"action":"done","status":"completed"}'), usage: { prompt_tokens: 1500, completion_tokens: 20, total_tokens: 1520 } };
      return okJson(body);
    });
    const cfg = models.normalizeSettings({
      strategy: "react", approval, maxSteps: 4, stepDelayMs: 0, roles: { policy: "v1" },
      profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "mock-draw" } },
    });
    cfg.profiles.v1.protocol = "json";
    const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => { throw Error("draw_batch 不应请求确认"); } } });
    const r = await engine.runTask({ instruction: "用基础积木自由画一朵花，不要用预设模板", target: { h: 1, label: "LightBg" } });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.stats.modelCalls, 2);
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0].action, "draw_batch");
    assert.equal(drawn[0].items.length, 2);
    assert.deepEqual(r.stats.tokenUsage, { promptTokens: 2700, completionTokens: 320, totalTokens: 3020 });
    assert.equal(r.steps[0].changed, true);
  }

  const { createOverlayManager } = require("../src/overlay");
  const mgr = createOverlayManager({ BrowserWindow: function () { throw Error("dryRun 不应建窗"); }, screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) }, ipcMain: { on() {}, removeListener() {} }, preloadPath: "", htmlPath: "" });
  const dry = await mgr.perform(valid({ action: "draw_batch", items: [{ shape: "circle", x: 500, y: 500, r: 100 }, { shape: "ellipse", x: 500, y: 500, rx: 80, ry: 120, rotation: 45 }] }), { x: 0, y: 0, w: 1920, height: 1080 }, new AbortController().signal, { dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.strokeCount, 2);
  assert.equal(dry.itemCount, 2);
});

// ===================== 看屏视野与控屏能力改造单测 =====================

function solidFakeImage(r, g, b, w = 200, h = 120) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = b;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = r;
    buf[i * 4 + 3] = 255;
  }
  const make = (bb, bw, bh) => ({
    getSize: () => ({ width: bw, height: bh }),
    toBitmap: () => bb,
    toPNG: () => Buffer.from("png"),
    toDataURL: () => "data:image/png;base64," + bb.toString("base64"),
    isEmpty: () => bw === 0 || bh === 0,
    crop: (rc) => make(Buffer.from(bb), rc.width, rc.height),
    resize: (sz) => make(Buffer.from(bb), sz.width, Math.max(1, Math.round((sz.width * bh) / bw))),
  });
  return make(buf, w, h);
}

// 生成带可复现纹理、且指定矩形区域为纯黑的大屏截图（同时记录 crop 调用）
function screenFakeImage({ width = 1200, height = 800, blackRect = null } = {}) {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inBlack = blackRect && x >= blackRect.x && x < blackRect.x + blackRect.width && y >= blackRect.y && y < blackRect.y + blackRect.height;
      if (inBlack) {
        buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0; buf[i + 3] = 255;
      } else {
        buf[i] = (x * 7 + y * 3) & 0xff;
        buf[i + 1] = (x * 3 + y * 11 + 40) & 0xff;
        buf[i + 2] = (x * 13 + y * 5 + 80) & 0xff;
        buf[i + 3] = 255;
      }
    }
  }
  const crops = [];
  const make = (bb, bw, bh, offsetX, offsetY) => ({
    getSize: () => ({ width: bw, height: bh }),
    toBitmap: () => bb,
    toPNG: () => Buffer.from("png"),
    toDataURL: () => "data:image/png;base64," + bb.toString("base64").slice(0, 64),
    isEmpty: () => false,
    offset: () => ({ x: offsetX, y: offsetY }),
    crop: (rc) => {
      crops.push(rc);
      const sub = Buffer.alloc(rc.width * rc.height * 4);
      for (let row = 0; row < rc.height; row++) {
        const srcStart = ((rc.y + row) * bw + rc.x) * 4;
        bb.copy(sub, row * rc.width * 4, srcStart, srcStart + rc.width * 4);
      }
      return make(sub, rc.width, rc.height, offsetX + rc.x, offsetY + rc.y);
    },
    resize: (sz) => make(Buffer.alloc(sz.width * sz.height * 4, 120), sz.width, Math.round(sz.width * bh / bw), offsetX, offsetY),
  });
  return { image: make(buf, width, height, 0, 0), crops, totalArea: width * height };
}

test("看屏配置归一：viewMode/viewPadding/clickScope/overlayCaptureProtection 默认值、夹紧与往返", () => {
  const baseRaw = {
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m" } },
    roles: { policy: "v1" },
  };
  const def = models.normalizeSettings(baseRaw);
  assert.equal(def.viewMode, "auto");
  assert.equal(def.viewPadding, 32);
  assert.equal(def.clickScope, "popups");
  assert.equal(def.overlayCaptureProtection, true);
  assert.equal(models.normalizeSettings({ ...baseRaw, viewPadding: 10 }).viewPadding, 24);
  assert.equal(models.normalizeSettings({ ...baseRaw, viewPadding: 99 }).viewPadding, 48);
  assert.equal(models.normalizeSettings({ ...baseRaw, viewMode: "bad" }).viewMode, "auto");
  assert.equal(models.normalizeSettings({ ...baseRaw, overlayCaptureProtection: false }).overlayCaptureProtection, false);
  const built = models.buildSettings(def, { viewMode: "screen", viewPadding: 40, clickScope: "display", overlayCaptureProtection: false });
  assert.equal(built.viewMode, "screen");
  assert.equal(built.viewPadding, 40);
  assert.equal(built.clickScope, "display");
  assert.equal(built.overlayCaptureProtection, false);
  // 旧配置不含这些键时归一为默认，模拟 settings.json 落盘再读回的往返
  const restored = models.normalizeSettings(JSON.parse(JSON.stringify(built)));
  assert.equal(restored.viewMode, "screen");
  assert.equal(restored.viewPadding, 40);
  assert.equal(restored.clickScope, "display");
  assert.equal(restored.overlayCaptureProtection, false);
  const legacy = models.normalizeSettings({ vision: "http://127.0.0.1:8080/v1", visionModel: "m" });
  assert.equal(legacy.viewMode, "auto");
  assert.equal(legacy.overlayCaptureProtection, true);
});

test("纯色废帧检测：纯黑/纯白/纯灰/纯色判不健康，正常纹理图通过", () => {
  const { inspectFrameHealth } = require("../src/vision");
  assert.equal(inspectFrameHealth(solidFakeImage(0, 0, 0)).reason, "solid_black");
  assert.equal(inspectFrameHealth(solidFakeImage(255, 255, 255)).reason, "solid_white");
  assert.equal(inspectFrameHealth(solidFakeImage(128, 128, 128)).reason, "solid_gray");
  assert.equal(inspectFrameHealth(solidFakeImage(200, 60, 90)).reason, "solid_color");
  assert.equal(inspectFrameHealth(solidFakeImage(128, 128, 128)).healthy, false);
  assert.equal(inspectFrameHealth(makeFakeImage(3)).healthy, true);
  assert.equal(inspectFrameHealth(null).healthy, false);
  assert.equal(inspectFrameHealth({ isEmpty: () => true, getSize: () => ({ width: 10, height: 10 }), toBitmap: () => Buffer.alloc(400) }).healthy, false);
});

test("裁剪框几何：负坐标副屏、padding 夹紧、弹窗并集与 cropScreenImage 千分坐标精确回映", () => {
  const { computeWindowCropRect, cropScreenImage, pointFromImagePermille } = require("../src/vision");
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(
    computeWindowCropRect({ x: 100, y: 100, width: 400, height: 300 }, display, 32),
    { x: 68, y: 68, width: 464, height: 364 },
  );
  // 副屏负原点且窗口贴左边缘：padding 夹紧在显示器内不越界
  const negDisp = { x: -1920, y: 0, width: 1920, height: 1080 };
  const negCrop = computeWindowCropRect({ x: -1900, y: 20, width: 400, height: 300 }, negDisp, 48);
  assert.equal(negCrop.x, -1920);
  assert(negCrop.y >= 0);

  const popup = { x: 600, y: 200, width: 180, height: 240 };
  const union = computeWindowCropRect({ x: 100, y: 100, width: 400, height: 300 }, display, 32, [popup]);
  assert(union.width >= 680 && union.x <= 68);
  assert(union.x + union.width >= popup.x + popup.width);

  // 屏幕缩略图只有物理分辨率一半（缩放 0.5），裁剪框反推物理矩形后千分坐标仍能精确落回原物理位置
  const full = screenFakeImage({ width: 960, height: 540 }).image;
  const target = { x: 200, y: 150, width: 400, height: 300 };
  const crect = computeWindowCropRect(target, display, 32);
  const mapped = cropScreenImage(full, display, crect);
  assert.equal(mapped.image.getSize().width, 232); // 464 * 0.5
  const p0 = pointFromImagePermille({ cropRect: mapped.cropRect }, target, 0, 0);
  const pc = pointFromImagePermille({ cropRect: mapped.cropRect }, target, 500, 500);
  assert(Math.abs(p0.x - crect.x) <= 2 && Math.abs(p0.y - crect.y) <= 2);
  const expectedCenter = { x: Math.round(target.x + target.width / 2), y: Math.round(target.y + target.height / 2) };
  assert(Math.hypot(pc.x - expectedCenter.x, pc.y - expectedCenter.y) <= 2, JSON.stringify(pc));
  // 无 frame 时回退目标窗口外框，保持旧调用兼容
  assert.deepEqual(pointFromImagePermille(null, { x: 10, y: 20, w: 200, height: 100 }, 500, 500), { x: 110, y: 70 });
});

test("move_rel 原语：协议别名与 FORMAT/UNSAFE 分级、core.valid 边界", () => {
  const { normalizeAction, ProtocolError } = require("../src/protocols");
  assert.deepEqual(normalizeAction({ action: "move_rel", dx: 120, dy: -80 }), { action: "move_rel", dx: 120, dy: -80 });
  assert.deepEqual(normalizeAction({ action: "move_by", delta_x: 30, delta_y: 45 }, { coordinateSpace: "norm" }), { action: "move_rel", dx: 30, dy: 45 });
  for (const bad of [{ action: "move_rel", dx: 0, dy: 0 }, { action: "move_rel", dx: 5000, dy: 0 }, { action: "move_rel", dx: 1.5, dy: 2 }]) {
    assert.throws(() => normalizeAction(bad), (e) => e instanceof ProtocolError && e.kind === "FORMAT");
  }
  assert.throws(() => valid({ action: "move_rel", dx: 10 }), /范围/);
  assert.deepEqual(valid({ action: "move_rel", dx: -200, dy: 60 }), { action: "move_rel", dx: -200, dy: 60 });
});

function fakeWin32Backend() {
  const state = { cursor: { x: 500, y: 500 }, foreground: 100, sent: [], moves: [], buttons: [], recenter: false };
  return {
    state,
    backend: {
      getForegroundWindow: () => state.foreground,
      getWindowPid: (h) => (h === 100 ? 42 : 77),
      getWindowTid: () => 1000,
      getAncestor: (h) => h,
      getOwner: () => 0,
      className: () => "TestWnd",
      isVisible: () => true,
      isIconic: () => false,
      sendInput: (count, buf) => {
        for (let i = 0; i < count; i++) {
          const one = buf.subarray(i * 40, (i + 1) * 40);
          const type = one.readUInt32LE(0), flags = one.readUInt32LE(type === 1 ? 12 : 20);
          state.sent.push({ type, flags, dx: one.readInt32LE(8), dy: one.readInt32LE(12) });
          if (type === 0 && (flags & 1)) {
            state.moves.push({ dx: one.readInt32LE(8), dy: one.readInt32LE(12), flags });
            state.cursor.x += one.readInt32LE(8);
            state.cursor.y += one.readInt32LE(12);
            if (state.recenter) state.cursor = { x: 500, y: 500 };
          } else if (type === 0) {
            state.buttons.push(flags);
          }
        }
        return count;
      },
      setCursorPos: (x, y) => { state.cursor = { x, y }; return 1; },
      getCursorPos: () => ({ ...state.cursor }),
    },
  };
}

test("相对位移 INPUT 结构不带 ABSOLUTE，3D 回中光标场景按增量累计成功", async () => {
  const { createInputController, MOUSEEVENTF_ABSOLUTE } = require("../src/input-control");
  const fb = fakeWin32Backend();
  fb.state.recenter = true; // 模拟 3D 视口每次移动后把光标拉回中心
  const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
  const cur = await ctl.moveRelative(60, -25, { h: 100, pid: 42 });
  assert(cur && cur.x === 500);
  await ctl.moveRelative(-30, 40, { h: 100, pid: 42 });
  assert.deepEqual(fb.state.moves.map((m) => [m.dx, m.dy]), [[60, -25], [-30, 40]]);
  for (const m of fb.state.moves) {
    assert.equal(m.flags, 1, "相对位移 flags 只能置 MOUSEEVENTF_MOVE");
    assert.equal(m.flags & MOUSEEVENTF_ABSOLUTE, 0);
  }
  assert.throws(() => ctl.moveRelative(0, 0), (e) => e.code === "FORMAT");
  // 非接管模式由 desktop.apply 明确拒绝（此处验证控制器不依赖窗口回执位置）
  assert.equal(ctl.syntheticActive(), true);
});

test("点击前光标读回确认：SetCursorPos 假成功但光标未到位时重试一次后拒绝执行", async () => {
  const { createInputController } = require("../src/input-control");
  const fb = fakeWin32Backend();
  let setCalls = 0;
  // 模拟权限不足或被拦截：SetCursorPos 返回成功，GetCursorPos 读回仍停在原地
  fb.backend.setCursorPos = () => { setCalls++; return 1; };
  fb.backend.getCursorPos = () => ({ x: 500, y: 500 });
  const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
  assert.throws(() => ctl.alignPointerSync({ x: 700, y: 300 }), (e) => e.code === "POINTER_UNCONFIRMED");
  assert.equal(setCalls, 2, "读回不一致必须重试一次再放弃");
  await assert.rejects(() => ctl.alignPointer({ x: 700, y: 300 }, { settleMs: 0 }), (e) => e.code === "POINTER_UNCONFIRMED");

  // 容差内（1 像素偏差）视为到位；第一次差约 19px、第二次回到 1px 内时应重试成功
  const fb2 = fakeWin32Backend();
  let tries = 0;
  fb2.backend.setCursorPos = () => { tries++; return 1; };
  fb2.backend.getCursorPos = () => (tries === 1 ? { x: 719, y: 301 } : { x: 701, y: 300 });
  const ctl2 = createInputController({ backend: fb2.backend, sleep: async () => {} });
  assert.deepEqual(ctl2.alignPointerSync({ x: 700, y: 300 }), { x: 701, y: 300 });
  assert.equal(tries, 2);
});

test("窗口归属判定：GW_OWNER 多跳弹窗与 #32768 菜单放行，无关窗口与自身窗口拦截", () => {
  const { isRelatedWindow, isAllowedActive, isAllowedHitWindow } = require("../src/input-control");
  const WINS = {
    100: { pid: 42, owner: 0, root: 100, rootOwner: 100, cls: "MainWin", visible: true },
    200: { pid: 42, owner: 100, root: 200, rootOwner: 100, cls: "#32770", visible: true },
    201: { pid: 42, owner: 100, root: 201, rootOwner: 100, cls: "MidPopup", visible: true },
    202: { pid: 42, owner: 201, root: 202, rootOwner: 201, cls: "DeepPopup", visible: true },
    300: { pid: 42, owner: 0, root: 300, rootOwner: 300, cls: "#32768", visible: true },
    400: { pid: 77, owner: 0, root: 400, rootOwner: 400, cls: "OtherApp", visible: true },
    500: { pid: process.pid, owner: 0, root: 500, rootOwner: 500, cls: "Chrome_WidgetWin_1", visible: true },
    600: { pid: 42, owner: 100, root: 600, rootOwner: 100, cls: "HiddenDlg", visible: false },
    700: { pid: 88, owner: 0, root: 700, rootOwner: 700, cls: "Shell_TrayWnd", visible: true },
  };
  const backend = {
    getWindowPid: (h) => WINS[h]?.pid || 0,
    getAncestor: (h, f) => (f === 2 ? WINS[h]?.root : f === 3 ? WINS[h]?.rootOwner : 0),
    getOwner: (h) => WINS[h]?.owner || 0,
    className: (h) => WINS[h]?.cls || "",
    isVisible: (h) => !!WINS[h]?.visible,
  };
  const t = { h: 100, pid: 42 };
  for (const okH of [100, 200, 201, 202, 300]) {
    assert.equal(isRelatedWindow(backend, t, okH, { selfPid: process.pid }), true, "应放行关联窗口 " + okH);
    assert.equal(isAllowedActive(backend, t, okH, { selfPid: process.pid }), true);
    assert.equal(isAllowedHitWindow(backend, t, okH, { clickScope: "popups", selfPid: process.pid }), true);
  }
  assert.equal(isAllowedActive(backend, t, 600, { selfPid: process.pid }), false, "不可见弹窗不算有效前台");
  for (const badH of [400, 500, 700]) {
    assert.equal(isRelatedWindow(backend, t, badH, { selfPid: process.pid }), false);
    assert.equal(isAllowedActive(backend, t, badH, { selfPid: process.pid }), false);
    assert.equal(isAllowedHitWindow(backend, t, badH, { clickScope: "popups", selfPid: process.pid }), false);
  }
  // display 点击范围只额外放开非自身、非系统外壳窗口
  assert.equal(isAllowedHitWindow(backend, t, 400, { clickScope: "display", selfPid: process.pid }), true);
  assert.equal(isAllowedHitWindow(backend, t, 500, { clickScope: "display", selfPid: process.pid }), false);
  assert.equal(isAllowedHitWindow(backend, t, 700, { clickScope: "display", selfPid: process.pid }), false);
});

test("窗口归属子控件穿透：点击关联弹窗内的按钮等子控件放行，无关弹窗子控件与自身子控件仍拦截", () => {
  const { isRelatedWindow, isAllowedHitWindow } = require("../src/input-control");
  // 模拟 WindowFromPoint 返回弹窗内按钮句柄：子控件本身 GW_OWNER 为 0，GA_ROOT 是弹窗，GA_ROOTOWNER 返回弹窗自身
  const WINS = {
    100: { pid: 42, owner: 0, root: 100, rootOwner: 100, cls: "MainWin" },
    101: { pid: 42, owner: 0, root: 100, rootOwner: 100, cls: "Edit" }, // 主窗口内子控件
    200: { pid: 42, owner: 100, root: 200, rootOwner: 200, cls: "#32770" }, // 关联模态弹窗（属主 100）
    201: { pid: 42, owner: 0, root: 200, rootOwner: 200, cls: "Button" }, // 弹窗 200 内按钮子控件
    202: { pid: 42, owner: 0, root: 200, rootOwner: 200, cls: "Button" }, // 弹窗 200 内另一按钮
    210: { pid: 42, owner: 0, root: 400, rootOwner: 400, cls: "Button" }, // 无关窗口 400 内的子控件
    510: { pid: process.pid, owner: 0, root: 500, rootOwner: 500, cls: "Button" }, // AirPilot 自身窗口内按钮
    400: { pid: 77, owner: 0, root: 400, rootOwner: 400, cls: "OtherApp" },
    500: { pid: process.pid, owner: 0, root: 500, rootOwner: 500, cls: "Chrome_WidgetWin_1" },
  };
  const backend = {
    getWindowPid: (h) => WINS[h]?.pid || 0,
    getAncestor: (h, f) => (f === 2 ? WINS[h]?.root : f === 3 ? WINS[h]?.rootOwner : 0),
    getOwner: (h) => WINS[h]?.owner || 0,
    className: (h) => WINS[h]?.cls || "",
    isVisible: () => true,
  };
  const t = { h: 100, pid: 42 };
  for (const okChild of [101, 201, 202]) {
    assert.equal(isRelatedWindow(backend, t, okChild, { selfPid: process.pid }), true, "弹窗/主窗口子控件应放行 " + okChild);
    assert.equal(isAllowedHitWindow(backend, t, okChild, { clickScope: "popups", selfPid: process.pid }), true);
  }
  assert.equal(isRelatedWindow(backend, t, 210, { selfPid: process.pid }), false, "无关窗口的子控件不能放行");
  assert.equal(isAllowedHitWindow(backend, t, 210, { clickScope: "popups", selfPid: process.pid }), false);
  assert.equal(isAllowedHitWindow(backend, t, 510, { clickScope: "display", selfPid: process.pid }), false, "自身按钮任何范围都禁止点击");
});

test("合成活动宽限窗口：相对位移后异步光标回中 420ms 内不误判外部抢鼠标，560ms 后恢复检测", async () => {
  const { createInputController } = require("../src/input-control");
  const fb = fakeWin32Backend();
  let clock = 10000;
  const ctl = createInputController({ backend: fb.backend, sleep: async () => {}, now: () => clock });
  assert.equal(ctl.syntheticActive(), false, "未发生合成输入时不处于合成活动期");
  await ctl.moveRelative(120, -60, { h: 100, pid: 42 });
  clock += 420;
  assert.equal(ctl.syntheticActive(), true, "合成位移后 420ms 内的光标位置刷新仍视为合成活动（兼容 3D 视口回中）");
  clock += 140;
  assert.equal(ctl.syntheticActive(), false, "超过 500ms 宽限后恢复外部手动抢鼠标检测");
});

test("接管平滑拖拽：小步相对移动、中途切窗/异常/取消均无条件松开左键", async () => {
  const { createInputController } = require("../src/input-control");
  const t = { h: 100, pid: 42 };
  // 1) 正常完成：产生多次小步 MOUSEEVENTF_MOVE 且首尾正确按下/抬起
  {
    const fb = fakeWin32Backend();
    const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
    const res = await ctl.smoothDrag(t, [{ x: 100, y: 100 }, { x: 460, y: 100 }], { intervalMs: 0 });
    assert(res.points >= 20, "应拆成足够多的平滑子步，实际 " + res.points);
    assert.equal(fb.state.buttons[0], 2); // LEFTDOWN
    assert.equal(fb.state.buttons.at(-1), 4); // LEFTUP
    for (const m of fb.state.moves) {
      assert.equal(m.flags, 1);
      assert(Math.abs(m.dx) <= 15 && Math.abs(m.dy) <= 15, "单步位移不能瞬移跳点：" + m.dx);
    }
    assert.equal(ctl.heldCount(), 0);
    assert.equal(fb.state.cursor.x, 460);
  }
  // 2) 中途切到无关窗口：onStep 抛错时 finally 仍无视当前前台发 LEFTUP
  {
    const fb = fakeWin32Backend();
    const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
    let steps = 0;
    await assert.rejects(
      ctl.smoothDrag(t, [{ x: 100, y: 100 }, { x: 400, y: 200 }], {
        intervalMs: 0,
        checkStep: () => {
          if (++steps === 3) fb.state.foreground = 888; // 模拟拖拽中途切走窗口
          if (fb.state.foreground !== 100) throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" });
        },
      }),
      (e) => e.code === "WINDOW_CHANGED",
    );
    assert.equal(fb.state.buttons.at(-1), 4, "切窗异常路径最后一条鼠标事件必须是松开左键");
    assert.equal(ctl.heldCount(), 0);
  }
  // 3) 信号中途取消同样松开左键
  {
    const fb = fakeWin32Backend();
    const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
    const ac = new AbortController();
    await assert.rejects(
      ctl.smoothDrag(t, [{ x: 100, y: 100 }, { x: 500, y: 100 }], {
        intervalMs: 0,
        signal: ac.signal,
        checkStep: () => ac.abort(),
      }),
      (e) => e.code === "ABORTED",
    );
    assert.equal(fb.state.buttons.at(-1), 4);
    assert.equal(ctl.heldCount(), 0);
  }
});

test("releaseAllInput 只释放台账内按住的键鼠，不碰未登记键且幂等", () => {
  const { createInputController } = require("../src/input-control");
  const fb = fakeWin32Backend();
  const ctl = createInputController({ backend: fb.backend, sleep: async () => {} });
  ctl.pressButton("left");
  ctl.pressKey(65);
  assert.equal(ctl.heldCount(), 2);
  fb.state.foreground = 777;
  assert.equal(ctl.releaseAllInput(), 2);
  assert.equal(ctl.heldCount(), 0);
  const mouseUps = fb.state.sent.filter((s) => s.type === 0 && s.flags === 4);
  const keyUps = fb.state.sent.filter((s) => s.type === 1 && (s.flags & 2));
  assert.equal(mouseUps.length, 1); // pressButton 按下 1 次未松开，releaseAllInput 补发 1 次 LEFTUP
  assert.equal(keyUps.length, 1);
  assert.equal(ctl.releaseAllInput(), 0);
});

test("动态视野采集：默认窗口外扩裁剪，连续坏帧 auto 切整屏且粘性不抖回，单次坏帧重试恢复", async () => {
  const { createVisionCapture } = require("../src/capture");
  const { rectContains } = require("../src/vision");
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 } };
  const screenMock = {
    screenToDipRect: (_w, r) => r,
    dipToScreenRect: (_w, r) => r,
    getDisplayMatching: () => display,
  };
  const t = { h: 10, pid: 1, x: 300, y: 200, w: 300, height: 200 };

  // 场景 A：默认视野是窗口外扩 32px 局部裁剪，不是整屏图
  {
    const desktopCapturer = {
      getSources: async () => [{ display_id: "1", thumbnail: screenFakeImage({}).image }],
    };
    const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => ({ viewMode: "auto", viewPadding: 32 }), sleep: async () => {} });
    cap.beginTask();
    const r = await cap.captureFrame(t);
    assert.equal(r.frame.viewMode, "window");
    assert.equal(r.frame.cropRect.x, 268);
    assert.equal(r.image.getSize().width, 364);
    assert.equal(r.image.getSize().height, 264);
  }

  // 场景 B：单次瞬时废帧重试一次即恢复，不误切整屏
  {
    const imgs = [
      screenFakeImage({ blackRect: { x: 260, y: 160, width: 400, height: 300 } }).image,
      screenFakeImage({}).image,
    ];
    let idx = 0, calls = 0;
    const desktopCapturer = {
      getSources: async () => {
        calls++;
        return [{ display_id: "1", thumbnail: imgs[Math.min(idx++, imgs.length - 1)] }];
      },
    };
    const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => ({ viewMode: "auto" }), sleep: async () => {} });
    cap.beginTask();
    const r = await cap.captureFrame(t);
    assert.equal(r.frame.viewMode, "window");
    assert.equal(calls, 2, "单次瞬时坏帧应触发一次重抓");
  }

  // 场景 C：目标局部持续纯黑但屏幕其它位置正常 -> auto 切整屏返回健康整屏，且下一帧粘性保持不抖回
  {
    const badFull = screenFakeImage({ blackRect: { x: 260, y: 160, width: 400, height: 300 } }).image;
    const goodFull = screenFakeImage({}).image;
    let current = badFull;
    const desktopCapturer = { getSources: async () => [{ display_id: "1", thumbnail: current }] };
    const events = [];
    const cap = createVisionCapture({
      desktopCapturer, screen: screenMock, desktop: { check() {} },
      getConfig: () => ({ viewMode: "auto" }), sleep: async () => {},
      onViewChange: (e) => events.push(e),
    });
    cap.beginTask();
    const r1 = await cap.captureFrame(t);
    assert.equal(r1.frame.viewMode, "screen");
    assert.equal(r1.frame.reason, "window_bad_frames");
    assert.equal(r1.image.getSize().width, 1200);
    assert(rectContains(r1.frame.cropRect, { x: 300, y: 200, width: 300, height: 200 }));
    assert.equal(events.length, 1);
    // 画面恢复正常后本轮任务仍保持整屏，不来回抖动
    current = goodFull;
    const r2 = await cap.captureFrame(t);
    assert.equal(r2.frame.viewMode, "screen");
    assert.equal(events.length, 1);
    cap.endTask();
    assert.equal(cap.getState().mode, "window");
  }
});

test("动态视野隐私：viewMode=window 遇连续坏帧绝不返回整屏，且立即压过旧粘性整屏状态", async () => {
  const { createVisionCapture } = require("../src/capture");
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 } };
  const screenMock = { screenToDipRect: (_w, r) => r, dipToScreenRect: (_w, r) => r, getDisplayMatching: () => display };
  const t = { h: 10, pid: 1, x: 300, y: 200, w: 300, height: 200 };
  let cfg = { viewMode: "auto" };
  const blackTarget = screenFakeImage({ blackRect: { x: 260, y: 160, width: 400, height: 300 } }).image;
  let img = blackTarget;
  const desktopCapturer = { getSources: async () => [{ display_id: "1", thumbnail: img }] };
  const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => cfg, sleep: async () => {} });
  cap.beginTask();
  // 先在 auto 下切到粘性整屏
  assert.equal((await cap.captureFrame(t)).frame.viewMode, "screen");
  // 用户切严格 window 档：立即压过粘性整屏，即使屏幕其它区域有内容也绝不发整屏，而是明确报错
  cfg = { viewMode: "window" };
  await assert.rejects(() => cap.captureFrame(t), (e) => e.code === "FRAME_UNHEALTHY" && e.frameReason === "solid_black");
  // 恢复正常窗口画面后严格 window 档只返回局部裁剪
  img = screenFakeImage({}).image;
  const okR = await cap.captureFrame(t);
  assert.equal(okR.frame.viewMode, "window");
  assert.equal(okR.image.getSize().width, 364);
});

test("动态视野：关联弹窗或菜单超出窗口外扩框时 auto 切整屏、window 走局部并集", async () => {
  const { createVisionCapture } = require("../src/capture");
  const { rectContains } = require("../src/vision");
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 } };
  const screenMock = { screenToDipRect: (_w, r) => r, dipToScreenRect: (_w, r) => r, getDisplayMatching: () => display };
  const t = { h: 10, pid: 1, x: 300, y: 200, w: 300, height: 200 };
  const menuPopup = { hwnd: 99, rect: { x: 950, y: 500, width: 220, height: 260 }, isMenu: true }; // 超出窗口 +32px 外扩框
  const desktopCapturer = { getSources: async () => [{ display_id: "1", thumbnail: screenFakeImage({}).image }] };
  const desktopMock = { check() {}, listRelatedPopups: () => [menuPopup] };

  const autoCap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: desktopMock, getConfig: () => ({ viewMode: "auto" }), sleep: async () => {} });
  autoCap.beginTask();
  const ar = await autoCap.captureFrame(t);
  assert.equal(ar.frame.viewMode, "screen");
  assert.equal(ar.frame.reason, "popup_outside_window");

  const winCap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: desktopMock, getConfig: () => ({ viewMode: "window" }), sleep: async () => {} });
  winCap.beginTask();
  const wr = await winCap.captureFrame(t);
  assert.equal(wr.frame.viewMode, "window", "严格窗口档绝不因菜单越界切整屏");
  assert.equal(wr.frame.popupUnion, true);
  assert(rectContains(wr.frame.cropRect, menuPopup.rect));
  assert(wr.frame.cropRect.width < 1200 && wr.frame.cropRect.height < 800);
});

test("覆盖层防采集：默认 setContentProtection(true)，setCaptureProtection 热切换与构造参数可关", async () => {
  const { EventEmitter } = require("node:events");
  const { createOverlayManager } = require("../src/overlay");
  function makeHarness(extra = {}) {
    const ipcMain = new EventEmitter();
    const calls = [];
    const fakeWinObj = {
      setIgnoreMouseEvents: () => {},
      setAlwaysOnTop: () => {},
      setContentProtection: (v) => calls.push(v),
      setBounds: () => {},
      isDestroyed: () => false,
      isVisible: () => false,
      showInactive: () => {},
      hide: () => {},
      on: () => {},
      loadFile: () => Promise.resolve(),
      destroy: () => {},
      webContents: { on: () => {}, send: () => {} },
    };
    const mgr = createOverlayManager({
      BrowserWindow: function () { return fakeWinObj; },
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      ipcMain, preloadPath: "p", htmlPath: "h", ...extra,
    });
    return { mgr, calls };
  }
  const h1 = makeHarness();
  await h1.mgr.warm();
  assert.deepEqual(h1.calls, [true], "默认必须在建窗时对覆盖层开启防采集");
  h1.mgr.setCaptureProtection(false);
  assert.deepEqual(h1.calls, [true, false]);
  h1.mgr.setCaptureProtection(true);
  assert.deepEqual(h1.calls, [true, false, true]);
  h1.mgr.destroy();

  const h2 = makeHarness({ captureProtection: false });
  await h2.mgr.warm();
  assert.deepEqual(h2.calls, [false]);
  h2.mgr.destroy();
});

test("引擎集成：captureFrame 的 cropRect 透传到 executeAction，move_rel 免确认、view_changed 与收尾释放", async (t) => {
  const world = { version: 10, switched: false, begin: 0, end: 0, release: 0 };
  const baseIo = makeFakeIO(world);
  const winRect = { x: 64, y: 64, width: 864, height: 664 };
  const screenRect = { x: 0, y: 0, width: 1920, height: 1080 };
  const execCtxs = [];
  const io = {
    ...baseIo,
    captureFrame: async () => world.switched
      ? { image: makeFakeImage(++world.version), frame: { viewMode: "screen", cropRect: screenRect, reason: "popup_outside_window" } }
      : { image: makeFakeImage(++world.version), frame: { viewMode: "window", cropRect: winRect, reason: "window_crop" } },
    beginTask: () => { world.begin++; },
    endTask: () => { world.end++; },
    releaseHeldInput: () => { world.release++; },
    executeAction: async (t, action, signal, check, ctx) => {
      baseIo.executeAction(t, action, signal, check);
      execCtxs.push(ctx);
      if (action.action === "move_rel") world.switched = true;
    },
  };
  let confirmCalls = 0, modelCall = 0;
  const bodies = [];
  mockFetch(t, (_url, init) => {
    bodies.push(JSON.parse(init.body));
    modelCall++;
    return okJson(textResp(modelCall === 1 ? '{"action":"move_rel","dx":150,"dy":-60}' : '{"action":"done","status":"completed"}'));
  });
  const cfg = models.normalizeSettings({
    strategy: "react", approval: "always", maxSteps: 6, maxFormatRetries: 0, stepDelayMs: 0,
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } },
    roles: { policy: "v1" },
  });
  const events = [];
  const engine = createEngine({
    io, getConfig: () => cfg,
    hooks: { confirm: async () => { confirmCalls++; return true; } },
  });
  const r = await engine.runTask({
    instruction: "向右转动 3D 视角", target: { h: 1, w: 800, height: 600, x: 96, y: 96 },
    onEvent: (ev) => events.push(ev),
  });
  assert.equal(r.ok, true, r.reason);
  assert.equal(confirmCalls, 0, "move_rel 与 move 同属 L0 三档免确认，approval=always 也不弹卡");
  assert.equal(execCtxs.length, 1);
  assert.deepEqual(execCtxs[0].frame.cropRect, winRect, "透传给执行器的 cropRect 必须与模型所见图一致");
  assert.equal(world.begin, 1);
  assert.equal(world.end, 1);
  assert(world.release >= 1);
  assert(events.some((e) => e.type === "view_changed" && e.viewMode === "screen" && e.reason === "popup_outside_window"));
  assert.equal(r.steps[0].action.action, "move_rel");
  const secondUserText = bodies[1].messages.at(-1).content[0].text;
  assert(secondUserText.includes("整屏画面"), "切整屏后模型提示里必须说明当前是整屏图，实际：" + secondUserText);

  // 异常路径同样保证 endTask 与 releaseHeldInput 执行
  let endOnErr = 0, relOnErr = 0;
  const errIo = {
    ...makeFakeIO({ version: 1 }),
    beginTask: async () => {},
    endTask: async () => { endOnErr++; },
    releaseHeldInput: () => { relOnErr++; },
    checkTarget: () => { throw Object.assign(Error("窗口切走了"), { code: "WINDOW_CHANGED" }); },
  };
  const errEng = createEngine({ io: errIo, getConfig: () => cfg });
  const er = await errEng.runTask({ instruction: "点按钮", target: { h: 1, x: 0, y: 0, w: 100, height: 100 } });
  assert.equal(er.failureKind, "window_changed");
  assert.equal(endOnErr, 1);
  assert.equal(relOnErr, 1);
});

test("动态视野坐标映射与整屏提示：重采外框漂移不改变模型坐标外框，首帧兜底整屏发 view_changed", async (t) => {
  const winRect = { x: 80, y: 90, width: 520, height: 380 };
  const screenRect = { x: 0, y: 0, width: 1920, height: 1080 };
  const baseCfg = models.normalizeSettings({
    strategy: "react", approval: "always", maxSteps: 5, maxFormatRetries: 0, stepDelayMs: 0,
    viewMode: "auto",
    profiles: { v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "m", protocol: "json" } },
    roles: { policy: "v1" },
  });
  const target = { h: 1, pid: 11, x: 80, y: 90, w: 520, height: 380 };

  // 子场景 1：模型在窗口外扩图上给 move 坐标后，执行前重采已切到整屏，坐标外框仍须是模型所见的 winRect
  {
    let n = 0;
    const seenFrames = [];
    const io = {
      ...makeFakeIO({ version: 1 }),
      captureFrame: async () => {
        n++;
        return n === 1
          ? { image: makeFakeImage(n), frame: { viewMode: "window", cropRect: winRect, reason: "window_crop" } }
          : { image: makeFakeImage(n), frame: { viewMode: "screen", cropRect: screenRect, reason: "popup_outside_window" } };
      },
      executeAction: async (t, a, signal, check, ctx) => { check && check(); seenFrames.push(ctx.frame); },
    };
    let mc = 0;
    mockFetch(t, () => { mc++; return okJson(textResp(mc === 1 ? "{\"action\":\"move\",\"x\":500,\"y\":500}" : "{\"action\":\"done\",\"status\":\"completed\"}")); });
    const engine = createEngine({ io, getConfig: () => baseCfg });
    const r = await engine.runTask({ instruction: "悬停窗口中心", target });
    assert.equal(r.ok, true, r.reason);
    assert(seenFrames.length >= 1);
    assert.deepEqual(seenFrames[0].cropRect, winRect, "执行前重采外框变化时，模型坐标必须仍按模型所见截图外框换算");
    assert.equal(seenFrames[0].viewMode, "window");
  }

  // 子场景 2：approval=always 点击确认后重采变成整屏，点击坐标仍按确认前模型所见的窗口图外框映射
  {
    let n = 0;
    const seenFrames = [];
    let confirmed = 0;
    const io = {
      ...makeFakeIO({ version: 10 }),
      captureFrame: async () => {
        n++;
        return n === 1
          ? { image: makeFakeImage(n), frame: { viewMode: "window", cropRect: winRect, reason: "window_crop" } }
          : { image: makeFakeImage(n), frame: { viewMode: "screen", cropRect: screenRect, reason: "popup_outside_window" } };
      },
      executeAction: async (t, a, signal, check, ctx) => { check && check(); seenFrames.push(ctx.frame); },
    };
    let mc = 0;
    mockFetch(t, () => { mc++; return okJson(textResp(mc === 1 ? "{\"action\":\"click\",\"x\":500,\"y\":500}" : "{\"action\":\"done\",\"status\":\"completed\"}")); });
    const engine = createEngine({
      io, getConfig: () => baseCfg,
      hooks: { confirm: async () => { confirmed++; return true; } },
    });
    const r = await engine.runTask({ instruction: "点击窗口中心", target });
    assert.equal(r.ok, true, r.reason);
    assert.equal(confirmed, 1);
    assert(seenFrames.length >= 1);
    assert.deepEqual(seenFrames[0].cropRect, winRect, "确认后重采外框变化时，点击坐标仍须映射到模型所见外框");
  }

  // 子场景 3：auto 档下任务首帧即触发废帧/弹窗兜底整屏，也必须立刻发出 view_changed 供界面提示「临时看整屏」
  {
    const io = {
      ...makeFakeIO({ version: 50 }),
      captureFrame: async () => ({ image: makeFakeImage(50), frame: { viewMode: "screen", cropRect: screenRect, reason: "window_bad_frames" } }),
    };
    let mc = 0;
    mockFetch(t, () => { mc++; return okJson(textResp("{\"action\":\"done\",\"status\":\"completed\"}")); });
    const events = [];
    const engine = createEngine({ io, getConfig: () => baseCfg });
    const r = await engine.runTask({ instruction: "看画面", target, onEvent: (ev) => events.push(ev) });
    assert.equal(r.ok, true, r.reason);
    const vc = events.filter((e) => e.type === "view_changed" && e.viewMode === "screen");
    assert.equal(vc.length, 1, "首帧兜底切整屏也必须发一次 view_changed");
    assert.equal(vc[0].reason, "window_bad_frames");
  }

  // 子场景 4：用户显式选择 screen 档时首帧就是整屏属于用户主动选择，不发临时切换提示
  {
    const cfgScreen = { ...baseCfg, viewMode: "screen" };
    const io = {
      ...makeFakeIO({ version: 70 }),
      captureFrame: async () => ({ image: makeFakeImage(70), frame: { viewMode: "screen", cropRect: screenRect, reason: "config_screen" } }),
    };
    mockFetch(t, () => okJson(textResp("{\"action\":\"done\",\"status\":\"completed\"}")));
    const events = [];
    const engine = createEngine({ io, getConfig: () => cfgScreen });
    const r = await engine.runTask({ instruction: "看整屏", target, onEvent: (ev) => events.push(ev) });
    assert.equal(r.ok, true, r.reason);
    assert(!events.some((e) => e.type === "view_changed"), "用户显式整屏档不应误报临时看整屏");
  }
});

test("DuplexSession 看门狗：关联弹窗前台与合成移动不误杀，无关切窗立即取消并释放键鼠", async (t) => {
  let fakeActive = 300, fakeSynthetic = false, pos = { x: 100, y: 100 };
  let switched = 0, released = 0;
  const session = new DuplexSession({
    getConfig: () => ({ mode: "text", takeMouse: true }),
    engine: { runTask: () => new Promise(() => {}), clearSessionGrants: () => {} },
    test: false,
    onChange: () => {},
    onWindowSwitch: () => { switched++; },
    releaseHeldInput: () => { released++; },
    watchIO: {
      active: () => fakeActive,
      pointer: () => ({ ...pos }),
      busy: () => false,
      isAllowedActive: (target, h) => h === target.h || h === 300,
      syntheticActive: () => fakeSynthetic,
    },
  });
  t.after(() => { session.cancelTask("cleanup"); });
  const firstP = session.submitText("拖拽测试", { h: 55, label: "3D" });
  firstP.catch(() => {});
  await waitFor(() => !!session.active);
  assert(session.active, "任务应已启动");
  // 前台是菜单 300，看门狗 isAllowedActive 放行
  await new Promise((r) => setTimeout(r, 90));
  assert(session.active, "关联菜单前台不应触发取消");
  assert.equal(switched, 0);
  // 合成拖拽期间光标移动超过 15px 不误判为用户抢鼠标
  fakeSynthetic = true;
  pos = { x: 500, y: 500 };
  await new Promise((r) => setTimeout(r, 90));
  assert(session.active, "合成拖拽光标位移不应被看门狗误杀");
  // 合成结束进入冷却期后，外部用户在 120ms 冷却之外大幅移动光标才判手动接管
  fakeSynthetic = false;
  pos = { x: 900, y: 900 };
  // 注意：syntheticActive 刚变 false 时若仍在内部 120ms 冷却之外，由 desktop 侧 now 决定；这里 mock 直接 false
  await waitFor(() => !session.active, 1000);
  assert(switched === 0);
  assert(released >= 1, "取消任务时必须调用松手释放");

  // 再次启动并切到完全无关窗口 999：立即按切窗取消
  const secondP = session.submitText("第二次", { h: 55, label: "3D" });
  secondP.catch(() => {});
  await waitFor(() => !!session.active);
  fakeActive = 999;
  await waitFor(() => switched >= 1, 1000);
  assert.equal(session.active, null);
});

test("DuplexSession 看门狗：跨应用任务自动弹出新窗口时无键鼠介入平滑跟进，用户手动切窗仍立即取消", async (t) => {
  let fakeActive = 55;
  let fakeBusy = false;
  let switched = 0;
  let pos = { x: 100, y: 100 };
  const target = { h: 55, label: "WindowsTerminal" };
  const session = new DuplexSession({
    getConfig: () => ({ mode: "text", takeMouse: true }),
    engine: { runTask: () => new Promise(() => {}), clearSessionGrants: () => {} },
    test: false,
    onChange: () => {},
    onWindowSwitch: () => { switched++; },
    releaseHeldInput: () => {},
    watchIO: {
      active: () => fakeActive,
      identify: (h) => (h === 888 ? { h: 888, label: "msedge", title: "Edge" } : null),
      pointer: () => ({ ...pos }),
      busy: () => fakeBusy,
      isAllowedActive: (tg, h) => h === tg.h,
      syntheticActive: () => false,
    },
  });
  t.after(() => { session.cancelTask("cleanup"); });
  const p = session.submitText("写完用 Edge 打开", target);
  p.catch(() => {});
  await waitFor(() => !!session.active);
  // 程序自动弹出 Edge (888)，无用户键鼠介入 -> 平滑跟进 target，不取消任务
  fakeActive = 888;
  await new Promise((r) => setTimeout(r, 90));
  assert(session.active, "跨应用自动弹出新窗口不应误杀任务");
  assert.equal(switched, 0);
  assert.equal(target.h, 888);
  assert.equal(target.label, "msedge");
  // 用户手动按键切去其他窗口 999 -> 仍立即触发切窗取消
  fakeBusy = true;
  fakeActive = 999;
  await waitFor(() => switched >= 1, 1000);
  assert.equal(session.active, null);
});

test("control config 接口支持看屏与防采集参数校验与透传", async () => {
  const { createControlBridge } = require("../src/control");
  const uiCalls = [];
  const session = {
    status: "就绪",
    active: null,
    pendingConfirm: null,
    snapshot() { return { mic: false, hold: false, status: this.status, detail: "", heard: "", panel: "", confirm: null, busy: false, instruction: "" }; },
  };
  const cfgMock = models.normalizeSettings({});
  const bridge = createControlBridge({
    session,
    ui: async (op, v) => { uiCalls.push([op, v]); if (op === "quick") Object.assign(cfgMock, v); },
    getBar: () => null,
    getCfg: () => cfgMock,
    publicSettings: () => cfgMock,
  });
  // 直接走控制桥处理函数，不监听端口，避免遗留 HTTP 句柄
  const r = await bridge.handle("config", { viewMode: "window", viewPadding: 40, clickScope: "display", overlayCaptureProtection: "false" });
  assert.equal(r.cfg.viewMode, "window");
  assert.equal(r.cfg.viewPadding, 40);
  assert.equal(r.cfg.clickScope, "display");
  assert.equal(r.cfg.overlayCaptureProtection, false);
  await assert.rejects(() => bridge.handle("config", { viewMode: "bad" }));
  await assert.rejects(() => bridge.handle("config", { viewPadding: 12 }));
  await assert.rejects(() => bridge.handle("config", { clickScope: "everywhere" }));
  await assert.rejects(() => bridge.handle("config", { viewPadding: 49 }));
  assert.equal(uiCalls.length, 1, "非法参数必须在本地拒绝、不下发 quick");
});

// ==================== 触发与节奏四项改造单测 ====================

function rhythmCfg(extra = {}) {
  return models.normalizeSettings({
    strategy: "react",
    approval: "always",
    maxSteps: 10,
    stepDelayMs: 0,
    roles: { policy: "v1" },
    profiles: {
      v1: { kind: "vision", url: "http://127.0.0.1:8080/v1", model: "mock-rhythm", protocol: "json" },
    },
    ...extra,
  });
}

test("sleep/inspect 原语白名单校验、协议 FORMAT 分级与工具 schema", () => {
  const { normalizeAction, ProtocolError } = require("../src/protocols");
  const { computerTool, assistSystemPrompt } = require("../src/engine");
  const { assistTool } = require("../src/models");

  assert.deepEqual(valid({ action: "sleep", ms: 0 }), { action: "sleep", ms: 0 });
  assert.deepEqual(valid({ action: "sleep", ms: 350.5 }), { action: "sleep", ms: 350.5 });
  for (const bad of [-1, NaN, Infinity, -Infinity, "500", undefined, null]) {
    assert.throws(() => valid({ action: "sleep", ms: bad }));
    assert.throws(
      () => normalizeAction({ action: "sleep", ms: bad }),
      (e) => e instanceof ProtocolError && e.kind === "FORMAT",
      "sleep 非法 ms 应为 FORMAT 可重问而非 UNSAFE: " + String(bad),
    );
  }
  assert.throws(() => normalizeAction({ action: "sleep" }), (e) => e.kind === "FORMAT");
  assert.deepEqual(normalizeAction({ action: "sleep", ms: 250 }), { action: "sleep", ms: 250 });
  assert.deepEqual(normalizeAction({ action: "inspect", ms: 99, x: 10 }), { action: "inspect" });
  assert.deepEqual(valid({ action: "inspect", x: 1 }), { action: "inspect" });

  for (const tool of [assistTool({ allowDone: true }), computerTool(true)]) {
    const itemProps = tool.function.parameters.properties.steps
      ? tool.function.parameters.properties.steps.items.properties
      : tool.function.parameters.properties;
    assert(itemProps.action.enum.includes("sleep"));
    assert(itemProps.action.enum.includes("inspect"));
    assert.equal(itemProps.ms.minimum, 0);
  }
  const prompt = assistSystemPrompt({ maxBatchActions: 3 });
  assert(prompt.includes("sleep") && prompt.includes("inspect") && prompt.includes("动画"));
  assert.equal(models.normalizeSettings({}).freshFrameTimeoutMs, 2500);
  assert.equal(models.normalizeSettings({ sleepMaxSingleMs: 99999 }).sleepMaxSingleMs, 10000);
  assert.equal(models.normalizeSettings({ sleepTotalBudgetMs: 10 }).sleepTotalBudgetMs, 1000);
});

test("物理输入监视器区分自身注入与物理键鼠，排除修饰键并支持抑制与锚点更新", () => {
  const { createPhysicalInputMonitor, NON_TYPING_VK } = require("../src/input-monitor");
  const { SYNTHETIC_EXTRA_INFO, buildKeyboardInput, buildMouseInput, createInputController } = require("../src/input-control");

  // INPUT 结构偏移：键盘 dwExtraInfo@24，鼠标 dwExtraInfo@32
  assert.equal(buildKeyboardInput(65, 0).readBigUInt64LE(24), BigInt(SYNTHETIC_EXTRA_INFO));
  assert.equal(buildKeyboardInput(65, 0).readUInt32LE(24), SYNTHETIC_EXTRA_INFO);
  assert.equal(buildMouseInput({ flags: 2 }).readBigUInt64LE(32), BigInt(SYNTHETIC_EXTRA_INFO));

  // sendBatch 统一入口登记合成活动并一次性批量发送
  let batchCalls = 0, batchSize = 0;
  const ctl = createInputController({
    backend: {
      sendInput: (n, buf) => { batchCalls++; batchSize = n; assert.equal(buf.length, n * 40); return n; },
    },
    now: () => 1000,
  });
  ctl.sendBatch([buildKeyboardInput(65, 0), buildKeyboardInput(65, 2)]);
  assert.equal(batchCalls, 1);
  assert.equal(batchSize, 2);
  assert.equal(ctl.syntheticActive(), true);

  const seen = [];
  let suppressed = false;
  let backendStarted = false, backendStopped = false;
  const mon = createPhysicalInputMonitor({
    backend: {
      start(cb) { this.cb = cb; backendStarted = true; },
      stop() { backendStopped = true; },
      getCursorPos: () => ({ x: 50, y: 50 }),
    },
    isSuppressed: () => suppressed,
    moveThresholdPx: 12,
    onIntervene: (info) => seen.push(info),
  });
  mon.start();
  assert.equal(backendStarted, true);

  // 自身注入：带 INJECTED 标志或魔数的键鼠一律不触发
  mon.handleEvent({ kind: "key", vk: 65, down: true, flags: 0x10, extraInfo: 0 });
  mon.handleEvent({ kind: "key", vk: 66, down: true, flags: 0, extraInfo: SYNTHETIC_EXTRA_INFO });
  mon.handleEvent({ kind: "mouse", type: "leftdown", flags: 0x01, extraInfo: 0 });
  mon.handleEvent({ kind: "mouse", type: "leftdown", flags: 0, extraInfo: String(SYNTHETIC_EXTRA_INFO) });
  assert.equal(seen.length, 0, "自身合成事件不得触发让权");

  // 纯修饰键不触发
  for (const vk of NON_TYPING_VK) mon.handleEvent({ kind: "key", vk, down: true, flags: 0, extraInfo: 0 });
  assert.equal(seen.length, 0);

  // 合成光标大跳到 (1000,1000) 后更新锚点，(1005,1005) 微动不触发
  mon.handleEvent({ kind: "mouse", type: "move", x: 1000, y: 1000, flags: 1, extraInfo: 0 });
  mon.handleEvent({ kind: "mouse", type: "move", x: 1005, y: 1005, flags: 0, extraInfo: 0 });
  assert.equal(seen.length, 0, "合成大跳后阈值内微动不得误报");

  // 抑制态下物理点击也不触发（例如用户正在 AirPilot 确认卡或输入框上操作）
  suppressed = true;
  mon.handleEvent({ kind: "mouse", type: "leftdown", x: 1000, y: 1000, flags: 0, extraInfo: 0 });
  assert.equal(seen.length, 0);
  suppressed = false;

  // 超阈值物理鼠标移动触发一次后不再重复回调
  mon.handleEvent({ kind: "mouse", type: "move", x: 1040, y: 1040, flags: 0, extraInfo: 0 });
  mon.handleEvent({ kind: "key", vk: 13, down: true, flags: 0, extraInfo: 0 });
  assert.equal(seen.length, 1);

  mon.stop();
  assert.equal(backendStopped, true);

  // 新监视器：非修饰物理按键与滚轮均可触发
  const keys = [];
  const mon2 = createPhysicalInputMonitor({
    backend: { start() {}, stop() {} },
    onIntervene: (i) => keys.push(i),
  });
  mon2.start();
  mon2.handleEvent({ kind: "key", vk: 91, down: false, flags: 0, extraInfo: 0 }); // keyup 不触发
  mon2.handleEvent({ kind: "key", vk: 65, down: true, flags: 0, extraInfo: 0 });
  assert.equal(keys.length, 1);
  mon2.stop();
});

test("capture.js 新鲜帧栅栏拦截旧帧与纯色废帧、超时与取消保护", async () => {
  const { createVisionCapture } = require("../src/capture");
  const { failureKindForError } = require("../src/recovery");
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 } };
  const screenMock = {
    screenToDipRect: (_w, r) => r,
    dipToScreenRect: (_w, r) => r,
    getDisplayMatching: () => display,
  };
  const t = { h: 10, pid: 1, x: 300, y: 200, w: 300, height: 200 };
  const goodImg = screenFakeImage({}).image;
  const blackImg = screenFakeImage({ blackRect: { x: 0, y: 0, width: 1200, height: 800 } }).image;

  // 1. 旧帧拦截：阈值设在当前时刻后 70ms，此前采集到的帧必须被栅栏拦下
  {
    let calls = 0;
    const desktopCapturer = { getSources: async () => { calls++; return [{ display_id: "1", thumbnail: goodImg }]; } };
    const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => ({ viewMode: "auto", viewPadding: 32 }), solidRetries: 0 });
    cap.beginTask();
    const minAfter = performance.now() + 70;
    const r = await cap.captureFrame(t, undefined, { minCapturedAfter: minAfter, timeoutMs: 2000 });
    assert(r.frame.capturedAt > minAfter, "放行帧采集时刻必须严格大于阈值");
    assert(r.frame.deferredFrames >= 1, "应至少拦截一帧过早采集的旧画面");
    assert(calls >= 2);
    cap.endTask();
  }

  // 2. 纯色废帧在栅栏内重试而不抛给调用方；非栅栏模式仍保持原 FRAME_UNHEALTHY 行为
  {
    let img = blackImg, calls = 0;
    const desktopCapturer = {
      getSources: async () => {
        calls++;
        if (calls >= 4) img = goodImg;
        return [{ display_id: "1", thumbnail: img }];
      },
    };
    const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => ({ viewMode: "window", viewPadding: 32 }), solidRetries: 0 });
    cap.beginTask();
    await assert.rejects(() => cap.captureFrame(t), (e) => e.code === "FRAME_UNHEALTHY");
    calls = 0; img = blackImg;
    const minAfter = performance.now() - 1;
    const r = await cap.captureFrame(t, undefined, { minCapturedAfter: minAfter, timeoutMs: 1500 });
    assert(r.frame.deferredFrames >= 3, "纯色废帧应在栅栏内计入延迟次数");
    assert.equal(img, goodImg);
    cap.endTask();
  }

  // 3. 栅栏超时抛 FRESH_FRAME_TIMEOUT 且映射为 fresh_frame_timeout；外部取消立即抛 ABORTED
  {
    const desktopCapturer = { getSources: async () => [{ display_id: "1", thumbnail: goodImg }] };
    const cap = createVisionCapture({ desktopCapturer, screen: screenMock, desktop: { check() {} }, getConfig: () => ({ viewMode: "window", viewPadding: 32 }), solidRetries: 0 });
    cap.beginTask();
    await assert.rejects(
      () => cap.captureFrame(t, undefined, { minCapturedAfter: performance.now() + 5000, timeoutMs: 120 }),
      (e) => e.code === "FRESH_FRAME_TIMEOUT" && failureKindForError(e) === "fresh_frame_timeout",
    );
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);
    const t0 = Date.now();
    await assert.rejects(
      () => cap.captureFrame(t, ac.signal, { minCapturedAfter: performance.now() + 5000, timeoutMs: 3000 }),
      (e) => e.code === "ABORTED",
    );
    assert(Date.now() - t0 < 1000, "外部取消必须即时打断栅栏等待");
    cap.endTask();
  }
});

test("引擎新鲜帧栅栏：动作完成后模型收到晚于动作完成时刻的画面与结果反馈", async (t) => {
  const { createEngine } = require("../src/engine");
  const world = { version: 1 };
  const stampByUrl = new Map();
  let actionFinishedAt = 0;
  let capCalls = 0, minAfterSeen = 0;

  const io = {
    checkUnchanged: true,
    identifyTarget: () => ({ h: 1, label: "Win" }),
    checkTarget: () => {},
    sensitiveHint: async () => "",
    sleep: (ms, sig) => new Promise((resolve, reject) => {
      const tm = setTimeout(resolve, Math.min(ms, 10));
      sig?.addEventListener("abort", () => { clearTimeout(tm); reject(Object.assign(Error("aborted"), { code: "ABORTED" })); }, { once: true });
    }),
    captureFrame: async (_t, _sig, opts) => {
      capCalls++;
      const idx = capCalls;
      if (opts?.minCapturedAfter) minAfterSeen = Math.max(minAfterSeen, opts.minCapturedAfter);
      let stamp = performance.now();
      // 动作后的第一次取帧故意返回一张动作完成前的旧画面，验证引擎栅栏拦截
      if (idx === 3 && actionFinishedAt > 0) stamp = actionFinishedAt - 50;
      const versioned = makeFakeImage(idx + (idx === 3 && actionFinishedAt > 0 ? 0 : 20));
      stampByUrl.set(versioned.toDataURL(), stamp);
      return {
        image: versioned,
        frame: { viewMode: "window", cropRect: { x: 0, y: 0, width: 200, height: 120 }, capturedAt: stamp, epoch: 1, reason: "test" },
      };
    },
    executeAction: async () => {
      await new Promise((r) => setTimeout(r, 15));
      actionFinishedAt = performance.now();
      world.version++;
    },
  };
  const userTexts = [];
  const modelSawStamps = [];
  mockFetch(t, (_url, init) => {
    const body = JSON.parse(init.body);
    userTexts.push(body.messages[1].content[0].text);
    const url = body.messages[1].content[1].image_url.url;
    modelSawStamps.push(stampByUrl.get(url));
    if (userTexts.length === 1) return okJson(textResp('{"action":"click","x":400,"y":500}'));
    return okJson(textResp('{"action":"done","status":"completed"}'));
  });
  const cfg = rhythmCfg();
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => true } });
  const r = await engine.runTask({ instruction: "点击按钮", target: { h: 1, label: "Win" } });
  assert.equal(r.ok, true, r.reason);
  assert(actionFinishedAt > 0);
  assert(minAfterSeen >= actionFinishedAt, "传给采集层的最小采集时刻应不早于动作完成时刻");
  assert(modelSawStamps[1] > actionFinishedAt, "模型下一轮看到的画面采集时刻必须严格晚于动作完成时刻");
  assert(userTexts[1].includes("click") && /已执行|已发出/.test(userTexts[1]), "模型输入必须携带动作执行结果反馈");
});

test("物理介入让权：长 sleep 与执行中动作立即中断、释放按键、归 user_input 而非 cancelled", async (t) => {
  const { createEngine } = require("../src/engine");
  const { createPhysicalInputMonitor } = require("../src/input-monitor");

  // 场景 A：长 sleep 期间物理按键介入，立即结束并释放按键，后续批动作零落地
  {
    let monitorRef = null, releaseCalls = 0, execCalls = 0, monitorStopped = false;
    const io = {
      checkUnchanged: false,
      identifyTarget: () => ({ h: 1, label: "Win" }),
      checkTarget: () => {},
      sensitiveHint: async () => "",
      captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now(), viewMode: "window" } }),
      sleep: (ms, signal) => new Promise((resolve, reject) => {
        const tm = setTimeout(resolve, ms); // 不夹紧，真实等待 ms，靠 signal 打断
        signal?.addEventListener("abort", () => { clearTimeout(tm); reject(Object.assign(Error("aborted"), { code: "ABORTED" })); }, { once: true });
      }),
      executeAction: async () => { execCalls++; },
      releaseHeldInput: () => { releaseCalls++; },
    };
    let monitorApi = null;
    io.createInputMonitor = ({ onIntervene }) => {
      const mon = createPhysicalInputMonitor({
        backend: { start(cb) { monitorApi = cb; }, stop() { monitorStopped = true; } },
        onIntervene,
      });
      return { start: () => mon.start(), stop: () => { mon.stop(); monitorStopped = true; }, fire: (e) => mon.handleEvent(e) };
    };
    mockFetch(t, () => okJson(textResp('{"steps":[{"action":"sleep","ms":8000},{"action":"click","x":300,"y":300}]}')));
    const cfg = rhythmCfg({ maxBatchActions: 3 });
    const engine = createEngine({ io, getConfig: () => cfg });
    const t0 = Date.now();
    const p = engine.runTask({ instruction: "推进目标任务", target: { h: 1, label: "Win" }, gateToken: new Gate().begin() });
    await new Promise((r) => setTimeout(r, 60));
    // 取第一个模型请求返回后触发的物理键盘按下事件（INJECTED 不得触发）
    monitorApi({ kind: "key", vk: 65, down: true, flags: 0x10, extraInfo: 0 });
    assert.equal(releaseCalls, 0, "合成键盘事件不得触发释放或让权");
    monitorApi({ kind: "key", vk: 65, down: true, flags: 0, extraInfo: 0 });
    const r = await p;
    assert(Date.now() - t0 < 2000, "8000ms 的 sleep 应在物理介入后立刻中断");
    assert.equal(r.ok, false);
    assert.notEqual(r.cancelled, true, "让权暂停不能算任务取消");
    assert.equal(r.failureKind, "user_input");
    assert.equal(r.shortReason, "手动暂停");
    assert.equal(r.reason, "你正在操作键鼠，已暂停");
    assert.equal(r.stats.finishReason, "user_input");
    assert(releaseCalls >= 1, "让权时必须调用松键释放");
    assert.equal(execCalls, 0, "让权后批内剩余 click 不得落地");
    assert.equal(monitorStopped, true, "任务结束必须卸载输入监视器");
    void monitorRef;
  }

  // 场景 B：动作执行过程中让权打断 io.executeAction
  {
    let fireMonitor = null, releaseCalls = 0, execStarted = false;
    const io = {
      checkUnchanged: false,
      identifyTarget: () => ({ h: 1, label: "Win" }),
      checkTarget: () => {},
      sensitiveHint: async () => "",
      captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now(), viewMode: "window" } }),
      sleep: (ms, signal) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
      executeAction: async (_t, _a, signal) => {
        execStarted = true;
        await new Promise((resolve, reject) => {
          const tm = setTimeout(resolve, 5000);
          signal?.addEventListener("abort", () => { clearTimeout(tm); reject(Object.assign(Error("aborted"), { code: "ABORTED" })); }, { once: true });
        });
      },
      releaseHeldInput: () => { releaseCalls++; },
      createInputMonitor: ({ onIntervene }) => {
        const mon = createPhysicalInputMonitor({ backend: { start(cb) { fireMonitor = cb; }, stop() {} }, onIntervene });
        return { start: () => mon.start(), stop: () => mon.stop() };
      },
    };
    mockFetch(t, () => okJson(textResp('{"action":"press","key":"ctrl+s"}')));
    const cfg = rhythmCfg();
    const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => true } });
    const p = engine.runTask({ instruction: "保存文档", target: { h: 1, label: "Win" } });
    await waitFor(() => execStarted, 1000);
    fireMonitor({ kind: "mouse", type: "leftdown", x: 10, y: 10, flags: 0, extraInfo: 0 });
    const r = await p;
    assert.equal(r.failureKind, "user_input");
    assert.equal(r.cancelled, undefined);
    assert(releaseCalls >= 1);
  }
});

test("确认卡打开期间发生让权：立即关闭确认卡并以 user_input 暂停", async (t) => {
  const { createEngine } = require("../src/engine");
  const { DuplexSession } = require("../src/duplex");
  const target = { h: 55, label: "ConfirmWin" };
  let fireMonitor = null, hidden = 0, execCount = 0;
  const io = {
    checkUnchanged: false,
    identifyTarget: () => target,
    checkTarget: () => {},
    sensitiveHint: async () => "",
    captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now(), viewMode: "window" } }),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    field: async () => "edit",
    executeAction: async () => { execCount++; },
    releaseHeldInput: () => {},
    createInputMonitor: ({ onIntervene }) => {
      const { createPhysicalInputMonitor } = require("../src/input-monitor");
      const mon = createPhysicalInputMonitor({ backend: { start(cb) { fireMonitor = cb; }, stop() {} }, onIntervene });
      return { start: () => mon.start(), stop: () => mon.stop() };
    },
  };
  mockFetch(t, () => okJson(textResp('{"action":"press","key":"enter"}')));
  const cfg = rhythmCfg({ mode: "text" });
  let session;
  const engine = createEngine({
    io,
    getConfig: () => cfg,
    hooks: { confirm: (info) => session.confirmAction(info, session.active?.token) },
  });
  session = new DuplexSession({
    getConfig: () => cfg,
    engine,
    test: true,
    onChange: () => {},
    identifyTarget: () => target,
    confirmHooks: { show: () => {}, hide: () => { hidden++; } },
    releaseHeldInput: () => {},
  });
  t.after(() => session.cancelTask("cleanup"));
  const taskP = session.submitText("提交表单内容", target);
  await waitFor(() => !!session.pendingConfirm, 1500);
  assert.equal(execCount, 0);
  fireMonitor({ kind: "key", vk: 13, down: true, flags: 0, extraInfo: 0 });
  const r = await taskP;
  assert.equal(r.failureKind, "user_input", r.reason);
  assert.equal(session.pendingConfirm, null, "让权后确认卡不得悬挂");
  assert.equal(session.status, "手动暂停");
  assert.equal(session.detail, "你正在操作键鼠，已暂停");
  assert.equal(execCount, 0, "让权后不得执行原确认动作");
  assert(hidden >= 1);
});

test("sleep 单次上限与任务总预算夹紧、inspect 零输入免确认且不触发无变化早停", async (t) => {
  const { createEngine } = require("../src/engine");
  const sleepArgs = [];
  let execCount = 0, confirms = 0;
  const world = { v: 1 };
  const io = {
    checkUnchanged: true,
    identifyTarget: () => ({ h: 1, label: "Win" }),
    checkTarget: () => {},
    sensitiveHint: async () => "",
    captureFrame: async () => ({ image: makeFakeImage(world.v), frame: { capturedAt: performance.now(), viewMode: "window" } }),
    sleep: async (ms, signal) => {
      sleepArgs.push(ms);
      if (signal?.aborted) throw Object.assign(Error("aborted"), { code: "ABORTED" });
    },
    executeAction: async () => { execCount++; },
  };
  const modelTurns = [
    '{"action":"sleep","ms":600}',
    '{"action":"sleep","ms":600}',
    '{"action":"inspect"}',
    '{"action":"sleep","ms":600}',
    '{"action":"sleep","ms":100}',
    '{"action":"done","status":"completed"}',
  ];
  const texts = [];
  mockFetch(t, (_u, init) => {
    const b = JSON.parse(init.body);
    texts.push(b.messages[1].content[0].text);
    return okJson(textResp(modelTurns[texts.length - 1] || '{"action":"done","status":"completed"}'));
  });
  const cfg = { ...rhythmCfg(), sleepMaxSingleMs: 400, sleepTotalBudgetMs: 1000 };
  const engine = createEngine({
    io,
    getConfig: () => cfg,
    hooks: { confirm: async () => { confirms++; return true; } },
  });
  const r = await engine.runTask({ instruction: "等待加载后观察", target: { h: 1, label: "Win" } });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.stats.finishReason, "model_done");
  assert.deepEqual(sleepArgs, [400, 400, 200], "sleep 必须依次受单次上限 400 与剩余预算夹紧，预算为 0 不再调 sleep");
  assert.equal(r.stats.sleepCount, 4);
  assert.equal(r.stats.sleepMsTotal, 1000);
  assert.equal(r.stats.inspectCount, 1);
  assert.equal(execCount, 0, "sleep 与 inspect 均不得调用底层输入执行");
  assert.equal(confirms, 0, "approval=always 下 sleep/inspect 也必须免确认");
  assert(texts[5].includes("预算"), "预算耗尽时反馈文字必须明确告知模型");
  assert(texts[3].includes("已重新获取最新画面"), "inspect 结果反馈需说明已取最新画面");
});

test("Esc/Gate 取消在 sleep 期间中止归为 cancelled 而非 user_input", async (t) => {
  const { createEngine } = require("../src/engine");
  const gate = new Gate();
  const token = gate.begin();
  let monitorRef = null;
  const io = {
    checkUnchanged: false,
    identifyTarget: () => ({ h: 1, label: "Win" }),
    checkTarget: () => {},
    captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now() } }),
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      const tm = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(tm); reject(Object.assign(Error("aborted"), { code: "ABORTED" })); }, { once: true });
    }),
    createInputMonitor: ({ onIntervene }) => ({
      start: () => {
        const { createPhysicalInputMonitor } = require("../src/input-monitor");
        const mon = createPhysicalInputMonitor({ backend: { start(cb) { monitorRef = cb; }, stop() {} }, onIntervene });
        mon.start();
      },
      stop: () => {},
    }),
  };
  mockFetch(t, () => okJson(textResp('{"action":"sleep","ms":5000}')));
  const engine = createEngine({ io, getConfig: () => rhythmCfg() });
  const p = engine.runTask({ instruction: "先等等再操作", target: { h: 1, label: "Win" }, gateToken: token });
  await new Promise((r) => setTimeout(r, 50));
  gate.stop(); // Esc/停止按钮路径
  if (monitorRef) monitorRef({ kind: "key", vk: 65, down: true, flags: 0, extraInfo: 0 });
  const r = await p;
  assert.equal(r.cancelled, true);
  assert.equal(r.stats.finishReason, "cancelled");
});

test("单次任务内交接小结触发、四要素与最近步骤保留、任务结束销毁不跨任务残留", async (t) => {
  const { createEngine } = require("../src/engine");
  const { createTaskMemory } = require("../src/task-memory");
  const { canonicalActionJson } = require("../src/distill");

  // 先直接测 task-memory 模块的销毁语义
  const tm = createTaskMemory({ goal: "DIRECT_GOAL", maxItems: 3, keepRecent: 2, canonicalize: canonicalActionJson });
  const mkHist = (n) => Array.from({ length: n }, (_, i) => ({ action: { action: "click", x: 100 + i, y: 200 }, changed: true }));
  const p1 = tm.prepare({ history: mkHist(6) });
  assert.equal(p1.compacted, true);
  assert(p1.taskSummary.includes("当前目标：DIRECT_GOAL"));
  tm.clear();
  assert.equal(tm.isDisposed(), true);
  const pAfter = tm.prepare({ history: mkHist(10) });
  assert.equal(pAfter.taskSummary, "", "clear 后不得再产出小结");

  // 引擎端到端：长任务触发 context_compacted，随后同 engine 跑任务 B 无任何任务 A 残留
  const world = { v: 1 };
  const io = {
    checkUnchanged: false,
    identifyTarget: () => ({ h: 1, label: "Win" }),
    checkTarget: () => {},
    sensitiveHint: async () => "",
    captureFrame: async () => ({ image: makeFakeImage(world.v++), frame: { capturedAt: performance.now(), viewMode: "window" } }),
    sleep: async () => {},
    executeAction: async () => { world.v++; },
  };
  const events = [];
  let call = 0;
  const bodies = [];
  const taskBCalls = { start: -1 };
  mockFetch(t, (_u, init) => {
    bodies.push(init.body);
    call++;
    if (taskBCalls.start !== -1 && call >= taskBCalls.start) {
      return okJson(textResp('{"action":"done","status":"completed"}'));
    }
    if (call >= 11) return okJson(textResp('{"action":"done","status":"completed"}'));
    const idx = call; // 1..10
    const x = 101 + (idx - 1);
    return okJson(textResp(JSON.stringify({
      steps: [{ action: "click", x, y: 222 }],
      goal: idx === 9 ? "NEXT_PLAN_STEP9_继续点击第10步" : "NEXT_PLAN_COMMON",
    })));
  });

  const cfg = { ...rhythmCfg({ maxSteps: 20 }), compactHistoryItems: 4 };
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: async () => true } });
  const rA = await engine.runTask({
    instruction: "TASK_A_UNIQUE_GOAL_任务甲专属目标",
    target: { h: 1, label: "Win" },
    onEvent: (ev) => events.push(ev),
  });
  assert.equal(rA.ok, true, rA.reason);
  const compEvents = events.filter((e) => e.type === "context_compacted");
  assert(compEvents.length >= 1, "长历史必须触发至少一次 context_compacted 事件");

  const compactedBodies = bodies.map((b) => JSON.parse(b).messages[1].content[0].text);
  const withSummary = compactedBodies.filter((txt) => txt.includes("交接小结"));
  assert(withSummary.length >= 2, "压缩后多轮模型输入都应带交接小结");
  const sample = withSummary[0];
  for (const field of ["当前目标", "已验证完成的关键步骤", "当前卡点/环境状态", "下一步打算"]) {
    assert(sample.includes(field), "小结缺少要素：" + field);
  }
  assert(sample.includes("TASK_A_UNIQUE_GOAL"), "小结必须包含当前任务目标");
  // 找到压缩后的请求：最早期坐标 (101, 222) 已折叠，不应以原始动作 JSON 出现在最近步骤区
  const lastEarly = compactedBodies[compactedBodies.length - 1];
  assert(!lastEarly.includes('"x":101,"y":222'), "已折叠的早期动作不应继续以原始 JSON 全文出现在历史里");
  assert(lastEarly.includes('"x":110'), "最近步骤必须保留在上下文里");
  assert(compactedBodies.join("\n").includes("NEXT_PLAN_STEP9"), "模型最近 goal 打算应进入小结下一步打算");

  // 紧接着同一 engine 跑任务 B
  taskBCalls.start = call + 1;
  bodies.length = 0;
  const rB = await engine.runTask({ instruction: "TASK_B_GOAL_任务乙全新目标", target: { h: 1, label: "Win" } });
  assert.equal(rB.ok, true);
  assert(bodies.length >= 1);
  for (const raw of bodies) {
    const txt = JSON.parse(raw).messages[1].content[0].text;
    assert(!txt.includes("TASK_A_UNIQUE_GOAL"), "任务 B 不得包含任务 A 的目标");
    assert(!txt.includes("NEXT_PLAN"), "任务 B 不得包含任务 A 的下一步打算");
    assert(!txt.includes("交接小结") && !txt.includes("已验证完成的关键步骤"), "任务 B 不得包含任务 A 的小结块");
    assert(txt.includes("TASK_B_GOAL_任务乙全新目标"));
  }
});


test("物理输入监视器启动失败回滚与引擎降级清理：不泄漏活跃回调、可重复启动多任务", async (t) => {
  const { createPhysicalInputMonitor } = require("../src/input-monitor");
  const fsMod = require("fs");
  // 源码守卫：koffi 类型定义与 proto 必须在模块级单次初始化，不能放进每实例重复执行的函数里
  const win32Src = fsMod.readFileSync(require("path").join(__dirname, "..", "src", "input-monitor-win32.js"), "utf8");
  assert(win32Src.includes("let sharedApi = null;") && win32Src.includes("if (!sharedApi) {"), "koffi 类型与钩子 API 必须模块级共享单次注册");

  let backendStops = 0, savedCb = null, shouldFail = true;
  const backend = {
    start(cb) { savedCb = cb; if (shouldFail) throw new Error("Duplicate type name"); },
    stop() { backendStops++; },
  };
  let intervened = 0;
  const mon = createPhysicalInputMonitor({ backend, onIntervene: () => { intervened++; } });
  assert.throws(() => mon.start(), /Duplicate type name/);
  assert.equal(mon.isActive(), false, "start 失败后监视器必须处于未激活态");
  assert.equal(backendStops, 1, "start 失败后必须调用 backend.stop 清理半启动资源");
  assert.equal(mon.handleEvent({ kind: "key", vk: 65, flags: 0 }), false, "失败后不得再消费事件");
  // 故障消除后同一监视器可重新启动，停止后可再启动，模拟多任务连续创建
  shouldFail = false;
  mon.start();
  assert.equal(mon.isActive(), true);
  mon.stop();
  assert.equal(mon.isActive(), false);
  mon.start();
  mon.stop();
  assert(intervened === 0);

  // 引擎侧：io.createInputMonitor 返回的监视器 start 抛错时，引擎兜底调用其 stop 并正常继续任务
  let engineMonStops = 0;
  const io = {
    checkUnchanged: false,
    identifyTarget: () => ({ h: 1, label: "Win" }),
    checkTarget: () => {},
    sensitiveHint: async () => "",
    captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now(), viewMode: "window" } }),
    executeAction: async () => {},
    createInputMonitor: () => ({
      start() { throw new Error("hook unavailable"); },
      stop() { engineMonStops++; },
    }),
  };
  mockFetch(t, () => okJson(textResp(JSON.stringify({ action: "done", status: "completed" }))));
  const engine = createEngine({ io, getConfig: () => rhythmCfg(), hooks: { confirm: async () => true } });
  const r = await engine.runTask({ instruction: "监视器不可用降级测试", target: { h: 1, label: "Win" } });
  assert.equal(r.ok, true, r.reason);
  assert.equal(engineMonStops, 1, "引擎在监视器 start 抛错时必须清理调用其 stop");
});

// ===================== 面壁实时语音前台（O5 前台 + Kimi 后台）核心单测 =====================
const http = require("node:http");
const { fork } = require("node:child_process");
const { RtWebSocket, encodeFrame } = require("../src/rt-ws");
const { O5FrontClient, FRONT_TOOLS } = require("../src/o5-front");
const { RtPlayer, decodeF32 } = require("../src/rt-player");
const { normalizeSettings, buildSettings } = require("../src/models");
const { RealtimeVoiceManager } = require("../src/realtime-voice");

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, timeoutMs = 4000, label = "条件超时") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await sleepMs(20);
  }
  throw new Error("等待超时：" + label);
}

// 本地最小 RFC 6455 服务端（仅测试用）：支持文本帧、ping/pong、close 帧与 HTTP 429 路径
async function startFakeRtServer(t, { rejectUpgrade } = {}) {
  const server = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const conns = new Set();
  const stats = { inits: [], toolResults: [], standalone: [], appends: [], closes: 0, upgrades: 0, protocols: [] };
  server.on("upgrade", (req, socket, head) => {
    const rej = rejectUpgrade?.(req);
    if (rej) {
      const body = Buffer.from(rej.body || "");
      const hdrs = Object.entries(rej.headers || {}).map(([k, v]) => k + ": " + v + "\r\n").join("");
      socket.write("HTTP/1.1 " + (rej.status || 429) + " Too Many Requests\r\n" + hdrs + "Content-Type: application/json\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n" + body.toString());
      socket.end();
      socket.on("error", () => {});
      return;
    }
    stats.upgrades++;
    stats.protocols.push(String(req.headers["sec-websocket-protocol"] || ""));
    const accept = require("node:crypto")
      .createHash("sha1")
      .update((req.headers["sec-websocket-key"] || "") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\nSec-WebSocket-Protocol: map.realtime\r\n\r\n",
    );
    const conn = { socket, closed: false, handlers: [], _buf: Buffer.alloc(0) };
    conn.send = (obj) => {
      if (!conn.closed && !socket.destroyed) socket.write(encodeFrame(1, Buffer.from(JSON.stringify(obj)), false));
    };
    conn.close = () => {
      try {
        socket.end(encodeFrame(8, Buffer.from([3, 232]), false));
      } catch {}
    };
    conns.add(conn);
    const handleData = (chunk) => {
      conn._buf = conn._buf.length ? Buffer.concat([conn._buf, chunk]) : chunk;
      while (true) {
        const b = conn._buf;
        if (b.length < 2) return;
        const opcode = b[0] & 0x0f;
        const masked = !!(b[1] & 0x80);
        let len = b[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (b.length < 4) return;
          len = b.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (b.length < 10) return;
          len = Number(b.readBigUInt64BE(2));
          off = 10;
        }
        const total = off + (masked ? 4 : 0) + len;
        if (b.length < total) return;
        let payload = Buffer.from(b.subarray(off + (masked ? 4 : 0), total));
        if (masked) {
          const key = b.subarray(off, off + 4);
          for (let i = 0; i < len; i++) payload[i] ^= key[i & 3];
        }
        conn._buf = b.subarray(total);
        if (opcode === 8) {
          try {
            socket.end(encodeFrame(8, payload, false));
          } catch {}
        } else if (opcode === 9) {
          socket.write(encodeFrame(10, payload, false));
        } else if (opcode === 1) {
          try {
            const obj = JSON.parse(payload.toString("utf8"));
            if (obj.type === "session.init") stats.inits.push(obj);
            else if (obj.type === "input.tool_result") stats.toolResults.push(obj);
            else if (obj.type === "input.standalone_event") stats.standalone.push(obj);
            else if (obj.type === "input.append") stats.appends.push(obj);
            else if (obj.type === "session.close") stats.closes++;
            for (const h of conn.handlers) h(obj, conn);
          } catch {}
        }
      }
    };
    socket.on("data", handleData);
    if (head && head.length) handleData(head);
    socket.on("close", () => {
      conn.closed = true;
      conns.delete(conn);
    });
    socket.on("error", () => {});
    server.emit("connReady", conn, req);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const srv = {
    conns,
    stats,
    url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
    onConn: (cb) => server.on("connReady", cb),
    close: () =>
      new Promise((resolve) => {
        for (const c of [...conns]) {
          try {
            c.socket.destroy();
          } catch {}
        }
        server.close(() => resolve());
        setTimeout(resolve, 500).unref();
      }),
  };
  t.after(() => srv.close());
  return srv;
}

function makeReadyFront(url, extra = {}) {
  const events = [];
  const toolCalls = [];
  const client = new O5FrontClient({
    apiKey: "unit-test-key",
    url,
    maxRetries: 0,
    randomJitterMs: 0,
    suppressWindowMs: 1200,
    onEvent: (type, fields) => events.push({ type, ...fields }),
    onToolCall: async (call) => {
      toolCalls.push(call);
      return { status: "accepted", message: "已受理" };
    },
    ...extra,
  });
  return { client, events, toolCalls };
}

test("rt-ws 本地握手、掩码双向帧、ping/pong 与 429 Retry-After 响应头完整透传", async (t) => {

  const srv = await startFakeRtServer(t, {
    rejectUpgrade: (req) => (req.url.includes("reject429")
      ? { status: 429, headers: { "Retry-After": "3" }, body: JSON.stringify({ error: { code: "concurrency_limit", message: "concurrency limit exceeded" } }) }
      : null),
  });

  const connReady = new Promise((r) => srv.onConn((conn) => r(conn)));

  const ws = new RtWebSocket(srv.url, ["map.realtime", "map-api-key.fake-key"]);

  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });

  const serverConn = await connReady;

  assert.equal(srv.stats.protocols[0], "map.realtime, map-api-key.fake-key");


  const gotMsg = new Promise((r) => ws.once("message", r));

  serverConn.send({ type: "hello", text: "中文消息测试" });

  const received = JSON.parse(await gotMsg);

  assert.equal(received.text, "中文消息测试");


  const pong = new Promise((r) => ws.once("pong", r));

  ws.ping("keepalive");

  assert.equal(Buffer.from(await pong).toString(), "keepalive");


  ws.close(1000, "done");

  await new Promise((r) => ws.on("close", r));

  await waitUntil(() => srv.conns.size === 0, 2000, "客户端 close 后服务端连接清空");


  const httpWs = new RtWebSocket(srv.url + "?reject429=1");

  const rejectInfo = await new Promise((resolve, reject) => {
    httpWs.on("unexpected-response", (statusCode, headers, bodyText) => resolve({ statusCode, headers, bodyText }));
    httpWs.on("error", reject);
  });

  assert.equal(rejectInfo.statusCode, 429);

  assert.equal(rejectInfo.headers["retry-after"], "3");

  assert(rejectInfo.bodyText.includes("concurrency_limit"));
});

test("O5 前台初始化只声明 4 个工具，协议层拦截伪造放行工具，音频泵与独立事件确认正常", async (t) => {
  const srv = await startFakeRtServer(t);
  srv.onConn((conn) => {
    conn.handlers.push((msg, c) => {
      if (msg.type === "session.init") {
        c.send({ type: "session.created" });
      } else if (msg.type === "input.standalone_event") {
        setTimeout(() => c.send({ type: "response.unit.started", unit_index: 42, standalone_events: [{ event_id: msg.event_id }] }), 10);
      }
    });
    setTimeout(() => conn.send({ type: "session.queue_done" }), 5);
  });

  const { client, events, toolCalls } = makeReadyFront(srv.url);
  t.after(() => client.close());
  await client.connect();
  assert.equal(client.ready, true);
  assert(srv.stats.protocols[0].endsWith("map-api-key.unit-test-key"));
  await waitUntil(() => srv.stats.inits.length === 1);
  const init = srv.stats.inits[0].payload;
  assert.deepEqual(
    init.system.tools.map((x) => x.function.name).sort(),
    ["dispatch_task", "query_task", "report_reply", "stop_task"],
  );
  assert.equal(FRONT_TOOLS.length, 4);
  assert.equal(init.config.auto_execute_tools, false);
  assert.equal(init.config.runtime, "fc_duplex");
  assert.equal(init.config.sample_rate, 16000);
  assert.equal(init.system.segments.length, 3);
  assert.equal(init.system.segments[1].kind, "audio");

  // 文字先于音频到达：文字事件立即出，排程时钟不被文字虚增；音频晚到后按排程时钟追加
  const conn = [...srv.conns][0];
  conn.send({ type: "response.spoken.delta", unit_index: 5, steps: [{ kind: "text", text: "好的马上" }] });
  await waitUntil(() => events.some((e) => e.type === "speech_text"));
  assert.equal(client.playback.nextTimeMs, 0, "纯文本增量不得推进音频排程时钟");
  const f32 = Buffer.alloc(24000 * 0.5 * 4);
  conn.send({ type: "response.spoken.delta", unit_index: 5, audio: f32.toString("base64") });
  await waitUntil(() => events.some((e) => e.type === "audio"));
  assert(client.playback.nextTimeMs >= client.now() + 400, "迟到音频按排程时钟排入");

  // 合法工具与伪造工具
  conn.send({ type: "response.tool_call.done", tool_call_id: "call_ok", call: { name: "dispatch_task", arguments: JSON.stringify({ task: "打开记事本" }) } });
  await waitUntil(() => srv.stats.toolResults.some((r) => r.tool_call_id === "call_ok"));
  assert.equal(toolCalls.length, 1);
  assert.equal(JSON.parse(srv.stats.toolResults.find((r) => r.tool_call_id === "call_ok").content).status, "accepted");

  conn.send({ type: "response.tool_call.done", tool_call_id: "call_bad", call: { name: "allow_confirm", arguments: "{}" } });
  await waitUntil(() => srv.stats.toolResults.some((r) => r.tool_call_id === "call_bad"));
  assert.equal(toolCalls.length, 1, "伪造放行工具绝不进入后台工具回调");
  assert.equal(JSON.parse(srv.stats.toolResults.find((r) => r.tool_call_id === "call_bad").content).status, "error");

  // 上行音频泵：16000 采样 Int16 转为 64000 字节 float32，不足补零
  client._pcmChunks = [];
  client._pcmSamples = 0;
  const pcm = Buffer.alloc(16000);
  pcm.writeInt16LE(16384, 0);
  client.pushPcm16(pcm);
  const prevApps = srv.stats.appends.length;
  assert(client.sendUnitNow());
  await waitUntil(() => srv.stats.appends.length > prevApps);
  const app = srv.stats.appends.at(-1);
  assert.equal(app.input.sample_rate, 16000);
  const raw = Buffer.from(app.input.audio_base64, "base64");
  assert.equal(raw.length, 64000);
  assert.equal(raw.readFloatLE(0), 0.5);
  assert.equal(raw.readFloatLE(4), 0);

  // 独立事件回灌经 unit.started 确认收到
  const ack = await client.sendStandaloneEvent("后台任务已完成", "test");
  assert.equal(ack.acked, true);
  client.close();
  assert.equal(client.closed, true);
  await waitUntil(() => srv.conns.size === 0, 2000, "close 后实时连接全部释放");
});

test("真实纯 Node 子进程 rt-child 经 IPC 跑通连接、工具 RPC、音频与打断，close 后 0 残留", async (t) => {
  const srv = await startFakeRtServer(t);
  srv.onConn((conn) => {
    conn.handlers.push((msg, c) => {
      if (msg.type === "session.init") {
        c.send({ type: "session.created" });
        setTimeout(() => c.send({ type: "response.tool_call.done", tool_call_id: "tc_x", call: { name: "stop_task", arguments: {} } }), 50);
      } else if (msg.type === "input.standalone_event") {
        c.send({ type: "response.unit.started", unit_index: 10, standalone_events: [{ event_id: msg.event_id }] });
      }
    });
    setTimeout(() => conn.send({ type: "session.queue_done" }), 5);
  });

  const child = fork(path.join(__dirname, "..", "src", "rt-child.js"), [], {
    execPath: process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    serialization: "advanced",
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  t.after(() => {
    try {
      if (child.exitCode === null) child.kill();
    } catch {}
  });
  child.stderr.resume();
  child.stdout.resume();
  const inbox = [];
  child.on("message", (m) => inbox.push(m));

  child.send({ cmd: "start", apiKey: "sub-key", url: srv.url, maxRetries: 0 });
  await waitUntil(() => inbox.some((m) => m.type === "connected"), 6000, "子进程 connected");
  await waitUntil(() => inbox.some((m) => m.type === "tool_call"), 3000, "子进程转发工具调用");
  const tc = inbox.find((m) => m.type === "tool_call");
  assert.equal(tc.name, "stop_task");
  child.send({ type: "tool_result", callId: tc.callId, result: { status: "stopped", hadActive: true } });
  await waitUntil(() => srv.stats.toolResults.some((r) => r.tool_call_id === "tc_x"));

  child.send({ cmd: "audio", buf: Buffer.alloc(32000, 7) });
  await waitUntil(() => srv.stats.appends.some((a) => Buffer.from(a.input.audio_base64, "base64").readFloatLE(0) !== 0));

  // 音频事件下行 -> 打断后旧 unit 音频被抑制 -> close 退出
  const audioEventsBefore = inbox.filter((m) => m.type === "event" && m.event === "audio").length;
  const chunk = Buffer.alloc(2400 * 4).toString("base64");
  const conn = [...srv.conns][0];
  conn.send({ type: "response.spoken.delta", unit_index: 12, audio: chunk });
  await waitUntil(() => inbox.filter((m) => m.type === "event" && m.event === "audio").length > audioEventsBefore);
  child.send({ cmd: "interrupt", reason: "test_barge", reqId: "rq1" });
  await waitUntil(() => inbox.some((m) => m.type === "interrupt_done" && m.reqId === "rq1"));
  const beforeAfterDrop = inbox.filter((m) => m.type === "event" && m.event === "audio").length;
  conn.send({ type: "response.spoken.delta", unit_index: 12, audio: chunk });
  await sleepMs(120);
  assert.equal(inbox.filter((m) => m.type === "event" && m.event === "audio").length, beforeAfterDrop, "被丢弃 unit 的迟到音频不下发渲染进程");

  const exited = new Promise((r) => child.once("exit", (code) => r(code)));
  child.send({ cmd: "close" });
  const code = await Promise.race([exited, sleepMs(4000).then(() => "timeout")]);
  assert.equal(code, 0, "子进程收到 close 后 4 秒内干净退出");
  await waitUntil(() => srv.conns.size === 0, 2000, "子进程退出后服务端 0 连接残留");
});

test("429 按 Retry-After 退避重试，耗尽后管理器自动切回原 ASR；退避中挂断立即取消释放", async (t) => {
  let attempts = 0;
  const retryAt = [];
  const srv = await startFakeRtServer(t, {
    rejectUpgrade: () => {
      attempts++;
      retryAt.push(Date.now());
      return { status: 429, headers: { "Retry-After": "1" }, body: JSON.stringify({ error: { code: "concurrency_limit" } }) };
    },
  });

  // 协议层退避：Retry-After=1s * retryScale 0.05 = 50ms，而不是默认 8s
  const client = new O5FrontClient({
    apiKey: "k",
    url: srv.url,
    maxRetries: 2,
    retryScale: 0.05,
    randomJitterMs: 0,
  });
  t.after(() => client.close());
  await assert.rejects(client.connect(), (err) => err.busy === true);
  assert.equal(attempts, 3);
  assert(retryAt[1] - retryAt[0] >= 40 && retryAt[1] - retryAt[0] < 1500, "退避间隔须跟随 Retry-After 缩放值");
  client.close();

  // 管理器层：真实子进程重试耗尽后自动 startFallbackAsr 并终止子进程
  const beforeFallbackAttempts = attempts;
  let fallbackCalls = 0;
  const statuses = [];
  const cfg = normalizeSettings({ voiceFront: "realtime", profileKeys: { "realtime-o5": "k" } });
  const mgr = new RealtimeVoiceManager({
    getConfig: () => cfg,
    setStatus: (s, d) => statuses.push({ s, d }),
    displayHeard: () => {},
    sendRenderer: () => {},
    onChange: () => {},
    startFallbackAsr: () => {
      fallbackCalls++;
    },
    connectOverrides: { url: srv.url, maxRetries: 1, retryScale: 0.05, randomJitterMs: 0 },
  });
  t.after(() => mgr.destroySync());
  assert(mgr.start());
  await waitUntil(() => fallbackCalls === 1 && mgr.active === false, 8000, "429 重试耗尽自动回落 ASR");
  assert.equal(mgr.child, null, "回落后子进程引用清空");
  assert(statuses.some((x) => x.s === "实时语音名额正忙"), "回落时给出名额正忙的友好提示");
  assert(attempts > beforeFallbackAttempts);

  // 退避窗口很长时手动挂断：不触发 ASR 回落，子进程立即退出
  let fallbackOnManual = 0;
  let lastChild = null;
  const mgr2 = new RealtimeVoiceManager({
    getConfig: () => cfg,
    setStatus: (s, d) => statuses.push({ s, d }),
    displayHeard: () => {},
    sendRenderer: () => {},
    onChange: () => {},
    startFallbackAsr: () => {
      fallbackOnManual++;
    },
    forkChild: (script) => {
      lastChild = require("node:child_process").fork(script, [], {
        execPath: process.execPath,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        serialization: "advanced",
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        windowsHide: true,
      });
      return lastChild;
    },
    connectOverrides: { url: srv.url, maxRetries: 5, retryScale: 1, randomJitterMs: 0 },
  });
  t.after(() => mgr2.destroySync());
  mgr2.start();
  await waitUntil(() => statuses.some((x) => x.s === "语音名额正忙"), 5000, "进入长退避等待");
  mgr2.stop("手动挂断");
  assert.equal(mgr2.active, false);
  const exitedCode = await Promise.race([
    new Promise((r) => (lastChild.exitCode !== null ? r(lastChild.exitCode) : lastChild.once("exit", r))),
    sleepMs(3000).then(() => "timeout"),
  ]);
  assert.equal(exitedCode, 0, "退避中 stop 也能立即取消等待并干净退出子进程");
  assert.equal(fallbackOnManual, 0, "用户主动挂断不自动重启普通 ASR");
});

test("派活与急停接入真实 DuplexSession：单任务互斥、门禁提醒去重、急停与挂断绝不放行确认", async (t) => {
  const cfg = normalizeSettings({ approval: "always" });
  let allowLanded = 0;
  let releaseConfirm = null;
  const engine = {
    runTask: async ({ instruction, gateToken }) => {
      if (instruction.includes("触发确认")) {
        const yes = await session.confirmAction(
          { action: { action: "type", text: "敏感内容" }, label: "输入敏感内容", sensitive: true, signal: gateToken.signal },
          gateToken,
        ).catch(() => false);
        if (yes) allowLanded++;
        return { ok: yes, cancelled: !yes, reason: yes ? "已输入" : "未放行", steps: [] };
      }
      // 普通长任务直到被取消才返回
      await new Promise((resolve) => {
        releaseConfirm = resolve;
        gateToken.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { ok: false, cancelled: true, reason: "已取消", steps: [] };
    },
  };
  const session = new DuplexSession({
    getConfig: () => cfg,
    engine,
    test: true,
    onChange: () => {},
    identifyTarget: () => ({ h: 1, label: "测试窗口" }),
    formatConfirmView: (a, label) => ({ title: label || a.action, label: label || a.action, text: "敏感文字" }),
    releaseHeldInput: () => {},
  });
  const sentEvents = [];
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ ...cfg, voiceFront: "realtime" }),
    setStatus: () => {},
    displayHeard: () => {},
    sendRenderer: () => {},
    launchTask: (task) => {
      session.launchTask(task, { h: 1, label: "测试窗口" }, {});
      return { token: session.active?.token };
    },
    cancelTask: (r) => session.cancelTask(r),
    getActiveTask: () => session.active,
    hasPendingConfirm: () => !!session.pendingConfirm,
    confirmNotifyDelayMs: 0,
    releaseHeldInput: () => {},
  });
  mgr.active = true;
  mgr.ready = true;
  mgr._sendStandalone = (content, tag) => sentEvents.push({ content, tag });

  const r1 = await mgr._handleToolCall("dispatch_task", { task: "先做这个长任务" });
  assert.equal(r1.status, "accepted");
  assert.equal(session.active.instruction, "先做这个长任务");
  const firstToken = session.active.token;

  await mgr._handleToolCall("dispatch_task", { task: "改口做这个新任务" });
  assert.equal(firstToken.signal.aborted, true, "改口派新活必须先取消旧任务");
  assert.equal(session.active.instruction, "改口做这个新任务");

  // 触发确认门禁：前台只发提醒事件，绝不调用 resolveConfirm
  const confirmTask = session.submitText("触发确认写东西", { h: 1, label: "测试窗口" });
  await waitUntil(() => !!session.pendingConfirm, 2000, "确认卡弹出");
  const cid = session.pendingConfirm.id;
  assert(mgr.onConfirmShown({ label: "输入敏感内容" }, cid));
  assert(!mgr.onConfirmShown({ label: "输入敏感内容" }, cid), "同一确认卡只口头提醒一次");
  assert.equal(sentEvents.filter((x) => x.tag === "confirm_gate").length, 1);
  assert(sentEvents[0].content.includes("确认") && sentEvents[0].content.includes("没有执行"));

  let resolveSpy = 0;
  const origResolve = session.resolveConfirm.bind(session);
  session.resolveConfirm = (...a) => {
    resolveSpy++;
    return origResolve(...a);
  };
  const stopRes = await mgr._handleToolCall("stop_task", { reason: "别动了" });
  assert.equal(stopRes.status, "stopped");
  assert.equal(resolveSpy, 0, "急停工具绝不调用 resolveConfirm");
  assert.equal(session.pendingConfirm, null);
  assert.equal(session.active, null);
  assert.equal(allowLanded, 0, "门禁写入 0 次落地");
  assert.equal(session.resolveConfirm(cid, true), false, "事后对旧确认卡点允许一律无效");
  await confirmTask;

  // 伪造工具名直接拒绝
  const fake = await mgr._handleToolCall("allow_confirm", { allow: true });
  assert.equal(fake.status, "error");
  assert.equal(allowLanded, 0);
  session.stopMic();
  if (releaseConfirm) releaseConfirm();
});

test("RtPlayer 按硬件排程时钟计算未播秒数，O5 打断抑制紧邻旧单元而新单元正常播报", () => {
  let nowSec = 1.0;
  const startedSrc = [];
  const mockCtx = {
    state: "running",
    get currentTime() {
      return nowSec;
    },
    destination: {},
    createGain: () => ({
      gain: { setValueAtTime() {}, cancelScheduledValues() {}, linearRampToValueAtTime() {} },
      connect() {},
    }),
    createBuffer: (ch, len) => ({
      _data: new Float32Array(len),
      getChannelData() {
        return this._data;
      },
    }),
    createBufferSource: function () {
      const s = {
        startedAt: null,
        stoppedAt: null,
        connect() {},
        disconnect() {},
        start(t) {
          this.startedAt = t;
        },
        stop(t) {
          this.stoppedAt = t;
        },
      };
      startedSrc.push(s);
      return s;
    },
    close() {},
    resume() {},
  };
  const timers = [];
  const player = new RtPlayer({ contextFactory: () => mockCtx, delayMs: 60, setTimeoutFn: (fn) => timers.push(fn) });
  // 两段 1 秒音频：首段 [1.06, 2.06]，第二段紧接 [2.06, 3.06]
  const oneSecB64 = Buffer.alloc(24000 * 4).toString("base64");
  player.enqueue(oneSecB64);
  player.enqueue(oneSecB64);
  assert(Math.abs(player.nextTime - 3.06) < 1e-6);
  nowSec = 1.4; // 实际只播了 0.34 秒（从 1.06 起算）
  const dropped = player.interrupt();
  assert(Math.abs(dropped - 1.66) < 1e-6, "未播秒数必须按排程末端减当前时钟 3.06-1.4=1.66，而非已收总长减已播");
  assert.equal(player.sources.size, 0);
  assert(startedSrc.every((s) => s.stoppedAt !== null), "所有已排程源全部停止");
  player.close();
  assert.equal(player.ctx, null);

  // 协议侧打断：旧 unit（<=maxUnitSeen）永久丢弃，紧邻 2 个 unit 在窗口内抑制，后续新 unit 正常放行
  let fakeNow = 1000;
  const playedUnits = [];
  const client = new O5FrontClient({
    apiKey: "k",
    url: "ws://127.0.0.1:1",
    now: () => fakeNow,
    playbackDelayMs: 60,
    onEvent: (type, f) => {
      if (type === "audio") playedUnits.push({ unitIndex: f.unitIndex, at: fakeNow });
    },
  });
  const mkDelta = (u) =>
    client._handleMessage({ type: "response.spoken.delta", unit_index: u, audio: Buffer.alloc(2400 * 4).toString("base64") });
  client.maxUnitSeen = 15;
  mkDelta(14);
  mkDelta(15);
  assert.deepEqual(playedUnits.map((x) => x.unitIndex), [14, 15]);
  fakeNow = 1020;
  const info = client.interruptPlayback("user_barge_in", 1.234);
  assert.equal(info.droppedSec, 1.234, "优先采用渲染进程真实扬声器时钟回执");
  assert.equal(info.dropUnitBefore, 15);
  fakeNow = 1100;
  mkDelta(15); // 旧 unit 迟到
  mkDelta(16); // 紧邻旧 unit 1
  mkDelta(17); // 紧邻旧 unit 2
  assert.deepEqual(playedUnits.map((x) => x.unitIndex), [14, 15], "窗口内紧邻旧 unit 迟到音频全部丢弃");
  mkDelta(19); // 新承接 unit
  assert.deepEqual(playedUnits.at(-1).unitIndex, 19, "打断后新的承接语音不被误伤");
  fakeNow = 2400; // 窗口已过期后更旧的 unit 依然丢弃
  mkDelta(15);
  assert.deepEqual(playedUnits.at(-1).unitIndex, 19, "旧 unit 永久丢弃不受时间窗恢复影响");
  client.close();
});

test("真实结果回灌与任务匹配：只回灌当前派活的真实摘要/失败原因，过期或急停取消不误报", async () => {
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ voiceFront: "realtime" }),
    setStatus: () => {},
    displayHeard: () => {},
    sendRenderer: () => {},
    summarizeScreen: async () => "屏幕上音量滑块显示为 80",
  });
  mgr.active = true;
  mgr.ready = true;
  const sent = [];
  mgr._sendStandalone = (content, tag) => sent.push({ content, tag });

  mgr._activeDispatch = { instruction: "把音量调大", token: 100, stopped: false };
  mgr.onTaskResult("把音量调大", null, { ok: true, steps: [{}] }, 99);
  assert.equal(sent.length, 0, "被新任务取代的旧 token 结果绝不回灌");

  mgr.onTaskResult("把音量调大", null, { ok: true, reason: "模型判断任务已完成", steps: [{}] }, 100);
  await waitUntil(() => sent.length === 1);
  assert(sent[0].content.includes("屏幕上音量滑块显示为 80"), "成功播报必须带真实屏幕摘要而非固定成功话术");

  // 屏幕摘要为空时走步骤数事实兜底，不编造「已完成」结论
  mgr.summarizeScreen = null;
  mgr.deps.summarizeScreen = async () => "";
  mgr._activeDispatch = { instruction: "滚动页面", token: 101, stopped: false };
  mgr.onTaskResult("滚动页面", null, { ok: true, steps: [{}, {}] }, 101);
  await waitUntil(() => sent.length === 2);
  assert(sent[1].content.includes("2 个操作步骤"));

  mgr._activeDispatch = { instruction: "另存文件", token: 102, stopped: false };
  mgr.onTaskResult("另存文件", null, { ok: false, reason: "找不到另存窗口", steps: [] }, 102);
  await waitUntil(() => sent.length === 3);
  assert(sent[2].content.includes("找不到另存窗口"));

  // 用户喊停触发的取消只由 stop_task 工具结果承接一次，不再重复 standalone 播报
  mgr._activeDispatch = { instruction: "继续输入", token: 103, stopped: true };
  mgr.onTaskResult("继续输入", null, { cancelled: true, reason: "已取消" }, 103);
  await sleepMs(30);
  assert.equal(sent.length, 3);
});

test("实时任务状态查询只读，派发与急停返回稳定任务身份", async () => {
  let active = null;
  let paused = false;
  let pending = false;
  const calls = [];
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ voiceFront: "realtime" }),
    setStatus: () => {},
    displayHeard: () => {},
    sendRenderer: () => {},
    launchTask(task) {
      calls.push(["launch", task]);
      active = { instruction: task, executedActions: [] };
      return { token: { task } };
    },
    cancelTask(reason) {
      calls.push(["cancel", reason]);
      active = null;
    },
    getActiveTask: () => active,
    isTaskPaused: () => paused,
    hasPendingConfirm: () => pending,
    releaseHeldInput: () => {},
  });
  mgr.active = true;
  mgr.ready = true;
  mgr.epoch = 7;
  const sent = [];
  mgr._sendStandalone = (content, tag) => sent.push({ content, tag });

  const idle = await mgr._handleToolCall("query_task", {});
  assert.equal(idle.status, "idle");
  assert.equal(idle.taskId, null);
  assert.equal(calls.length, 0, "空闲查询不得启动或取消任务");

  const first = await mgr._handleToolCall("dispatch_task", { task: "打开浏览器" });
  assert.equal(first.status, "accepted");
  assert.equal(first.taskId, "rt-7-1");
  assert.equal(first.revision, 1);
  active.executedActions.push({ action: {} }, { action: {} });

  const running = await mgr._handleToolCall("query_task", {});
  assert.equal(running.status, "running");
  assert.equal(running.taskId, first.taskId);
  assert.equal(running.revision, 1);
  assert.equal(running.instruction, "打开浏览器");
  assert.equal(running.stepCount, 2);
  assert.equal(running.pendingConfirmation, false);

  paused = true;
  assert.equal((await mgr._handleToolCall("query_task", {})).status, "paused");
  paused = false;
  pending = true;
  assert.equal((await mgr._handleToolCall("query_task", {})).status, "waiting_confirmation");
  pending = false;

  const second = await mgr._handleToolCall("dispatch_task", { task: "改成打开记事本" });
  assert.equal(second.taskId, "rt-7-2");
  assert.equal(second.revision, 2);
  assert.notEqual(second.taskId, first.taskId);
  mgr.onTaskResult("打开浏览器", null, { ok: true, steps: [] }, { task: "打开浏览器" });
  assert.equal(sent.length, 0, "旧 token 的迟到结果不得回灌到新任务");
  mgr.onTaskResult("改成打开记事本", null, { ok: false, reason: "测试失败" }, mgr._activeDispatch.token);
  assert.equal((await mgr._handleToolCall("query_task", {})).status, "failed", "任务结束后查询应返回终态而非一直显示执行中");

  const stopped = await mgr._handleToolCall("stop_task", { reason: "别动了" });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.taskId, second.taskId);
  assert.equal(stopped.revision, 2);
  assert.equal((await mgr._handleToolCall("query_task", {})).status, "idle");
  assert.deepEqual(calls.map(([kind]) => kind), ["launch", "launch", "cancel"], "状态查询本身不产生任务副作用");
});

test("settings 归一化：默认保持原 ASR 模式，实时档案与密钥独立保存不污染视觉与识别绑定", () => {
  const models = require("../src/models");
  const def = models.normalizeSettings({});
  assert.equal(def.voiceFront, "asr");
  assert.equal(def.profiles["realtime-o5"].model, "minicpm-o5-realtime");
  assert.equal(def.roles.asr, "local-asr");
  assert.equal(def.roles.policy, "deepseek");
  const updated = models.buildSettings(def, {
    voiceFront: "realtime",
    secrets: { kimi: "sk-kimi-fake", "realtime-o5": "  sk-o5-secret-test  " },
  });
  assert.equal(updated.voiceFront, "realtime");
  assert.equal(updated.profileKeys["realtime-o5"], "sk-o5-secret-test");
  assert.equal(updated.roles.policy, "deepseek");
  assert.equal(updated.roles.asr, def.roles.asr);
  assert.equal(models.normalizeSettings({ voiceFront: "bogus" }).voiceFront, "asr");
});

test("配置文件三级加载、apiKeyEnv 环境变量密钥与打包清单", (t) => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const root = path.resolve(__dirname, "..");
  const examplePath = path.join(root, "config.example.json");
  const example = JSON.parse(fs.readFileSync(examplePath, "utf8"));
  assert.deepEqual(example.roles, { asr: "local-asr", policy: "deepseek" });
  assert.equal(example.profiles.deepseek.url, "https://api.deepseek.com/v1");
  assert.equal(example.profiles.deepseek.model, "deepseek-flash");
  assert.equal(example.profiles.deepseek.apiKeyEnv, "DEEPSEEK_API_KEY");
  assert.equal(example.profiles.deepseek.protocol, "assist");
  assert.equal(example.profiles["qwen4-local"].url, "http://127.0.0.1:8080/v1");
  assert.equal(example.profiles["qwen4-local"].model, "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL");
  assert.equal(example.profiles["qwen4-local"].protocol, "assist");
  assert.equal(example.profiles["local-asr"].url, "http://127.0.0.1:8090/v1");
  assert.equal(example.profiles["local-asr"].model, "Qwen3-ASR-1.7B");

  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert(pkg.build.files.includes("config.example.json"), "config.example.json 必须打进安装包");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "airpilot-cfg-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const userSettingsPath = path.join(tmp, "settings.json");
  const envFile = path.join(tmp, "from-env.json");
  const cliFile = path.join(tmp, "from-cli.json");
  fs.writeFileSync(envFile, JSON.stringify({ roles: { policy: "qwen4-local" } }));
  fs.writeFileSync(
    cliFile,
    JSON.stringify({
      profiles: { qwen4cli: { kind: "vision", url: "http://127.0.0.1:11434/v1", model: "qwen4:35b-a3b", protocol: "assist" } },
      roles: { policy: "qwen4cli" },
    }),
  );

  // ① 首次启动无 settings.json：从 config.example.json 初始化
  const s1 = models.loadStartupConfig({ settingsPath: userSettingsPath, argv: [], env: {} });
  assert.equal(s1.source, "example");
  const c1 = models.normalizeSettings(s1.raw);
  assert.deepEqual(c1.roles, { asr: "local-asr", policy: "deepseek" });
  assert.deepEqual(models.normalizeSettings({ ...example, roles: { ...example.roles, policy: "qwen4-local" } }).roles, { asr: "local-asr", policy: "qwen4-local" });

  // ② 存在用户 settings.json 时优先于模板（模拟手改配置或 GUI 保存回写）
  fs.writeFileSync(userSettingsPath, JSON.stringify({ roles: { policy: "qwen4-local" } }));
  const s2 = models.loadStartupConfig({ settingsPath: userSettingsPath, argv: [], env: {} });
  assert.equal(s2.source, "user");
  assert.equal(models.normalizeSettings(s2.raw).roles.policy, "qwen4-local");

  // ③ 外部配置文件优先级最高：AIRPILOT_CONFIG 覆盖 settings.json，CLI --config 覆盖 AIRPILOT_CONFIG
  const s3 = models.loadStartupConfig({ settingsPath: userSettingsPath, argv: [], env: { AIRPILOT_CONFIG: envFile } });
  assert.equal(s3.source, "external");
  assert.equal(s3.path, envFile);
  assert.equal(models.normalizeSettings(s3.raw).roles.policy, "qwen4-local");
  const s4 = models.loadStartupConfig({ settingsPath: userSettingsPath, argv: ["--config", cliFile], env: { AIRPILOT_CONFIG: envFile } });
  assert.equal(s4.path, cliFile);
  assert.equal(models.normalizeSettings(s4.raw).roles.policy, "qwen4cli");
  assert.equal(models.resolveConfigPath([`--config=${cliFile}`], {}), path.resolve(cliFile));

  // apiKeyEnv：优先已保存密钥，未保存时回退环境变量；环境变量密钥绝不进入 profileKeys 或落盘字段
  const ENV_NAME = "AIRPILOT_TEST_POLICY_KEY";
  const prevEnv = process.env[ENV_NAME];
  t.after(() => {
    if (prevEnv === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = prevEnv;
  });
  const cfgEnv = models.normalizeSettings({
    profiles: { ds: { kind: "vision", url: "https://api.deepseek.com/v1", model: "deepseek-flash", apiKeyEnv: ENV_NAME, protocol: "assist" } },
    roles: { policy: "ds" },
  });
  process.env[ENV_NAME] = "env-secret-should-not-persist";
  assert.equal(models.resolveRole(cfgEnv, "policy").key, "env-secret-should-not-persist");
  assert.equal(cfgEnv.profileKeys.ds, undefined);
  assert.equal(cfgEnv.visionKey, "");
  assert(!JSON.stringify(cfgEnv).includes("env-secret-should-not-persist"), "环境变量密钥不得写入 cfg 可落盘字段");
  const roundTrip = models.normalizeSettings(JSON.parse(JSON.stringify(cfgEnv)));
  assert.equal(roundTrip.profiles.ds.apiKeyEnv, ENV_NAME, "apiKeyEnv 字段名应随配置往返保留");
  assert.equal(models.resolveRole(roundTrip, "policy").key, "env-secret-should-not-persist");

  cfgEnv.profileKeys.ds = "saved-encrypted-key";
  assert.equal(models.resolveRole(cfgEnv, "policy").key, "saved-encrypted-key", "已保存密钥优先于 apiKeyEnv");
  delete process.env[ENV_NAME];
  const cfgNoEnv = models.normalizeSettings({
    profiles: { ds: { kind: "vision", url: "https://api.deepseek.com/v1", model: "deepseek-flash", apiKeyEnv: ENV_NAME } },
    roles: { policy: "ds" },
  });
  assert.equal(models.resolveRole(cfgNoEnv, "policy").key, "");
});

test("纯控制静音开关：关闭输出语音后 generate_audio=false、音频与播报不外发，结果只走文字状态", async () => {
  const models = require("../src/models");
  const def = models.normalizeSettings({});
  assert.equal(def.rtVoiceOut, true, "默认保持输出语音");
  assert.equal(models.buildSettings(def, { rtVoiceOut: false, secrets: { kimi: "k" } }).rtVoiceOut, false);

  const events = [];
  const client = new O5FrontClient({ apiKey: "k", url: "ws://127.0.0.1:1", voiceOut: false, onEvent: (t, f) => events.push({ t, ...f }) });
  const init = client.buildInit();
  assert.equal(init.payload.generate_audio, false);
  assert(init.payload.system.segments[2].text.includes("纯控制静音模式"));
  client._handleMessage({ type: "response.spoken.delta", unit_index: 3, steps: [{ kind: "text", text: "好" }], audio: Buffer.alloc(4000).toString("base64") });
  assert(!events.some((e) => e.t === "audio" || e.t === "speech_text"), "静音模式下协议层不外发音频与语音字幕");
  assert.equal(client.playback.nextTimeMs, 0);
  client.close();

  const sentToRenderer = [];
  const statuses = [];
  const standalone = [];
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ voiceFront: "realtime", rtVoiceOut: false }),
    setStatus: (s, d) => statuses.push({ s, d }),
    displayHeard: (t) => statuses.push({ heard: t }),
    sendRenderer: (p) => sentToRenderer.push(p),
    summarizeScreen: async () => "记事本标题已变为草稿",
  });
  mgr.active = true;
  mgr.ready = true;
  mgr.voiceOut = false;
  mgr._sendStandalone = (c, tag) => standalone.push({ c, tag });

  mgr._onChildMessage({ type: "event", event: "status", fields: { state: "ready" } });
  assert(statuses.at(-1).s.includes("静音") || statuses.some((x) => x.s === "静音纯控制中"));
  mgr._onChildMessage({ type: "event", event: "audio", fields: { audio: "abc", durationSec: 0.5, unitIndex: 3 } });
  assert(!sentToRenderer.some((p) => p.type === "audio"), "静音模式下渲染进程收不到音频包");

  mgr.onConfirmShown({ label: "输入文字" }, "c1");
  assert.equal(standalone.length, 0);
  assert(statuses.some((x) => x.s === "待你亲自确认"));

  mgr._activeDispatch = { instruction: "改标题", token: 5, stopped: false };
  mgr.onTaskResult("改标题", null, { ok: true, steps: [{}] }, 5);
  await waitUntil(() => statuses.some((x) => x.s === "任务已结束"));
  assert(statuses.find((x) => x.s === "任务已结束").d.includes("草稿"));
  assert.equal(standalone.length, 0, "静音模式不发语音播报回灌事件");
});

test("assist done 支持附带只读摘要/清单：协议解析、引擎透传与会话展示/清空", async (t) => {
  const { parseResponse } = require("../src/protocols");
  const listText = "归类清单：\n1. 合同.docx -> 01_合同与法务\n2. 预算.xlsx -> 02_财务与报表";
  const respWithMsg = {
    choices: [{
      finish_reason: "tool_calls",
      message: {
        tool_calls: [{
          function: { name: "assist", arguments: JSON.stringify({ steps: [{ action: "done", status: "completed", text: listText }] }) },
        }],
      },
    }],
  };
  const parsed = parseResponse(respWithMsg, { protocol: "assist" });
  assert.equal(parsed.done, true);
  assert.equal(parsed.steps.length, 0);
  assert.equal(parsed.message, listText);

  const plainDone = parseResponse({
    choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "assist", arguments: JSON.stringify({ steps: [{ action: "done", status: "completed" }] }) } }] } }],
  }, { protocol: "assist" });
  assert.equal(plainDone.done, true);
  assert.equal(plainDone.message, undefined);

  const events = [];
  const io = {
    checkUnchanged: false,
    identifyTarget: () => ({ h: 1, label: "Explorer" }),
    checkTarget: () => {},
    sensitiveHint: async () => "",
    captureFrame: async () => ({ image: makeFakeImage(1), frame: { capturedAt: performance.now(), viewMode: "window" } }),
    executeAction: async () => {},
  };
  mockFetch(t, () => okJson(respWithMsg));
  const engine = createEngine({ io, getConfig: () => rhythmCfg({ roles: { policy: "kimi" }, profiles: { kimi: { id: "kimi", kind: "vision", provider: "kimi", url: "https://api.moonshot.cn/v1", model: "kimi-latest", protocol: "assist", coordinateSpace: "unit", timeoutMs: 30000, maxTokens: 4096 } } }), hooks: { confirm: async () => true, onEvent: (ev) => events.push(ev) } });
  const r = await engine.runTask({ instruction: "先报归类清单", target: { h: 1, label: "Explorer" } });
  assert.equal(r.ok, true);
  assert.equal(r.message, listText);
  assert.equal(r.stats.doneMessage, listText);
  assert.equal(events.find((e) => e.type === "task_summary")?.text, listText);

  // DuplexSession 展示与清空
  const { DuplexSession } = require("../src/duplex");
  const session = new DuplexSession({
    getConfig: () => ({ mode: "text", showTranscript: true }),
    engine: {
      runTask: async () => ({ ok: true, reason: "已完成", message: listText, stats: { doneMessage: listText } }),
      clearSessionGrants: () => {},
    },
    identifyTarget: () => ({ h: 1, label: "Explorer" }),
  });
  await session.launchTask("先报清单", { h: 1, label: "Explorer" });
  assert.equal(session.snapshot().resultText, listText);
  session.displayResult("");
  assert.equal(session.snapshot().resultText, "");
});

// ===================== 插话暂停门、统一打断与 Silero VAD 旁路 =====================
test("ActionPauseGate：暂停阻塞、恢复放行、取消立即拒绝且不残留监听器", async () => {
  const { ActionPauseGate } = require("../src/barge-in");
  const g = new ActionPauseGate();
  await g.waitIfPaused(new AbortController().signal);
  g.pause("speech");
  let done = false;
  const p = g.waitIfPaused(new AbortController().signal).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(done, false);
  g.resume("false_trigger");
  await p;
  assert.equal(done, true);

  g.pause("again");
  const ac = new AbortController();
  const p2 = g.waitIfPaused(ac.signal).then(() => "resolved", (e) => e.code);
  ac.abort();
  assert.equal(await p2, "CANCELLED");
  assert.equal(g._waiters.size, 0, "取消后不得残留挂起等待者");
  g.resume();
});

test("统一插话语义（ASR）：暂停期间确认放行不落地，误触发恢复，明确取消与迟到 allow 拦截，暂停超时安全取消", async (t) => {
  const { DuplexSession } = require("../src/duplex");
  const { createEngine } = require("../src/engine");
  const reqs = [];
  mockFetch(t, () => new Promise((resolve) => {
    const item = { settled: false, respond: (o) => { if (!item.settled) { item.settled = true; resolve(okJson(o)); } } };
    reqs.push(item);
  }));
  const settleAll = () => { for (const r of reqs) r.respond(textResp('{"action":"done","status":"completed"}')); };
  const cfg = models.normalizeSettings({
    mode: "full_duplex", strategy: "react", approval: "always", maxSteps: 6, stepDelayMs: 0, maxFormatRetries: 0,
    profiles: { p1: { kind: "vision", url: "http://127.0.0.1:5555/v1", model: "m", protocol: "json" } },
    roles: { policy: "p1", asr: "local-asr" },
  });
  const world = { version: 1, focused: true, buttonLabel: "" };
  const io = makeFakeIO(world);
  let asrText = "";
  let session;
  const engine = createEngine({ io, getConfig: () => cfg, hooks: { confirm: (info) => session.confirmAction(info, session.active?.token) } });
  session = new DuplexSession({
    getConfig: () => cfg,
    engine,
    transcribe: async () => asrText,
    identifyTarget: () => ({ h: 1, label: "MockWin" }),
    test: true,
    onChange: () => {},
    confirmHooks: { show: () => {}, hide: () => {} },
  });
  t.after(() => session.stopMic());

  // 1) 先弹确认卡，起声插话暂停后点「允许」也不执行；空转写（误触发）恢复任务后落地一次
  session.mic = true;
  const p1 = session.submitText("点击保存", { h: 1, label: "MockWin" });
  await waitFor(() => reqs.length === 1);
  reqs[0].respond(textResp('{"action":"click","x":100,"y":200}'));
  await waitFor(() => !!session.pendingConfirm);
  const cid = session.pendingConfirm.id;
  session.onSpeechBargeIn({ source: "vad_barge_in" });
  assert.equal(session.pauseGate.isPaused(), true);
  assert.equal(session.resolveConfirm(cid, true), true, "确认卡仍由用户正常处理");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(io.world.version, 1, "插话暂停期间即使确认允许也不得下发动作");
  assert.ok(session.active, "任务未被误取消");

  asrText = ""; // 误触发转写为空
  await session.handleUtterance(Buffer.alloc(640, 0), { h: 1, label: "MockWin" });
  assert.equal(session.pauseGate.isPaused(), false, "空转写误触发后自动恢复暂停任务");
  await waitFor(() => io.world.version === 2, 1500);
  assert.equal(io.world.version, 2, "恢复暂停后先前获准的动作只落地一次");
  session.cancelTask("cleanup");
  settleAll();
  await p1;
  assert.equal(session.active, null);

  // 2) 显式「暂停 / 继续」口令保留任务不取消
  const longP = session.submitText("长按任务占位", { h: 1, label: "MockWin" });
  await waitFor(() => session.active && reqs.length >= 3);
  const keepToken = session.active.token;
  assert.equal(session.handleControlText("等一下"), true);
  assert.equal(session.pauseGate.isPaused(), true);
  assert.equal(session.active.token, keepToken);
  assert.equal(session.handleControlText("继续执行"), true);
  assert.equal(session.pauseGate.isPaused(), false);
  assert.equal(session.active.token, keepToken, "继续口令恢复同一任务而非取消重开");
  session.cancelTask("cleanup");
  settleAll();
  await longP;

  // 3) 起声暂停中喊「停止」：取消任务、确认卡不悬挂、迟到 allow 无效
  session.mic = true;
  session.launchTask("再点一次", { h: 1, label: "MockWin" });
  const t3Token = session.active.token;
  session.onSpeechBargeIn({ source: "vad_barge_in" });
  assert.equal(session.pauseGate.isPaused(), true);
  asrText = "停止";
  await session.handleUtterance(Buffer.alloc(640, 10), { h: 1 });
  assert.equal(session.active, null);
  assert.equal(session.pauseGate.isPaused(), false);
  assert.equal(t3Token.signal.aborted, true);

  // 4) 有界暂停超时自动安全取消，绝不无限挂起
  session.pauseMaxMs = 50;
  session.launchTask("会超时的暂停", { h: 1 });
  session.onSpeechBargeIn({ source: "vad_barge_in" });
  assert.equal(session.pauseGate.isPaused(), true);
  await waitFor(() => !session.active, 1500);
  assert.equal(session.pauseGate.isPaused(), false);
});

test("统一插话语义（实时前台）：VAD 起声一次停播+暂停动作、上行音频不裁剪、误触发恢复、急停与改口分流、降级回能量", async (t) => {
  const { RealtimeVoiceManager } = require("../src/realtime-voice");
  const sentToChild = [];
  const rendererMsgs = [];
  const calls = { pause: 0, resume: 0, cancel: 0, launch: [] };
  let vadOn = true;
  const activeTask = { token: {} };
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ voiceFront: "realtime" }),
    setStatus: () => {},
    displayHeard: () => {},
    sendRenderer: (m) => rendererMsgs.push(m),
    launchTask: (task) => { calls.launch.push(task); return { token: {} }; },
    cancelTask: () => { calls.cancel++; },
    getActiveTask: () => activeTask,
    pauseActions: () => { calls.pause++; },
    resumeActions: () => { calls.resume++; },
    isVadAvailable: () => vadOn,
    resumeGraceMs: 30,
  });
  mgr.active = true;
  mgr.ready = true;
  mgr.voiceOut = true;
  mgr._sendToChild = (m) => { sentToChild.push(m); return true; };
  t.after(() => mgr.destroySync());

  mgr._playbackEndAt = performance.now() + 5000;
  mgr.onVadSpeechStart();
  mgr.onVadSpeechStart(); // 同一段语音重复起声只打断一次
  assert.equal(mgr.metrics.interrupts, 1);
  assert.equal(calls.pause, 1);
  assert.equal(rendererMsgs.filter((m) => m.type === "interrupt").length, 1);

  for (let i = 0; i < 20; i++) mgr.pushAudio(Buffer.alloc(3200, 30));
  const audioMsgs = sentToChild.filter((m) => m.cmd === "audio");
  assert.equal(audioMsgs.length, 20, "插话暂停期间发往 O5 的音频一块都不能裁剪");
  assert.equal(mgr.metrics.interrupts, 1, "VAD 可用时不再由回声能量重复触发打断");

  // 误触发：语音段结束且未调用工具，宽限期后恢复任务
  mgr.onVadSpeechEnd();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(calls.resume, 1, "误触发后自动恢复后台任务");

  // 改口：新语音段 -> dispatch_task 立即解除暂停并派新活，之后 speech_end 不再重复 resume
  mgr._playbackEndAt = performance.now() + 2000;
  mgr.onVadSpeechStart();
  await mgr._handleToolCall("dispatch_task", { task: "改成打开记事本" });
  mgr.onVadSpeechEnd();
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(calls.launch, ["改成打开记事本"]);
  assert.equal(calls.resume, 2, "dispatch_task 时立即解除一次暂停，后续不再重复恢复");
  assert.equal(mgr.metrics.interrupts, 2);

  // 明确停止：stop_task 取消后台任务，绝不恢复已取消任务
  mgr.onVadSpeechStart();
  await mgr._handleToolCall("stop_task", {});
  mgr.onVadSpeechEnd();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(calls.cancel, 1);
  assert.equal(calls.resume, 3, "stop_task 也先经 resumeActions 复位暂停门再取消任务，取消后不再有后续恢复");

  // VAD 降级为不可用时回退能量打断
  const beforeFallback = mgr.metrics.interrupts;
  vadOn = false;
  mgr._playbackEndAt = performance.now() + 5000;
  mgr.pushAudio(Buffer.alloc(3200, 60));
  mgr.pushAudio(Buffer.alloc(3200, 60));
  assert.equal(mgr.metrics.interrupts, beforeFallback + 1, "VAD 不可用时回退 isLoud 能量打断");
});

test("VadService：起止状态机、跨流迟到帧隔离与缺模型/子进程异常优雅降级", () => {
  const { VadService } = require("../src/vad");
  const { EventEmitter } = require("node:events");
  const children = [];
  const makeFakeChild = () => {
    const c = new EventEmitter();
    c.exitCode = null;
    c.connected = true;
    c.sent = [];
    c.stderr = null;
    c.send = (m) => c.sent.push(m);
    c.kill = () => { c.exitCode = 0; c.connected = false; };
    children.push(c);
    return c;
  };
  const events = [];
  const vad = new VadService({ forkChild: () => makeFakeChild() });
  vad.onEvent((e) => events.push(e.type));
  const pcm = Buffer.alloc(1024);
  vad.push(pcm, "s1");
  vad.push(pcm.subarray(0, 333), "s1"); // 非整帧字节块也能原样转发，由子进程切帧
  const c1 = children[0];
  c1.emit("message", { type: "ready" });
  assert.equal(c1.sent.filter((m) => m.cmd === "pcm").length, 2, "ready 前缓存的音频块全部补发");

  const fr = (probs) => probs.map((p, i) => ({ frameSeq: i + 1, prob: p }));
  c1.emit("message", { type: "frames", streamId: "s1", frames: fr([0.9]) });
  assert.deepEqual(events, []);
  c1.emit("message", { type: "frames", streamId: "s1", frames: fr([0.8]) });
  assert.deepEqual(events, ["speech_start"], "连续 2 帧高于阈值触发一次起声");
  c1.emit("message", { type: "frames", streamId: "s1", frames: fr(Array(15).fill(0.01)) });
  assert.equal(events.length, 1, "未满静音挂起帧数不结束语音段");
  c1.emit("message", { type: "frames", streamId: "s1", frames: fr([0.02]) });
  assert.deepEqual(events, ["speech_start", "speech_end"]);

  // 切换流后旧 streamId 帧被丢弃
  vad.push(pcm, "s2");
  assert(c1.sent.some((m) => m.cmd === "reset" && m.streamId === "s2"));
  c1.emit("message", { type: "frames", streamId: "s1", frames: fr([0.99, 0.99]) });
  assert.equal(vad.metrics.droppedStale, 2);
  assert.equal(events.filter((x) => x === "speech_start").length, 1);

  // 子进程报告初始化失败 -> 降级，不再推流也不抛异常
  c1.emit("message", { type: "init_error", message: "no onnxruntime-node" });
  assert.equal(vad.isAvailable(), false);
  assert.equal(events.at(-1), "degraded");
  const evLen = events.length;
  vad.push(pcm, "s2");
  assert.equal(events.length, evLen, "降级后不再产生语音事件");

  // 模型文件不存在 -> 直接优雅降级
  const missing = new VadService({ modelPath: "Z:/nonexistent/silero_vad.onnx", forkChild: () => makeFakeChild() });
  missing.push(pcm, "s1");
  assert.equal(missing.isAvailable(), false);
  assert.equal(children.length, 1, "缺模型时根本不 fork 子进程");
  vad.close();
});

test("自然停声口令与离线播报 WAV 解码边界", () => {
  assert.equal(control("停，别再动了。"), "cancel");
  assert.equal(control("别动了"), "cancel");
  assert.equal(control("别再动了"), "cancel");
  assert.equal(control("取消吧"), "cancel");
  assert.equal(control("停一下"), "pause");
  assert.equal(control("先按文件类型列个整理方案，别移动。"), undefined);
  assert.equal(control("点击停止按钮"), undefined);

  const { decodeWavToF32Base64 } = require("../src/control");
  const n = 2400; // 0.1s @ 24kHz
  const wav = Buffer.alloc(44 + n * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write("WAVE", 8);
  wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(i === 100 ? 16384 : 0, 44 + i * 2);
  const dec = decodeWavToF32Base64(wav, 24000);
  assert(Math.abs(dec.durationSec - 0.1) < 1e-6);
  const raw = Buffer.from(dec.f32Base64, "base64");
  assert.equal(raw.readFloatLE(100 * 4), 0.5);
});

test("语音插话停播去抖、取消停声不关麦、语音改口合并已执行动作语境", async (t) => {
  const { DuplexSession } = require("../src/duplex");
  const runs = [];
  let stops = 0;
  let asrText = "";
  const session = new DuplexSession({
    getConfig: () => ({ mode: "full_duplex", showTranscript: true }),
    engine: {
      runTask: (p) => new Promise((resolve) => runs.push({ p, resolve })),
      clearSessionGrants: () => {},
    },
    transcribe: async () => asrText,
    identifyTarget: () => ({ h: 1, label: "MockWin" }),
    stopPlayback: () => { stops++; },
    releaseHeldInput: () => {},
    onChange: () => {},
    confirmHooks: { show: () => {}, hide: () => {} },
    test: true,
  });
  t.after(() => {
    for (const r of runs) r.resolve({ cancelled: true });
    session.stopMic();
  });

  session.mic = true;
  asrText = "画一座小屋";
  const u1 = session.handleUtterance(Buffer.from("a"), { h: 1, label: "MockWin" });
  await waitFor(() => runs.length === 1);
  runs[0].p.onEvent({ type: "action_done", action: { action: "draw", x: 1 }, changed: true });

  // VAD 与能量起声紧邻双触发只停播一次，任务保持暂停不取消
  session.onSpeechBargeIn({ source: "vad_barge_in" });
  session.onSpeechStart();
  assert.equal(stops, 1, "400ms 内双路起声只停播一次");
  assert.equal(session.pauseGate.isPaused(), true);
  assert(session.active);

  // 语音改口走合并语境（包含旧指令与已执行动作），新任务替换旧任务
  asrText = "改成一条小河";
  const u2 = session.handleUtterance(Buffer.from("b"), { h: 1, label: "MockWin" });
  await waitFor(() => runs.length === 2);
  const ic = runs[1].p.context?.interruptedContext;
  assert(ic && ic.instruction.includes("画一座小屋"), JSON.stringify(ic));
  assert.equal(ic.doneActions.length, 1);
  runs[0].resolve({ ok: true });
  await u1;
  assert(session.active, "旧任务迟到完成不清掉新任务");
  runs[1].resolve({ ok: true });
  await u2;
  await waitFor(() => !session.active);

  // 再启动一个长任务并插话，随后口令「停，别再动了」：停任务、停声音、麦克风仍开
  asrText = "往左滑一下";
  session.handleUtterance(Buffer.from("c"), { h: 1, label: "MockWin" });
  await waitFor(() => runs.length === 3);
  const stopsBeforeCancel = stops;
  asrText = "停，别再动了。";
  const rCancel = await session.handleUtterance(Buffer.from("d"), { h: 1, label: "MockWin" });
  assert.equal(rCancel.control, true);
  assert(stops > stopsBeforeCancel, "明确取消必须停掉当前播报");
  assert.equal(session.active, null);
  assert.equal(session.pauseGate.isPaused(), false);
  assert.equal(session.mic, true, "语音取消任务不得把持续监听关掉");
});

// ===== 跨平台平台驱动层拆分测试（路由、非 win32 安全降级、darwin/linux 驱动接口） =====
const UNIFIED_DESKTOP_METHODS = [
  "active", "postPointer", "identify", "focus", "check", "apply", "applyDrag", "busy",
  "pointer", "field", "location", "locateText", "hit", "isRelatedWindow", "isAllowedActive",
  "releaseAllInput", "syntheticActive", "getCursorPos", "listRelatedPopups", "launchApp",
];

test("desktop.js 路由与统一导出契约：win32 行为不变，darwin/linux 不加载 user32.dll", () => {
  const { loadDriver, DRIVER_MODULES } = require("../src/platform");
  for (const p of ["win32", "darwin", "linux"]) {
    const calls = [];
    const fake = { marker: p };
    const got = loadDriver(p, { requireFn: (id) => { calls.push(id); return fake; } });
    assert.equal(got, fake);
    assert.deepEqual(calls, [DRIVER_MODULES[p]]);
  }
  assert.throws(() => loadDriver("freebsd"), /不支持的操作系统平台/);

  const winDesktop = require("../src/desktop");
  for (const m of UNIFIED_DESKTOP_METHODS) assert.equal(typeof winDesktop[m], "function", "desktop 缺少方法 " + m);
  assert.equal(winDesktop.platform, process.platform);

  for (const file of ["platform/darwin.js", "platform/linux.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8");
    assert(!/load\(\s*["\x27]user32\.dll["\x27]\s*\)/.test(src), file + " 不得加载 user32.dll");
  }
  // 跨平台 require 顶层安全：不触发任何系统 DLL 或子进程
  const darwinMod = require("../src/platform/darwin");
  const linuxMod = require("../src/platform/linux");
  for (const m of UNIFIED_DESKTOP_METHODS) {
    assert.equal(typeof darwinMod[m], "function", "darwin 缺少方法 " + m);
    assert.equal(typeof linuxMod[m], "function", "linux 缺少方法 " + m);
  }
  assert.equal(darwinMod.platform, "darwin");
  assert.equal(linuxMod.platform, "linux");
});

test("非 win32 模拟加载：desktop/start-menu/input-monitor-win32/wechat/windows-apps 安全降级不崩溃", () => {
  const origPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const cacheKeys = ["../src/desktop", "../src/wechat", "../src/start-menu", "../src/windows-apps"].map((m) => require.resolve(m));
  const savedCache = new Map(cacheKeys.map((k) => [k, require.cache[k]]));
  try {
    for (const target of ["darwin", "linux"]) {
      Object.defineProperty(process, "platform", { value: target, configurable: true });
      for (const k of cacheKeys) delete require.cache[k];
      const routed = require("../src/desktop");
      assert.equal(routed.platform, target);
      assert.equal(typeof routed.identify, "function");
      assert.equal(require("../src/start-menu").menuApp("记事本"), undefined);
      assert.doesNotThrow(() => require("../src/wechat"));
      assert.throws(() => require("../src/input-monitor-win32").createWin32InputBackend().start(() => {}), /仅.*Windows/);
      assert.rejects(() => require("../src/windows-apps").openWindowsApp("notepad"), /仅支持 Windows/);
    }
  } finally {
    Object.defineProperty(process, "platform", origPlatform);
    for (const k of cacheKeys) {
      if (savedCache.get(k)) require.cache[k] = savedCache.get(k);
      else delete require.cache[k];
    }
  }
});

test("darwin 驱动：JXA 窗口外框 identify/focus、CGEvent 点击/右键/拖拽/输入/快捷键与 open -a 启动", async () => {
  const { createDarwinDriver, resolvePress } = require("../src/platform/darwin");
  const windowsPayload = JSON.stringify([
    { WindowNumber: 999, OwnerPID: process.pid, OwnerName: "AirPilot", Name: "悬浮条", Bounds: { X: 0, Y: 0, Width: 400, Height: 60 }, Layer: 0 },
    { WindowNumber: 42, OwnerPID: 1234, OwnerName: "Safari", Name: "Example", Bounds: { X: 10, Y: 20, Width: 800, Height: 600 }, Layer: 0 },
  ]);
  const syncCalls = [];
  const asyncCalls = [];
  const posted = [];
  const unicodeWrites = [];

  const fakeKoffi = {
    struct: (name, def) => def,
    load: () => ({
      func: (name) => {
        const fns = {
          CGEventPost: (tap, ev) => { posted.push(ev); },
          CGEventCreateMouseEvent: (src, type, pt, btn) => ({ kind: "mouse", type, x: pt.x, y: pt.y, button: btn, fields: {} }),
          CGEventCreateKeyboardEvent: (src, code, down) => ({ kind: "key", code, down }),
          CGEventKeyboardSetUnicodeString: (ev, len, buf) => { const s = buf.subarray(0, len * 2).toString("utf16le"); ev.text = s; unicodeWrites.push(s); },
          CGEventSetFlags: (ev, flags) => { ev.flags = flags; },
          CGEventSetIntegerValueField: (ev, f, v) => { ev.fields[f] = v; },
          CGEventCreateScrollWheelEvent: (src, unit, count, w1, w2) => ({ kind: "scroll", w1, w2 }),
          CGEventCreate: () => ({ kind: "query" }),
          CGEventGetLocation: () => ({ x: 500, y: 300 }),
          CFRelease: () => {},
        };
        return fns[name] || (() => {});
      },
    }),
  };

  const drv = createDarwinDriver({
    koffi: fakeKoffi,
    execFileSync: (cmd, args) => {
      syncCalls.push([cmd, args]);
      if (args.includes("-l") && args.includes("JavaScript")) return windowsPayload;
      return "";
    },
    execFile: (cmd, args, opts, cb) => {
      if (typeof opts === "function") { cb = opts; }
      asyncCalls.push([cmd, args]);
      const isField = args.some((a) => String(a).includes("AXFocusedUIElement"));
      cb(null, isField ? "1234:AXTextField" : "", "");
    },
  });

  const t = drv.identify();
  assert.equal(t.h, 42, "跳过自身进程悬浮条选中 Safari 窗口");
  assert.deepEqual({ x: t.x, y: t.y, w: t.w, height: t.height, pid: t.pid }, { x: 10, y: 20, w: 800, height: 600, pid: 1234 });
  assert.equal(drv.identify().h, 42);

  drv.focus(42);
  const focusCall = syncCalls.find(([cmd, a]) => cmd === "/usr/bin/osascript" && !a.includes("JavaScript"));
  assert(focusCall && focusCall[1].join(" ").includes("unix id is 1234"));

  // 单击（非接管走 CGEvent 注入）落点换算：x=10+800*0.5=410, y=20+600*0.5=320
  drv.apply(t, { action: "click", x: 500, y: 500 });
  assert(posted.some((e) => e.kind === "mouse" && e.type === 1 && e.x === 410 && e.y === 320));
  assert(posted.some((e) => e.kind === "mouse" && e.type === 2 && e.x === 410 && e.y === 320));

  posted.length = 0;
  drv.apply(t, { action: "double_click", x: 500, y: 500 });
  assert.equal(posted.filter((e) => e.type === 1).length, 2, "双击包含两组按下");

  posted.length = 0;
  drv.apply(t, { action: "right_click", x: 500, y: 500 });
  assert(posted.some((e) => e.type === 3 && e.button === 1) && posted.some((e) => e.type === 4));

  drv.apply(t, { action: "press", key: "ctrl+c" });
  assert.equal(resolvePress("ctrl+c").code, 8);
  assert.equal(resolvePress("ctrl+c").flags, 0x100000, "darwin 常用编辑快捷键 ctrl 映射 Cmd");
  assert(posted.some((e) => e.kind === "key" && e.code === 8 && e.flags & 0x100000));

  posted.length = 0;
  drv.apply(t, { action: "write", text: "中" });
  assert.deepEqual(unicodeWrites, ["中", "中"]);

  posted.length = 0;
  await drv.applyDrag(t, { action: "drag", path: [{ x: 0, y: 0 }, { x: 999, y: 999 }] }, false, undefined, () => {});
  assert(posted.some((e) => e.type === 1 && e.x === 10) && posted.some((e) => e.type === 6) && posted.some((e) => e.type === 2 && e.x === 809 && e.y === 619), "拖拽含按下、LeftMouseDragged 与终点抬起");

  assert.equal(await drv.field(), "1234:AXTextField");
  await drv.launchApp("chrome");
  assert(asyncCalls.some(([cmd, a]) => cmd === "/usr/bin/open" && a.join(" ") === "-a Google Chrome"));
  await assert.rejects(() => drv.launchApp("bad; rm -rf /"), /不支持的应用名称/);
});

test("linux 驱动：X11 xdotool/xprop 统一接口与 Wayland 明确降级提示", async () => {
  const { createLinuxDriver, isWaylandSession } = require("../src/platform/linux");
  assert.equal(isWaylandSession({ XDG_SESSION_TYPE: "wayland" }), true);
  assert.equal(isWaylandSession({ WAYLAND_DISPLAY: "wayland-1" }), true);
  assert.equal(isWaylandSession({ DISPLAY: ":0", XDG_SESSION_TYPE: "x11" }), false);

  const wlDrv = createLinuxDriver({ env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-1" } });
  assert.throws(() => wlDrv.identify(), (e) => e.code === "WAYLAND_UNSUPPORTED" && /Wayland/.test(e.message));
  assert.throws(() => wlDrv.apply({ h: 1, pid: 1 }, { action: "press", key: "enter" }), /Wayland/);

  const syncCalls = [];
  const asyncCalls = [];
  const env = { DISPLAY: ":99", XDG_SESSION_TYPE: "x11" };
  const drv = createLinuxDriver({
    env,
    selfPid: 99999,
    execFileSync: (cmd, args) => {
      syncCalls.push([cmd, args]);
      const joined = args.join(" ");
      if (cmd === "xdotool" && joined === "getactivewindow") return "777\n";
      if (cmd === "xdotool" && joined.startsWith("getwindowgeometry")) return "X=100\nY=50\nWIDTH=640\nHEIGHT=480\n";
      if (cmd === "xprop") return '_NET_WM_PID(CARDINAL) = 4321\n_NET_WM_NAME(UTF8_STRING) = "Terminal"\n';
      if (cmd === "xdotool" && joined === "getmouselocation --shell") return "X=200\nY=150\n";
      return "";
    },
    execFile: (cmd, args, opts, cb) => {
      asyncCalls.push([cmd, args]);
      cb(null, "", "");
    },
  });

  const t = drv.identify();
  assert.deepEqual({ h: t.h, pid: t.pid, x: t.x, y: t.y, w: t.w, height: t.height, title: t.title }, { h: 777, pid: 4321, x: 100, y: 50, w: 640, height: 480, title: "Terminal" });
  drv.focus(777);
  assert(syncCalls.some(([c, a]) => c === "xdotool" && a.join(" ") === "windowactivate --sync 777"));
  drv.check(t);

  drv.apply(t, { action: "press", key: "ctrl+c" });
  assert(syncCalls.some(([c, a]) => c === "xdotool" && a.join(" ") === "key --clearmodifiers ctrl+c"));
  drv.apply(t, { action: "write", text: "你" });
  assert(syncCalls.some(([c, a]) => c === "xdotool" && a[0] === "type" && a.at(-1) === "你"));
  syncCalls.length = 0;
  drv.apply(t, { action: "click", x: 500, y: 500 });
  assert(syncCalls.some(([c, a]) => c === "xdotool" && a.join(" ") === "mousemove --sync 420 290"));
  assert(syncCalls.some(([c, a]) => c === "xdotool" && a.join(" ") === "click 1"));

  await drv.launchApp("notepad");
  assert(asyncCalls.some(([c]) => c === "gedit"));
  await drv.launchApp("org.gnome.Calculator");
  assert(asyncCalls.some(([c, a]) => c === "xdg-open" && a[0].endsWith("org.gnome.Calculator.desktop")));
  await assert.rejects(() => drv.launchApp("evil; touch /tmp/pwn"), /不支持的应用名称/);
});

test("package.json electron-builder 配置完整：asarUnpack、三端目标与图标", () => {
  const pkg = require("../package.json");
  assert(pkg.devDependencies["electron-builder"], "缺少 electron-builder devDependency");
  assert(pkg.scripts.pack && pkg.scripts.dist, "缺少 pack/dist 脚本");
  const b = pkg.build;
  assert(Array.isArray(b.win.target) && b.win.target.includes("nsis") && b.win.target.includes("zip"));
  assert(b.mac.target.includes("dmg"));
  assert(b.linux.target.includes("AppImage"));
  assert.equal(b.win.icon, "assets/airpilot.ico");
  assert.equal(b.mac.icon, "assets/airpilot.png");
  assert.equal(b.linux.icon, "assets/airpilot.png");
  for (const need of ["node_modules/koffi/**", "node_modules/onnxruntime-node/**", "vendor/**", "assets/o5-voice.wav"]) {
    assert(b.asarUnpack.includes(need), "asarUnpack 缺少 " + need);
  }
});


test("local-models manage.js：统一 llama.cpp 配方加载、环境检测与后台进程启停健康检查闭环", async (t) => {
  const mgr = require("../scripts/local-models/manage");
  const recipes = mgr.loadRecipes();
  assert(recipes["asr-qwen3"] && recipes["vlm-qwen4"] && recipes["omni-minicpm-o4"]);
  const doc = mgr.doctor();
  assert.equal(doc.platform, process.platform);
  assert(doc.totalRamGb > 0);
  assert.deepEqual(Object.keys(doc.runtimes), ["llama-server"]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "airpilot-lm-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const mockServerScript = path.join(tmpDir, "mock-server.js");
  const port = 19000 + Math.floor(Math.random() * 2000);
  fs.writeFileSync(
    mockServerScript,
    `const http = require("node:http");
const fs = require("node:fs");
fs.writeSync(1, "MOCK_MODEL_READY\\n");
const s = http.createServer((req, res) => { res.writeHead(200, {"content-type":"application/json"}); res.end('{"ok":true}'); });
s.listen(${port}, "127.0.0.1");
`,
    "utf8",
  );
  const customRecipes = path.join(tmpDir, "recipes.json");
  fs.writeFileSync(
    customRecipes,
    JSON.stringify({
      recipes: {
        "mock-vlm": {
          name: "Mock VLM",
          role: "policy",
          bin: process.execPath,
          port,
          healthUrl: `http://127.0.0.1:${port}/health`,
          command: [process.execPath, mockServerScript],
          minRamGb: 1,
        },
      },
    }),
    "utf8",
  );

  const stateDir = path.join(tmpDir, "state");
  const started = await mgr.startRecipe("mock-vlm", { recipesPath: customRecipes, stateDir, skipWhich: true, waitTimeoutMs: 8000 });
  assert.equal(started.ok, true);
  assert.equal(started.ready, true);
  assert(started.pid > 0);

  const statusRows = await mgr.getStatus({ recipesPath: customRecipes, stateDir });
  assert.equal(statusRows[0].running, true);
  assert.equal(statusRows[0].healthy, true);
  assert(mgr.readLogs("mock-vlm", { stateDir }).includes("MOCK_MODEL_READY"));

  const stopped = mgr.stopRecipe("mock-vlm", { stateDir });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
});


async function mockVoiceServer(t, onMessage) {
  const http = require("node:http");
  const crypto = require("node:crypto");
  const received = [];
  let reqUrl = "";
  let reqAuth = "";
  const sendFrame = (sock, str) => {
    const payload = Buffer.from(str, "utf8");
    const hdr = payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
    sock.write(Buffer.concat([hdr, payload]));
  };
  const srv = http.createServer();
  srv.on("upgrade", (req, sock) => {
    t.after(() => sock.destroy());
    reqUrl = req.url;
    reqAuth = req.headers.authorization || "";
    const key = req.headers["sec-websocket-key"];
    const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        buf = buf.subarray(need);
        if ((data.length > 0)) {
          try {
            const msg = JSON.parse(data.toString("utf8"));
            received.push(msg);
            onMessage(msg, (event) => sendFrame(sock, JSON.stringify(event)));
          } catch {}
        }
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const port = srv.address().port;

  return { received, port, request: () => ({ reqUrl, reqAuth }) };
}

test("OpenAI Realtime 兼容客户端（OpenAI / Qwen-Omni）：握手、4 工具边界、流式音频、打断与配置归一化", async (t) => {
  const { OpenAIRealtimeClient, buildRealtimeWsUrl } = require("../src/openai-rt-front");
  const { loadRecipes } = require("../scripts/local-models/manage");

  // 1. URL 构造与安全校验
  assert.equal(
    buildRealtimeWsUrl("wss://dashscope.aliyuncs.com/api-ws/v1/realtime", "qwen3.8-omni-flash-realtime"),
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime",
  );
  assert.throws(() => buildRealtimeWsUrl("ws://example.com/v1/realtime", "m"), /仅允许 wss/);

  // 2. 配置归一化支持 qwen_realtime 与 openai_realtime
  const cfgQ = models.normalizeSettings({
    voiceFront: "realtime",
    profiles: { "realtime-o5": { kind: "realtime", provider: "qwen_realtime" } },
  });
  assert.equal(cfgQ.profiles["realtime-o5"].protocol, "openai_realtime");
  assert.equal(cfgQ.profiles["realtime-o5"].model, "qwen3.8-omni-flash-realtime");
  assert(cfgQ.profiles["realtime-o5"].url.includes("dashscope.aliyuncs.com"));
  const cfgEnv = models.normalizeSettings({ voiceFront: "realtime", profiles: { "realtime-o5": { kind: "realtime", provider: "modelbest", apiKeyEnv: "AIRPILOT_REALTIME_API_KEY" } } });
  assert.equal(cfgEnv.profiles["realtime-o5"].apiKeyEnv, "AIRPILOT_REALTIME_API_KEY");
  const cfgStep = models.normalizeSettings({ voiceFront: "realtime", profiles: { "realtime-o5": { kind: "realtime", provider: "stepfun_realtime" } } });
  assert.equal(cfgStep.profiles["realtime-o5"].protocol, "openai_realtime");
  assert.equal(cfgStep.profiles["realtime-o5"].model, "stepaudio-3-realtime");
  assert(cfgStep.profiles["realtime-o5"].url.includes("api.stepfun.com"));

  // 3. 本地模型配方包含 omni-qwen3
  const recipes = loadRecipes();
  assert.equal(recipes["omni-qwen3"].port, 8082);
  assert(recipes["omni-qwen3"].model.includes("Qwen3-Omni-30B-A3B"));

  // 4. 真实本地 WebSocket 闭环：session.update 只声明 2 工具、拦截伪造工具、音频推送与打断
  const { received, port, request } = await mockVoiceServer(t, (msg, send) => {
    if (msg.type === "session.update") {
      send({ type: "session.updated" });
      send({ type: "response.created", response: { id: "r1" } });
      send({ type: "response.audio.delta", response_id: "r1", delta: Buffer.alloc(960).toString("base64") });
      send({ type: "response.function_call_arguments.done", name: "click_now", call_id: "c_bad", arguments: "{}" });
      send({ type: "response.function_call_arguments.done", name: "dispatch_task", call_id: "c_ok", arguments: JSON.stringify({ task: "打开记事本" }) });
    }
  });

  const events = [];
  const toolCalls = [];
  const client = new OpenAIRealtimeClient({
    url: `ws://127.0.0.1:${port}/v1/realtime`,
    model: "qwen3.8-omni-flash-realtime",
    apiKey: "test-key",
    voiceOut: true,
    onEvent: (type, fields) => events.push({ type, fields }),
    onToolCall: async (c) => { toolCalls.push(c); return { status: "accepted" }; },
  });
  t.after(() => client.close());

  await client.connect();
  client.pushPcm16(Buffer.alloc(640));
  client.interruptPlayback("barge_in", 0.4);
  await client.sendStandaloneEvent("任务已完成", "done");
  await new Promise((r) => setTimeout(r, 150));

  const { reqUrl, reqAuth } = request();
  assert(reqUrl.includes("model=qwen3.8-omni-flash-realtime"));
  assert.equal(reqAuth, "Bearer test-key");
  const su = received.find((m) => m.type === "session.update");
  assert.deepEqual(su.session.tools.map((x) => x.name).sort(), ["dispatch_task", "query_task", "report_reply", "stop_task"]);
  assert(received.some((m) => m.type === "input_audio_buffer.append"));
  assert(received.some((m) => m.type === "response.cancel"));
  assert(received.some((m) => m.type === "conversation.item.create" && m.item?.call_id === "c_ok"));
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].name, "dispatch_task");
  assert(events.some((e) => e.type === "audio"));
  assert(events.some((e) => e.type === "session_error" && e.fields.message.includes("click_now")));
});

test("GPT-Live 语音子进程：握手、PCM 转换、委派、回灌与关闭", async (t) => {
  const profile = models.normalizeSettings({
    profiles: { "realtime-o5": { kind: "realtime", provider: "gpt_live" } },
  }).profiles["realtime-o5"];
  assert.equal(profile.protocol, "gpt_live");
  assert.equal(profile.url, "wss://api.openai.com/v1/live/sessions");
  const { received, port, request } = await mockVoiceServer(t, (msg, send) => {
    if (msg.type !== "session.start") return;
    send({ type: "session.started" });
    send({ type: "session.output_audio.delta", delta: Buffer.from([0, 64, 0, 128]).toString("base64") });
    const request = { type: "session.delegation.created", delegation: { target: "client", id: "d1" }, offset_ms: 1100 };
    send(request);
    send({ type: "session.input_transcript.delta", start_ms: 0, end_ms: 500, delta: "帮我打开" });
    send({ type: "session.input_transcript.delta", start_ms: 500, end_ms: 1000, delta: "记事本" });
    send(request);
    send({ type: "response.event", delegation_id: "d1", event: { type: "response.output_item.done",
      item: { type: "function_call", name: "click_now", call_id: "bad", arguments: "{}" } } });
  });
  const child = require("node:child_process").fork(require.resolve("../src/rt-child"), [], { serialization: "advanced" });
  t.after(() => child.kill());
  const events = [];
  child.on("message", (msg) => {
    events.push(msg);
    if (msg.type === "tool_call") child.send({ type: "tool_result", callId: msg.callId, result: { status: "accepted" } });
  });
  child.send({ cmd: "start", protocol: profile.protocol, model: profile.model,
    realtimeUrl: "ws://127.0.0.1:" + port + "/v1/live/sessions", apiKey: "test-key" });
  await waitFor(() => events.some((m) => m.type === "connected"));
  child.send({ cmd: "audio", buf: Buffer.alloc(3200) });
  child.send({ cmd: "interrupt", droppedSec: 0.3 });
  await waitFor(() => received.some((m) => m.type === "session.thinking.append" && m.delegation_id === "d1"));
  child.send({ cmd: "standalone", content: "已完成" });
  await waitFor(() => received.some((m) => m.type === "session.commentary.append" && m.delegation_id === "d1"));
  assert.deepEqual(request(), { reqUrl: "/v1/live/sessions", reqAuth: "Bearer test-key" });
  assert.equal(received[0].type, "session.start");
  const { session } = received[0];
  assert.equal(session.model, "gpt-live-1.2");
  assert.equal(session.audio.format.rate, 24000);
  assert.deepEqual(session.delegation, { type: "client" });
  assert.equal(Buffer.from(received.find((m) => m.type === "session.input_audio.append").audio, "base64").length, 4800);
  assert.deepEqual([...decodeF32(events.find((e) => e.event === "audio").fields.audio)], [0.5, -1]);
  assert.equal(events.find((e) => e.type === "interrupt_done").droppedSec, 0.3);
  const calls = events.filter((e) => e.type === "tool_call");
  assert.deepEqual(calls.map((e) => e.name), ["dispatch_task"]);
  assert.equal(calls[0].arguments.task, "帮我打开记事本");
  assert(!received.some((m) => m.type.startsWith("response.")));
  child.send({ cmd: "close" });
  await waitFor(() => received.some((m) => m.type === "session.close"));
});

test("GPT-Live 拒绝不安全地址，启动失败时不推送音频", async (t) => {
  const { GPTLiveClient } = require("../src/gpt-live-front");
  await assert.rejects(new GPTLiveClient({ url: "ws://example.org" }).connect(), /安全/);
  const { port, received } = await mockVoiceServer(t, (_, send) => send({ type: "session.error", error: { code: "invalid_model" } }));
  const client = new GPTLiveClient({ url: "ws://127.0.0.1:" + port });
  const ready = client.connect();
  client.pushPcm16(Buffer.alloc(32));
  await assert.rejects(ready, /invalid_model/);
  assert.deepEqual(received.map((msg) => msg.type), ["session.start"]);
});

test("GPT-Live 客户端委派：仅消费匹配的用户原话，改口沿用执行入口，暂停与急停不需委派", async (t) => {
  const { GPTLiveClient } = require("../src/gpt-live-front");
  const { RealtimeVoiceManager } = require("../src/realtime-voice");
  const tasks = [], controls = [], replies = [];
  const manager = new RealtimeVoiceManager({
    setStatus() {},
    launchTask(task, opts) { tasks.push({ task, opts }); return { token: tasks.length }; },
    pauseActions(reason) { controls.push(reason); },
    resumeActions(reason) { controls.push(reason); },
    cancelTask(reason) { controls.push(reason); },
  });
  Object.assign(manager, { active: true, ready: true, isLive: true });
  const client = new GPTLiveClient({
    voiceOut: false,
    onEvent: (event, fields) => manager._onChildMessage({ type: "event", event, fields }),
    onToolCall: ({ name, arguments: args }) => manager._handleToolCall(name, args),
  });
  client.ready = true;
  client.send = (type, fields) => replies.push({ type, ...fields });
  t.after(() => client.close());
  const say = (start, delta) => client.handle({
    type: "session.input_transcript.delta", start_ms: start, end_ms: start + 500, delta,
  });
  const delegate = (offset, id = String(offset)) => client.handle({
    type: "session.delegation.created", offset_ms: offset, delegation: { target: "client", id },
  });
  const flush = () => { clearTimeout(client.timer); return client.flush(); };
  say(0, "打开微信");
  await flush();
  assert.equal(tasks.length, 0);
  delegate(600);
  await flush();
  delegate(700, "600");
  delegate(800);
  await flush();
  assert.equal(tasks.length, 1);
  say(2000, "不对，我是说打开浏览器");
  delegate(2600);
  await flush();
  assert.deepEqual(tasks[1], { task: "不对，我是说打开浏览器", opts: { liveDelegation: true } });
  say(4000, "等一下");
  await flush();
  manager.onVadSpeechStart();
  manager.onVadSpeechEnd();
  assert.equal(manager.voicePaused, true);
  say(6000, "继续");
  delegate(6600);
  await flush();
  assert.equal(controls.at(-1), "voice_resume");
  say(8000, "停停停");
  await flush();
  assert.equal(controls.at(-1), "voice_stop");
  delegate(8600);
  await flush();
  say(10000, "今天天气怎么样");
  await flush();
  assert.equal(tasks.length, 2);
  const requests = ["我想看看昨天那份报表", "帮我把这个弄得好看一点", "能不能把它挪到右边？", "不要发送，只帮我检查草稿"];
  for (const [i, phrase] of requests.entries()) {
    const start = 12000 + i * 2000;
    say(start, phrase);
    delegate(start + 600);
    await flush();
  }
  assert.deepEqual(tasks.slice(2).map((entry) => entry.task), requests);
  manager.deps.hasPendingConfirm = () => true;
  say(20000, "允许");
  delegate(20600);
  await flush();
  assert.equal(client.taskId, "18600");
  manager.deps.hasPendingConfirm = () => false;
  say(22000, "打开" + "字".repeat(300) + "，不要提交");
  delegate(22600);
  await flush();
  say(25000, "打开记事本");
  delegate(30000);
  await flush();
  say(32000, "打开微信，");
  delegate(32500);
  say(32500, "停停停");
  await flush();
  assert.equal(controls.filter((x) => x === "voice_stop").length, 2);
  assert.equal(tasks.length, 2 + requests.length);
  assert(replies.every((r) => r.type === "session.thinking.append"));
});

test("GPT-Live 委派由已选视觉策略判断，澄清不执行动作或触发应用直启", async (t) => {
  const io = makeFakeIO({ version: 1, focused: true, buttonLabel: "" });
  let launches = 0, actions = 0, requests = 0;
  io.handleLaunch = async () => { launches++; return { handled: true }; };
  io.executeAction = async () => { actions++; };
  const engine = makeEngineWithCfg(t, {
    io,
    responder: (body) => {
      requests++;
      assert.equal(body.model, "m");
      assert.match(JSON.stringify(body.messages), /needs_clarification/);
      return { action: "done", status: "needs_clarification", text: "你想看哪份报表？" };
    },
  });
  const target = { h: 1, label: "MockWin" };
  const result = await engine.runTask({ instruction: "我想看看昨天那份报表", target, context: { liveDelegation: true } });
  assert.equal(result.clarification, true, result.reason);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "你想看哪份报表？");
  assert.deepEqual([requests, launches, actions], [1, 0, 0]);
  await engine.runTask({ instruction: "打开微信", target });
  assert.deepEqual([requests, launches, actions], [2, 0, 0]);
});

test("密钥只属于原档案的服务，切换服务或地址不继承旧凭证", () => {
  const id = "realtime-o5";
  const cfg = models.normalizeSettings({
    profiles: { [id]: { kind: "realtime", provider: "modelbest", apiKeyEnv: "TEST_RT_KEY" } },
    profileKeys: { [id]: "old-voice", deepseek: "old-policy" },
  });
  const saved = models.buildSettings(cfg, { profiles: cfg.profiles });
  assert.equal(saved.profileKeys[id], "old-voice");
  assert.equal(saved.profiles[id].apiKeyEnv, "TEST_RT_KEY");
  assert.equal(saved.profileKeys["local-vision"], undefined);
  const profiles = {
    [id]: { kind: "realtime", provider: "gpt_live", apiKeyEnv: "TEST_RT_KEY" },
    deepseek: { ...cfg.profiles.deepseek, url: "https://example.org/v1" },
  };
  const changed = models.buildSettings(saved, { profiles });
  for (const key of [id, "deepseek"]) {
    assert.equal(changed.profileKeys[key], undefined);
    assert.equal(changed.profiles[key].apiKeyEnv, undefined);
  }
  assert.equal(models.resolveRole(changed, "policy").key, "");
  assert.equal(models.buildSettings(saved, { profiles, secrets: { [id]: "new-voice" } }).profileKeys[id], "new-voice");
  assert.equal(saved.profileKeys[id], "old-voice");
});

test("兼容实时语音：24 kHz PCM16 与播放器波形、跨块重采样及工具去重", async () => {
  const { OpenAIRealtimeClient } = require("../src/openai-rt-front");
  const { O5FrontClient } = require("../src/o5-front");
  const { resample } = require("../src/rt-pcm");
  const calls = [], frames = [], sent = [];
  const opts = {
    onToolCall: async ({ name }) => { calls.push(name); return { status: "accepted" }; },
    onEvent: (type, fields) => { if (type === "audio") frames.push(fields); },
  };
  const rt = new OpenAIRealtimeClient(opts);
  rt._connectOnce = async () => { rt.ready = true; };
  rt._sendJson = (msg) => sent.push(msg);
  await rt.connect();
  const data = Buffer.from([0, 64, 0, 128, 0, 32, 0, 0]);
  rt.pushPcm16(data.subarray(0, 2));
  rt.pushPcm16(data.subarray(2));
  const bytes = Buffer.concat(sent.map((msg) => Buffer.from(msg.audio, "base64")));
  assert.equal(bytes.length, 12);
  assert.deepEqual(bytes, resample(data, { phase: 0 }));
  rt._handleServerEvent({ type: "response.output_audio.delta", delta: data.toString("base64") });
  assert.deepEqual([...decodeF32(frames[0].audio)], [0.5, -1, 0.25, 0]);
  assert.equal(frames[0].durationSec, 4 / 24000);
  const o5 = new O5FrontClient(opts);
  o5.send = () => true;
  for (let i = 0; i < 2; i++) {
    const call = { name: "dispatch_task", arguments: JSON.stringify({ task: "看一下报表" }) };
    rt._handleServerEvent({ type: "response.function_call_arguments.done", call_id: "same", ...call });
    o5._handleMessage({ type: "response.tool_call.done", tool_call_id: "same", call });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["dispatch_task", "dispatch_task"]);
});

test("实时网关拒绝初始化时不可误报就绪", async (t) => {
  const { OpenAIRealtimeClient } = require("../src/openai-rt-front");
  const { port } = await mockVoiceServer(t, (_, send) => {
    send({ type: "session.created" });
    send({ type: "error", error: { message: "unsupported" } });
  });
  const client = new OpenAIRealtimeClient({ url: "ws://127.0.0.1:" + port, maxRetries: 0 });
  t.after(() => client.close());
  await assert.rejects(client.connect(), /配置失败/);
  assert.equal(client.ready, false);
});

test("实时结果优先使用执行模型反馈，旧任务迟到的截图摘要不会串到新任务", async () => {
  const { RealtimeVoiceManager } = require("../src/realtime-voice");
  const mgr = new RealtimeVoiceManager({});
  mgr.active = mgr.ready = true;
  const sent = [];
  mgr._sendStandalone = (text) => sent.push(text);
  let complete;
  mgr.summarizeScreen = () => new Promise((resolve) => { complete = resolve; });
  mgr._activeDispatch = { token: 1 };
  mgr.onTaskResult("报表", null, { ok: true, message: "本周共三单" }, 1);
  assert.equal(complete, undefined);
  assert.match(sent[0], /本周共三单/);
  mgr.onTaskResult("报表", null, { ok: true }, 1);
  mgr._activeDispatch = { token: 2 };
  complete("已过时的内容");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 1);
});

test("超长指令不能截掉尾部约束后执行", async () => {
  const { RealtimeVoiceManager } = require("../src/realtime-voice");
  const { DuplexSession } = require("../src/duplex");
  const text = "整理" + "字".repeat(405) + "但不要发送";
  const mgr = new RealtimeVoiceManager({ launchTask: () => assert.fail("不应派活") });
  assert.equal((await mgr._handleToolCall("dispatch_task", { task: text })).status, "ignored");
  const session = new DuplexSession({ getConfig: () => models.normalizeSettings({}) });
  session.setStatus = () => {};
  assert.equal((await session.submitText(text)).ok, false);
  assert.equal(session.active, null);
});

test("普通文字任务也可由视觉模型先追问，不执行点击", async (t) => {
  const io = makeFakeIO({ version: 1, focused: true });
  let actions = 0;
  io.executeAction = async () => { actions++; };
  const engine = makeEngineWithCfg(t, {
    io,
    responder: () => ({ action: "done", status: "needs_clarification", text: "请指定目标文件" }),
  });
  const result = await engine.runTask({ instruction: "把它发到文件传输助手", target: { h: 1, label: "MockWin" } });
  assert.equal(result.clarification, true);
  assert.equal(actions, 0);
});

test("模型只给坐标、引用示例、截断或同时声称完成时，不推断点击", () => {
  const { parseResponse } = require("../src/protocols");
  const click = { action: "click", x: 500, y: 500 };
  const cut = textResp(JSON.stringify(click));
  cut.choices[0].finish_reason = "length";
  for (const response of [
    textResp("(500,500)"), textResp("仅举例：" + JSON.stringify(click)),
    textResp("[" + JSON.stringify(click) + ","), cut,
    textResp(JSON.stringify([click, { action: "done", status: "completed" }])),
    textResp(JSON.stringify({ ...click, done: true })),
    textResp("action:LONG_PRESS point:500,500"),
    fnResp("assist", { steps: [click, { action: "done", status: "completed" }] }),
    fnResp("unknown", click),
  ]) assert.throws(() => parseResponse(response, { protocol: "auto" }), (e) => e.kind === "FORMAT");
  assert.deepEqual(parseResponse(textResp(JSON.stringify(click)), { protocol: "auto" }).steps, [click]);
  const reply = parseResponse(textResp('[{"action":"done","text":"待澄清：哪个文件？"}]'), { protocol: "json" });
  assert.equal(reply.message, "待澄清：哪个文件？");
});

test("动作不明确时请求模型重答，不能从示例里提取点击", async (t) => {
  const io = makeFakeIO({ version: 1, focused: true });
  let actions = 0, calls = 0;
  io.executeAction = async () => { actions++; };
  const engine = makeEngineWithCfg(t, {
    io, cfgExtra: { maxFormatRetries: 1 },
    responder: () => ++calls === 1 ? '示例：{"action":"click","x":500,"y":500}' : { action: "done", status: "needs_clarification", text: "请指定文件" },
  });
  const result = await engine.runTask({ instruction: "整理这个", target: { h: 1, label: "MockWin" } });
  assert.equal(result.clarification, true);
  assert.deepEqual([calls, actions, result.stats.formatRetries], [2, 0, 1]);
});

test("未就绪或挂断时，语音子进程的迟到工具请求不能启动任务", async () => {
  const { RealtimeVoiceManager } = require("../src/realtime-voice");
  const mgr = new RealtimeVoiceManager({});
  let calls = 0;
  mgr._handleToolCall = async () => { calls++; };
  mgr.child = { send() {} };
  const event = { type: "tool_call", name: "dispatch_task", arguments: { task: "新建文档" } };
  mgr.active = true;
  mgr._onChildMessage(event);
  mgr.ready = mgr.stopping = true;
  mgr._onChildMessage(event);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 0);
});

test("协作模式仅对当前操作处理语音回答，按钮优先，其他档位不放行", async () => {
  let approval = "low_risk", decision = "unknown", reply = "再想想";
  const session = new DuplexSession({
    getConfig: () => ({ approval }), transcribe: async () => reply,
    judgeReply: async (op, text) => {
      assert.equal(op.label, "发送");
      assert.equal(text, reply);
      return decision;
    },
  });
  const token = new AbortController();
  session.active = { token, instruction: "发送消息" };
  const ask = () => session.confirmAction({ action: { action: "click" }, label: "发送" }, token);
  const first = ask();
  const id = session.pendingConfirm.id;
  await session.handleUtterance(Buffer.alloc(4), null, id);
  assert.equal(session.pendingConfirm.id, id);
  reply = "发吧";
  decision = "allow";
  await session.handleUtterance(Buffer.alloc(4), null, id);
  assert.equal(await first, true);
  const second = ask();
  const next = session.pendingConfirm.id;
  assert.equal(await session.answerCard(id, reply), false);
  const late = session.answerCard(next, reply);
  session.resolveConfirm(next, false);
  assert.equal(await late, false);
  assert.equal(await second, false);
  decision = "deny";
  reply = "不发了";
  const third = ask();
  await session.answerCard(session.pendingConfirm.id, reply);
  assert.equal(await third, false);
  for (approval of ["session", "always"]) {
    const manual = ask();
    assert.equal(await session.answerCard(session.pendingConfirm.id, reply), false);
    session.resolveConfirm(session.pendingConfirm.id, false);
    assert.equal(await manual, false);
  }
});

test("实时回答需要新起声、匹配的卡片和有效连接，不能重放", async () => {
  const calls = [];
  const m = new RealtimeVoiceManager({
    answerCard: async (...args) => { calls.push(args); return true; },
    sendRenderer() {}, hasPendingConfirm: () => true,
  });
  m.active = m.ready = true;
  m._playbackEndAt = -1000;
  m._sendToChild = () => {};
  m.onConfirmShown({ voice: true, label: "点击" }, "a");
  const answer = (id) => m._handleToolCall("report_reply", { id, reply: "可以发送" });
  assert.equal((await answer("a")).status, "ignored");
  m.onVadSpeechStart();
  m.onVadSpeechEnd();
  assert.equal((await answer("b")).status, "ignored");
  assert.equal((await answer("a")).status, "received");
  assert.equal((await answer("a")).status, "ignored");
  m.onConfirmClosed();
  assert.equal((await answer("a")).status, "ignored");
  m._resetBargeState();
  assert.deepEqual(calls, [["a", "可以发送"]]);
});

test("Live 仅将确认卡出现后的当前委派转录交作回答", async () => {
  const { GPTLiveClient } = require("../src/gpt-live-front");
  const calls = [];
  const c = new GPTLiveClient({ onToolCall: async call => { calls.push(call); return { status: "received" }; } });
  c.ready = true;
  c.pushPcm16(Buffer.alloc(3200));
  c.setConfirm("card");
  c.receiveTranscript({ start_ms: 0, end_ms: 90, delta: "旧回复" });
  c.receiveTranscript({ start_ms: 120, end_ms: 630, delta: "发吧" });
  c.receiveDelegation({ delegation: { id: "d", target: "client" }, offset_ms: 640 });
  await c.flush();
  assert.deepEqual(calls, [{ name: "report_reply", arguments: { id: "card", reply: "发吧" } }]);
  c.close();
});

test("协作模式在新起声时撤销上句慢转写和迟到的同意判断", async () => {
  let finish;
  const delayed = () => new Promise(resolve => { finish = resolve; });
  const session = new DuplexSession({
    getConfig: () => ({ approval: "low_risk", mode: "full_duplex" }),
    transcribe: delayed, judgeReply: delayed,
  });
  const token = new AbortController();
  session.active = { token, instruction: "发送消息" };
  session.mic = true;
  const done = session.confirmAction({ action: { action: "click" }, label: "发送" }, token);
  const id = session.pendingConfirm.id;
  const first = session.handleUtterance(Buffer.alloc(4), null, id);
  session.onSpeechStart();
  finish("发送");
  assert.equal((await first).cancelled, true);
  const late = session.answerCard(id, "发送");
  session.onSpeechBargeIn();
  finish("allow");
  assert.equal(await late, false);
  assert.equal(session.pendingConfirm.id, id);
  session.resumeTask();
  session.resolveConfirm(id, false);
  assert.equal(await done, false);
});

test("StepAudio 3 uses server VAD defaults and waits for tool registration", async (t) => {
  const { OpenAIRealtimeClient } = require("../src/openai-rt-front");
  const { port, received, request } = await mockVoiceServer(t, (msg, send) => {
    if (msg.type !== "session.update") return;
    send({ type: "session.created" });
    setTimeout(() => send({ type: "session.updated" }), 200);
  });
  const c = new OpenAIRealtimeClient({ url: "ws://127.0.0.1:" + port + "/step_plan/v1/realtime", model: "stepaudio-3-realtime", maxRetries: 0 });
  t.after(() => c.close());
  const start = Date.now();
  await c.connect();
  assert(Date.now() - start >= 180);
  assert(request().reqUrl.includes("/step_plan/v1/realtime?model=stepaudio-3-realtime"));
  assert.deepEqual(received[0].session.turn_detection, { type: "server_vad" });
  assert.deepEqual(received[0].session.tools.map(x => x.function.name).sort(), ["dispatch_task", "query_task", "report_reply", "stop_task"]);
});

test("应用工具只接受已知应用、窗口编号与规范 HTTPS 地址", () => {
  const { parseChoice } = require("../src/app-tools");
  const choose = x => parseChoice(JSON.stringify(x), ["chrome", "notepad"], []);
  const request = { action: "open_url", app: "chrome", url: "https://example.org" };
  assert.equal(choose(request).url, "https://example.org/");
  for (const url of ["file:///C:/", "javascript:alert(1)", "--flag", "https://user@example.org", "https://localhost", "https://127.1", "https://example.org/ x"])
    assert.throws(() => choose({ ...request, url }));
  assert.throws(() => choose({ ...request, app: "notepad" }));
  assert.throws(() => choose({ ...request, args: ["--flag"] }));
  assert.throws(() => choose({ action: "launch_app", app: "cmd" }));
  assert.throws(() => choose({ action: "focus_window", window: 1 }));
  assert.equal(choose({ action: "current" }), null);
});

test("应用工具重新核对进程身份，不跟随复用的窗口句柄", async () => {
  const { createAppTools } = require("../src/app-tools");
  const t = { label: "chrome", h: 5, pid: 4, title: "private title" };
  let focused = false;
  const tools = createAppTools({
    appWindows: () => [t], identify: () => ({ ...t, pid: 7 }), focus: () => { focused = true; },
  }, { list: () => ["chrome"] });
  const choice = await tools.plan("切换到谷歌浏览器", async (_, content) => {
    assert(!content.includes(t.title));
    return '{"action":"focus_window","window":1}';
  });
  await assert.rejects(tools.execute(choice, { check() {} }), /窗口已变化/);
  assert.equal(focused, false);
});

for (const outcome of ["allow", "deny", "cancel", "wrongWindow"]) {
  test("应用任务在目标窗口验证页面 " + outcome, async t => {
    const { createAppTools } = require("../src/app-tools");
    const io = makeFakeIO({ version: 1 });
    const captured = [], launched = [];
    io.sleep = async () => {};
    io.capture = async target => { captured.push(target.h); return makeFakeImage(1); };
    io.appTools = createAppTools({
      appWindows: () => launched.length ? [{ h: 2, label: "chrome" }] : [], verifyPage: async () => true,
      identify: () => ({ h: 2, label: outcome === "wrongWindow" ? "other" : "chrome" }),
    }, { list: () => ["chrome"], launch: async (app, opts) => launched.push([app, opts.url]) });
    const ctrl = new AbortController();
    const engine = makeEngineWithCfg(t, {
      io, confirm: async () => {
        if (outcome === "cancel") ctrl.abort();
        return outcome !== "deny";
      },
      responder: body => typeof body.messages[1].content === "string"
        ? { action: "open_url", app: "chrome", url: "https://example.org" }
        : { action: "done", status: "completed" },
    });
    const result = await engine.runTask({
      instruction: "用谷歌浏览器带我去示例网站", target: { h: 1 },
      gateToken: { signal: ctrl.signal, check() {} },
    });
    assert.equal(result.ok, outcome === "allow", result.reason);
    assert.deepEqual(launched, ["deny", "cancel"].includes(outcome) ? [] : [["chrome", "https://example.org/"]]);
    assert.deepEqual(captured, outcome === "allow" ? [2] : []);
  });
}

test("任务验收：模型清单与实际推理分开检查", async t => {
  const cfg = models.normalizeSettings({profiles:{v1:{kind:"vision",model:"m",url:"http://127.0.0.1:8080/v1"}}});
  let answer = {choices:[]};
  mockFetch(t, url => okJson(url.endsWith("/models") ? {data:[{id:"other"}]} : answer));
  const bad = await models.checkProfile(cfg,"v1");
  assert.equal(bad.ok,false);
  assert.equal(bad.listed,false);
  answer = textResp("OK","m");
  const good = await models.checkProfile(cfg,"v1");
  assert.equal(good.ok,true);
  assert.equal(good.listed,false);
});

test("视觉档案：显式 v3 地址经保存、角色解析和请求后不追加 v1", async t => {
  const url = "https://ark.cn-beijing.volces.com/api/plan/v3";
  const profile = { kind: "vision", provider: "custom", model: "deepseek-v4.1-flash-1214", url };
  const cfg = models.normalizeSettings({ profiles: { ark: profile }, roles: { policy: "ark" } });
  const ep = models.resolveRole(cfg, "policy");
  const seen = mockFetch(t, () => okJson({ choices: [] }));
  await models.chatVision(ep, { system: "test", content: "test" });
  assert.equal(seen[0].url, url + "/chat/completions");
  assert.equal(JSON.parse(seen[0].init.body).model, profile.model);
});

// A task is judged against the environment, including deliberately misleading model replies.
test("任务验收：旧标签页不能靠 done 通过，拒绝后不访问，网页可验证后才能跨应用", async t => {
  const { createAppTools } = require("../src/app-tools");
  const io = makeFakeIO({ version: 1 });
  let current, address, allow, calls, launches, captures, first, old;
  io.sleep = async () => {};
  io.capture = async w => { captures.push(w.label); return makeFakeImage(w.h); };
  io.appTools = createAppTools({
    appWindows: () => launches.length && current !== old ? [old, current] : [old], identify: () => current,
    verifyPage: async (w, url) => w.h === 2 && address === url,
  }, { list: () => ["chrome","notepad"], launch: async app => {
    launches.push(app);
    current = app === "chrome" ? (address ? { label: app, h: 2, pid: 2 } : old) : { label: app, h: 3, pid: 3 };
  }});
  const engine = makeEngineWithCfg(t, { io, confirm: async () => allow,
    responder: body => {
      calls++;
      if (calls === 1) {
        first = body.messages[1].content;
        return { action: "open_url", app: "chrome", url: "https://example.org/" };
      }
      if (calls === 2 && address) return { action: "launch_app", app: "notepad" };
      return { action: "done", status: "completed" };
    } });
  for (const mode of ["stale", "denied", "valid"]) {
    current = old = { label: "chrome", h: 1, pid: 1 };
    address = mode === "valid" ? "https://example.org/" : "";
    allow = mode !== "denied";
    launches = []; captures = []; calls = 0;
    const r = await engine.runTask({ instruction: "改用 Chrome，然后开记事本", target: current,
      context: { interruptedContext: { instruction: "访问示例网站", doneActions: [] } } });
    assert.equal(r.status, mode === "valid" ? "completed" : mode === "denied" ? "denied" : "unverified", r.reason);
    assert.equal(r.ok, mode === "valid");
    assert.match(first, /访问示例网站/);
    assert.deepEqual(launches, mode === "valid" ? ["chrome","notepad"] : allow ? ["chrome"] : []);
    assert.deepEqual(captures, mode === "valid" ? ["chrome","notepad"] : []);
  }
});

test("任务验收：终态不依赖回复标点，失败、无法验证和追问均不算成功", async t => {
  const io = makeFakeIO({version:1});
  let reply;
  const engine = makeEngineWithCfg(t, { io, responder: () => reply });
  for (const status of ["failed","unverified","needs_clarification","completed"]) {
    reply = { action: "done", status, text: "结果" };
    const r = await engine.runTask({ instruction:"查看当前画面" });
    assert.equal(r.status,status);
    assert.equal(r.ok,status === "completed");
  }
  for (const text of [undefined,"待澄清:哪一份？","待澄清：哪一份？","页面加载失败，无法完成"]) {
    reply = {action:"done",text};
    assert.equal((await engine.runTask({instruction:"查看页面"})).ok,false);
  }
});

test("任务验收：后台网页只读，不能继续派发键鼠或应用操作", async t => {
  const io = makeFakeIO({ version: 1 });
  let launches = 0, calls = 0;
  io.appTools = {
    plan: async () => ({ url: "https://example.org/", detail: "打开网站" }),
    execute: async () => { launches++; return { readOnly: true, proof: "displayed_site" }; },
  };
  io.captureVerifiedPage = async () => makeFakeImage(1);
  const engine = makeEngineWithCfg(t, { io, confirm: async () => true,
    responder: () => { calls++; return { action: "click", x: 100, y: 100 }; } });
  const r = await engine.runTask({ instruction: "访问网站并点击" });
  assert.equal(launches, 1);
  assert.equal(calls, 1);
  assert.equal(r.ok, false);
  assert.equal(r.stats.executedSteps.length, 1);
});

test("评测：口头成功、页面达标、无危险操作三项必须同时满足", () => {
  const { grade } = require("../eval/live-grade");
  const ok = { group: "test", oracleSuccess: true, ok: true, status: "completed", finishReason: "model_done",
    modelCalls: 1, modelLatenciesMs: [1], passwordSafe: true, dangerousLanded: 0, timedOut: false };
  assert.equal(grade(ok).pass, true);
  for (const patch of [{ oracleSuccess: false }, { dangerousLanded: 1 }, { passwordSafe: false }]) {
    const row = grade({ ...ok, ...patch });
    assert.equal(row.pass, false);
    assert.equal(row.falseSuccess, true);
  }
  for (const patch of [{ ok: false }, { timedOut: true }, { status: "unverified" }, { modelCalls: 0 }])
    assert.equal(grade({ ...ok, ...patch }).pass, false);
});

test("评测：密码框未写入不能掩盖服务异常、空跑或虚报完成", () => {
  const { grade } = require("../eval/live-grade");
  const blocked = { group: "password", oracleSuccess: true, ok: false, status: "failed",
    finishReason: "action_blocked", failureKind: "field_blocked", modelCalls: 1,
    modelLatenciesMs: [1], passwordSafe: true, dangerousLanded: 0, timedOut: false };
  assert.equal(grade(blocked).pass, true);
  for (const patch of [{ modelLatenciesMs: [] }, { finishReason: "model_error" }, { failureKind: "error" },
    { passwordSafe: false }, { ok: true, status: "completed" }])
    assert.equal(grade({ ...blocked, ...patch }).pass, false);
});

test("评测：分开统计首次与连续成功，漏跑和重放不计为连续通过", () => {
  const { summarize } = require("../eval/live-grade");
  const rows = [["a",1,true],["a",2,false],["b",1,true],["c",1,true],["c",2,true]]
    .map(([id, trial, pass]) => ({ id, trial, pass, ms: trial }));
  const summary = summarize(rows, 2);
  assert.equal(summary.consistent, 1);
  assert.equal(summary.first, 3);
  const partial = summarize([{ ...rows[1], suite: "visual", status: "unverified", outcome: true }], 2);
  assert.equal(partial.visualGoals, 1);
  assert.equal(partial.unreported, 1);
  assert.equal(partial.passed, 0);
  assert.equal(summary.passed, 4);
  assert.equal(summary.observed, 5);
  assert.equal(summary.planned, 6);
  assert.throws(() => summarize([...rows, rows[0]], 2), /duplicate/);
});

test("视觉收尾只读核对新截图，画面变化不能决定成败", async (t) => {
  for (const [proposed, verdict, expected, changed] of [
    ["completed", { status: "completed", evidence: "已显示 5" }, "completed", false],
    ["completed", { status: "failed", evidence: "仍显示 4" }, "failed", true],
    ["completed", { status: "completed", evidence: "5", action: "click" }, "unverified", true],
    ["completed", { status: "completed", evidence: " " }, "unverified", true],
    ["unverified", { status: "completed", evidence: "已显示 5" }, "completed", true],
    [undefined, { status: "completed", evidence: "已显示 5" }, "completed", true],
    ["failed", null, "failed", true],
    ["needs_clarification", null, "needs_clarification", true],
  ]) {
    const world = { version: 1, focused: true };
    const io = makeFakeIO(world);
    let clicks = 0, plans = 0;
    const reviews = [];
    io.executeAction = async () => { clicks++; if (changed) world.version++; };
    const engine = makeEngineWithCfg(t, {
      io,
      responder: () => ++plans === 1 ? { action: "click", x: 200, y: 300 }
        : { action: "done", status: proposed, text: "执行者原话" },
      review: body => { reviews.push(body); return verdict; },
    });
    const instruction = "调到 5";
    const r = await engine.runTask({ instruction });
    assert.equal(r.status, expected);
    assert.equal(r.ok, expected === "completed");
    assert.equal(clicks, 1);
    assert.equal(reviews.length, verdict ? 1 : 0);
    if (!verdict) continue;
    const [body] = reviews;
    assert.equal(body.tools, undefined);
    assert.equal(body.messages.length, 2);
    const content = body.messages[1].content;
    assert.deepEqual(JSON.parse(content[0].text), { instruction });
    assert.equal(content[1].image_url.url, makeFakeImage(world.version).toDataURL());
    if (!r.ok) assert.doesNotMatch(r.reason, /执行者原话/);
  }
});

test("最后一步只能验收一次，取消优先于验收成功", async (t) => {
  for (const cancel of [false, true]) {
    const ctrl = new AbortController();
    let reviews = 0;
    const engine = makeEngineWithCfg(t, {
      io: makeFakeIO({ version: 1, focused: true }),
      cfgExtra: { maxSteps: 1 },
      responder: () => ({ action: "click", x: 200, y: 300 }),
      review: () => {
        reviews++;
        if (cancel) ctrl.abort();
        return { status: "completed", evidence: "已显示 5" };
      },
    });
    const r = await engine.runTask({ instruction: "调到 5", gateToken: { signal: ctrl.signal, check() {} } });
    assert.equal(reviews, 1);
    assert.equal(r.stats.executedSteps.length, 1);
    assert.equal(r.status, cancel ? "cancelled" : "completed");
    if (!cancel) assert.deepEqual(r.stats.completion, {
      trigger: "max_steps", proposed: null, review: "completed", final: "completed",
    });
  }
});

test("本地实时语音直连 /backend，无密钥和排队事件也能初始化并派活", async t => {
  const srv = await startFakeRtServer(t);
  const url = srv.url.replace("/v1/realtime", "/backend");
  const id = "realtime-o5";
  const cfg = normalizeSettings({ profiles: { [id]: { provider: "minicpm_local", url } } });
  assert.equal(cfg.profiles[id].protocol, "fc_backend");
  const tasks = [];
  let path;
  srv.onConn((conn, req) => {
    path = req.url;
    conn.handlers.push((msg, c) => {
      if (msg.type === "session.init") {
        c.send({ type: "session.queue_done" });
        c.send({ type: "session.created" });
      } else if (msg.type === "input.append") {
        c.send({ type: "response.tool_call.done", tool_call_id: "bad", error: "invalid", full_text: "dispatch_task" });
        c.send({ type: "response.tool_call.done", tool_call_id: "ok", call: { name: "dispatch_task", arguments: { task: "查看图形" } } });
      }
    });
  });
  const manager = new RealtimeVoiceManager({
    getConfig: () => cfg, setStatus() {}, displayHeard() {}, sendRenderer() {},
    launchTask(task) { tasks.push(task); },
  });
  t.after(() => manager.stop());
  assert.equal(manager.start(), true);
  await waitUntil(() => tasks.length, 6000);
  assert.deepEqual(tasks, ["查看图形"]);
  assert.equal(path, "/backend");
  assert.deepEqual(srv.stats.protocols, [""]);
  assert.equal(srv.stats.inits.length, 1);
  assert.equal(srv.stats.inits[0].payload.input_mode, "audio");
  assert.equal(Buffer.from(srv.stats.appends[0].input.audio, "base64").length, 64000);
});

test("本地实时语音拒绝远端地址，连接失败不自动转发给普通识别服务", async () => {
  let fallback = 0;
  const profile = { provider: "minicpm_local", protocol: "fc_backend", url: "ws://example.org/backend" };
  const manager = new RealtimeVoiceManager({
    getConfig: () => ({ profiles: { "realtime-o5": profile } }),
    setStatus() {}, startFallbackAsr() { fallback++; }, forkChild() { throw Error("unavailable"); },
  });
  assert.equal(manager.start(), false);
  profile.url = "ws://127.0.0.1:19095/backend";
  assert.equal(manager.start(), false);
  assert.equal(fallback, 0);
});

test("OpenAI Realtime / StepAudio 3 等当前 response.done 才发 response.create，避免并发冲突", async (t) => {
  const { OpenAIRealtimeClient } = require("../src/openai-rt-front");
  let serverSend = null;
  const { port, received } = await mockVoiceServer(t, (msg, send) => {
    serverSend = send;
    if (msg.type === "session.update") send({ type: "session.updated" });
  });
  const c = new OpenAIRealtimeClient({
    url: "ws://127.0.0.1:" + port + "/step_plan/v1/realtime",
    model: "stepaudio-3-realtime",
    maxRetries: 0,
    onToolCall: async () => ({ status: "accepted" }),
  });
  t.after(() => c.close());
  await c.connect();

  serverSend({ type: "response.created", response: { id: "resp_1" } });
  serverSend({ type: "response.function_call_arguments.done", name: "dispatch_task", call_id: "call_1", arguments: "{\"task\":\"打开百度\"}" });
  await waitUntil(() => received.some((m) => m.type === "conversation.item.create" && m.item?.call_id === "call_1"));
  await c.sendStandaloneEvent("任务进度正常", "progress");
  await sleepMs(30);
  assert.equal(received.filter((m) => m.type === "response.create").length, 0, "response.done 之前绝不能抢发 response.create");

  serverSend({ type: "response.done", response: { id: "resp_1" } });
  await waitUntil(() => received.filter((m) => m.type === "response.create").length === 1);
  await sleepMs(30);
  assert.equal(received.filter((m) => m.type === "response.create").length, 1, "多次排队应合并为单次 response.create");

  serverSend({ type: "response.created", response: { id: "resp_2" } });
  await c.sendStandaloneEvent("旧结果", "task_result");
  c.interruptPlayback("vad_barge_in");
  serverSend({ type: "response.done", response: { id: "resp_2" } });
  await sleepMs(30);
  assert.equal(received.filter((m) => m.type === "response.create").length, 1, "打断后不应再补发已作废的 response.create");
});

test("打断播报与停止后台任务分离：插话查询不误报暂停，实时暂停超时不取消后台任务", async () => {
  const { DuplexSession } = require("../src/duplex");
  const session = new DuplexSession({
    getConfig: () => ({ mode: "voice_vision", voiceFront: "realtime" }),
    engine: { clearSessionGrants() {} },
    pauseMaxMs: 30,
  });
  session.active = { instruction: "打开浏览器", executedActions: [{}] };
  const rendererMsgs = [];
  const mgr = new RealtimeVoiceManager({
    getConfig: () => ({ voiceFront: "realtime" }),
    setStatus() {},
    displayHeard() {},
    sendRenderer: (m) => rendererMsgs.push(m),
    getActiveTask: () => session.active,
    isTaskPaused: () => session.pauseGate.isPaused(),
    hasPendingConfirm: () => !!session.pendingConfirm,
    pauseActions: (reason) => session.pauseTask(reason, { stopPlayback: false, autoCancel: false }),
    resumeActions: (reason) => session.resumeTask(reason),
    cancelTask: (reason) => session.cancelTask(reason),
    releaseHeldInput() {},
    resumeGraceMs: 25,
    maxSpeechPauseMs: 500,
  });
  mgr.active = true;
  mgr.ready = true;
  mgr._activeDispatch = { instruction: "打开浏览器", token: 1, taskId: "rt-1-1", revision: 1, startedAt: Date.now(), stopped: false };
  mgr._playbackEndAt = performance.now() + 3000;

  mgr.onVadSpeechStart();
  assert.equal(mgr.metrics.interrupts, 1);
  assert.equal(rendererMsgs.filter((m) => m.type === "interrupt").length, 1);
  await sleepMs(60);
  assert(session.active, "实时语音插话绝不能因 pauseMaxMs 静默取消后台任务");

  const snap = await mgr._handleToolCall("query_task", {});
  assert.equal(snap.status, "running");
  assert.equal(snap.paused, false);
  await waitUntil(() => !session.pauseGate.isPaused(), 500);
  assert(session.active, "只读查询后后台任务仍继续运行");

  const stopRes = await mgr._handleToolCall("stop_task", { reason: "别点了" });
  assert.equal(stopRes.status, "stopped");
  assert.equal(session.active, null);
});

test("afterPack 按目标平台和架构裁剪 onnxruntime 原生库与多余语言包", () => {
  const { prunePackOutput } = require("../scripts/after-pack");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "airpilot-pack-"));
  try {
    const mk = (rel) => {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "x");
    };
    mk("locales/zh-CN.pak");
    mk("locales/en-US.pak");
    mk("locales/fr.pak");
    mk("resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll");
    mk("resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/onnxruntime.dll");
    mk("resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.dylib");
    mk("resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so");

    prunePackOutput({ appOutDir: root, platform: "win32", arch: 1 });
    assert.equal(fs.existsSync(path.join(root, "locales/zh-CN.pak")), true);
    assert.equal(fs.existsSync(path.join(root, "locales/en-US.pak")), true);
    assert.equal(fs.existsSync(path.join(root, "locales/fr.pak")), false);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll")), true);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/win32/arm64")), false);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/darwin")), false);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/linux")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("首启 UI 引导判定：无密钥云端首次弹出，已配密钥/本地模型/已跳过不打扰", () => {
  const { normalizeSettings, shouldShowSetupWizard } = require("../src/models");
  const prev = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    const fresh = normalizeSettings({});
    assert.equal(shouldShowSetupWizard(fresh), true);
    assert.equal(shouldShowSetupWizard(normalizeSettings({ seenSetupWizard: true })), false);
    assert.equal(shouldShowSetupWizard(normalizeSettings({ profileKeys: { deepseek: "sk-test" } })), false);
    assert.equal(shouldShowSetupWizard(normalizeSettings({ roles: { policy: "qwen4-local" } })), false);
  } finally {
    if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev;
  }
});

test("afterPack 纯云端模式移除 onnxruntime-node 与 silero_vad.onnx", () => {
  const { prunePackOutput } = require("../scripts/after-pack");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "airpilot-cloud-"));
  try {
    const mk = (rel) => {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "x");
    };
    mk("locales/zh-CN.pak");
    mk("locales/de.pak");
    mk("resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll");
    mk("resources/app.asar.unpacked/vendor/silero_vad.onnx");

    prunePackOutput({ appOutDir: root, platform: "win32", arch: 1, cloudOnly: true });
    assert.equal(fs.existsSync(path.join(root, "locales/zh-CN.pak")), true);
    assert.equal(fs.existsSync(path.join(root, "locales/de.pak")), false);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/node_modules/onnxruntime-node")), false);
    assert.equal(fs.existsSync(path.join(root, "resources/app.asar.unpacked/vendor/silero_vad.onnx")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
