# 模型连接指南

[返回 AirPilot 首页](../README.md) · [多模式与模型配置](modes-and-models.md)

AirPilot 0.1.0 把模型配置拆成两层：「模型档案」描述一台推理服务怎么连、用什么模型 ID、走哪种输出协议与坐标空间；角色绑定决定语音转文字（`asr`）和看屏幕干活的视觉模型（`policy`）分别用哪份档案。出厂默认视觉模型绑定预置 `deepseek` 档案（`deepseek-flash`），语音识别绑定本地 `local-asr`，执行后的画面变化检测内置在引擎本机像素差分中，无需额外核验模型。日常可以在设置「模型」页改「语音识别」「视觉模型」两行下拉直接切换（例如直接选「云端 · DeepSeek」或「本地 · Qwen4」），也可以直接编辑 JSON 配置文件。档案名称、地址、密钥与连接测试收在每行右侧的「管理」二级页。

想先判断问题出在哪一层，可以直接在常驻输入框输入“往下滚动”回车（打字全程不依赖语音识别模型；本地规则在默认多步策略下的匹配与触发以当前配置为准）。语音版需要语音转文字服务，按画面找按钮还需要看屏幕的视觉模型。

## 配置文件加载优先级与 apiKeyEnv

模型配置支持「改 JSON 配置文件」与「界面设置页填写」两种方式，配置来源按以下三级优先级加载：

1. 外部配置文件：启动参数 `--config <path>`（或 `--config=<path>`），或环境变量 `AIRPILOT_CONFIG` 指定的 JSON 文件。两者同时给出时 `--config` 优先。
2. 用户配置文件：用户数据目录下的 `settings.json`（Windows 下为 `%APPDATA%\AirPilot\settings.json`）。界面点「保存」始终写回这个文件，所以手改 `settings.json` 与界面保存互通。用外部 `--config` 启动时，界面保存依然写入用户 `settings.json`，不带 `--config` 重启后即读取它。
3. 随包默认模板：首次启动且用户目录尚无 `settings.json` 时，自动从根目录（打包后随 asar 分发）的 [`config.example.json`](../config.example.json) 读取默认档案并初始化到 `settings.json`。

手改 JSON 配置文件后重启应用生效。`config.example.json` 的核心内容如下（内置还包含 `local-vision`、`kimi`、`realtime-o5` 等预置档案，老配置会自动补齐缺失的预置档案）：

```json
{
  "roles": {
    "asr": "local-asr",
    "policy": "deepseek"
  },
  "profiles": {
    "deepseek": {
      "label": "DeepSeek 云端",
      "kind": "vision",
      "url": "https://api.deepseek.com/v1",
      "model": "deepseek-flash",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "protocol": "assist",
      "coordinateSpace": "unit",
      "timeoutMs": 90000,
      "maxTokens": 4096
    },
    "qwen4-local": {
      "label": "本地 Qwen4（llama.cpp）",
      "kind": "vision",
      "url": "http://127.0.0.1:8080/v1",
      "model": "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL",
      "protocol": "assist"
    },
    "local-asr": {
      "label": "本地语音识别",
      "kind": "asr",
      "url": "http://127.0.0.1:8090/v1",
      "model": "Qwen3-ASR-1.7B"
    }
  }
}
```

密钥规则：

- 档案配置了 `apiKeyEnv`（如 `"DEEPSEEK_API_KEY"`）且该档案没有加密保存的密钥时，应用自动读取 `process.env[apiKeyEnv]` 作为 API Key。
- 环境变量密钥只在运行时驻留内存，绝不会明文写进 `profileKeys` 或回写到 `settings.json`。`settings.json` 里只会保存 `apiKeyEnv` 这个变量名字段。
- 若同一档案既在界面保存了加密密钥（`encryptedProfileKeys`），又设置了 `apiKeyEnv`，优先使用界面保存的密钥。勾选「清除已存密钥」保存后即可回到环境变量密钥。

## 使用 DeepSeek 看屏幕（默认）

1. 默认 `roles.policy` 已指向 `deepseek` 档案：地址 `https://api.deepseek.com/v1`，模型 `deepseek-flash`（DeepSeek 官方多模态视觉模型），协议 `assist`。设置环境变量 `DEEPSEEK_API_KEY` 后启动应用即可直接调用，无需在界面粘贴密钥。
2. 如果不想设环境变量，打开「设置 → 模型 → 视觉模型右侧管理」，选中「DeepSeek 云端」，在密钥框填入 DeepSeek 开放平台 API Key，返回后点「保存」。保存后密钥经 `safeStorage` 加密写入 `settings.json` 的 `encryptedProfileKeys`。
3. 「视觉模型」下拉保持指向「云端 · DeepSeek」即可。若既无加密密钥又未设置 `DEEPSEEK_API_KEY`，「视觉模型」下方会显示红字「请填写 API 密钥」。
4. 点「测试连接」会请求 `GET /models` 检查端点连通性（不上传截图），返回上级点「保存」后即可试说“点击右上角的搜索框”。

## 如何切换为 Qwen4 模型

预置档案 `qwen4-local` 已随应用内置（默认对接本地 `llama.cpp`：`http://127.0.0.1:8080/v1`，模型 `unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL`，`assist` 协议）。以下三种接入方式任选其一，改完 JSON 后重启应用生效；用界面切换则无需重启保存后生效。

### 1. 本地 llama.cpp（默认推荐）

运行 llama.cpp 服务端加载 Qwen4 GGUF（也可直接用文末的 `npm run models -- start vlm-qwen4` 后台托管）：

```bash
llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --port 8080
```

服务默认监听 `http://127.0.0.1:8080/v1`，与预置档案 `qwen4-local` 地址一致：

- 界面切换：在「设置 → 模型」的「视觉模型」下拉中直接选择「本地 · Qwen4（llama.cpp）」（`qwen4-local`），点击保存即可。本地接口默认无需 API Key。
- 配置文件切换：直接把 `roles.policy` 改为 `"qwen4-local"` 即可（若服务端 `/v1/models` 返回的模型 ID 不同，将 `profiles["qwen4-local"].model` 改为实际返回 ID）。

### 2. 本地 Ollama

在终端启动本地 Qwen4：

```bash
ollama run qwen4:35b-a3b
# RTX Spark 等大统一内存主机可改用 NVFP4 版本：
ollama run qwen4:35b-a3b-nvfp4
```

Ollama 默认监听 `http://127.0.0.1:11434/v1`（注意与 `llama.cpp` 的 `8080` 端口不同）：

- 界面切换：打开「设置 → 模型 → 管理」，选中 `qwen4-local`（或新建档案），将地址改为 `http://127.0.0.1:11434/v1`、模型填 `qwen4:35b-a3b`（或 `qwen4:35b-a3b-nvfp4`），返回后在「视觉模型」下拉选择该档案并保存。
- 配置文件切换：将对应视觉档案的 `url` 改为 `"http://127.0.0.1:11434/v1"`、`model` 改为所用标签名，并将 `roles.policy` 指向该档案 ID。

### 3. 云端 DashScope（阿里云百炼）

DashScope 提供 OpenAI 兼容接口，适合不方便在本地跑大参数模型的场景。在配置文件（`settings.json` 或 `--config` 文件）中加入档案并绑定角色：

```json
{
  "profiles": {
    "qwen4-cloud": {
      "label": "Qwen4 DashScope",
      "kind": "vision",
      "url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "model": "qwen4:35b-a3b",
      "apiKeyEnv": "DASHSCOPE_API_KEY",
      "protocol": "assist"
    }
  },
  "roles": {
    "policy": "qwen4-cloud"
  }
}
```

- 国内站 OpenAI 兼容地址：`https://dashscope.aliyuncs.com/compatible-mode/v1`
- 国际站 OpenAI 兼容地址：`https://dashscope-intl.aliyuncs.com/compatible-mode/v1`
- 设置环境变量 `DASHSCOPE_API_KEY`（或在界面密钥框填写后加密保存），`model` 填写你账号在 DashScope 控制台已开通的具体模型 ID。保存后也可在界面「视觉模型」下拉中直接切换这份档案。

### 火山方舟 Agent Plan

在「设置 → 模型 → 管理」新建视觉档案，服务选「自定义服务（OpenAI 兼容）」，填写套餐专用密钥。地址填 `https://ark.cn-beijing.volces.com/api/plan/v3`，模型填 `deepseek-v4.1-flash-1214`，在「高级参数」里选「标准工具调用」（`assist`）和「千分坐标」（`unit`）。地址末尾保留 `v3`。请核对[套餐接入说明](https://docs.volcengine.com/docs/ark/agent-plan-personal-other-tools)，避免误填按量计费地址。

选为视觉模型并保存后，指令和目标窗口截图会发送到火山方舟。实时语音仍使用原来的独立档案。

## 使用 Kimi 看屏幕（可选）

1. 在「视觉模型」（即主策略 `policy`）下拉选择 Kimi 档案（`kimi`），或点右侧「管理」在档案列表选中「Kimi 云端」：地址固定 `https://api.moonshot.cn/v1`，输出格式默认标准工具调用（`assist`）。
2. 输入开放平台账号已开通的多模态模型 ID（例如 `kimi-k3.2-flash`）和 API 密钥。模型需要支持图像输入和工具调用。已有密钥时留空即可沿用（输入框提示「已保存」）。请勿填写聊天网页的 Cookie 或编程客户端的登录令牌。
3. 若选择 Kimi 档案但未填密钥（且未给该档案配置可用的 `apiKeyEnv` 环境变量），该行下方会显示红字「请填写 API 密钥」。
4. 点档案页的「测试连接」。测试不会自动保存。
5. 返回上级后点「保存」。想切回 DeepSeek 或本地模型，把「视觉模型」下拉改回对应档案并保存即可，不需要删除 Kimi 档案。「管理」二级页里的「清除已存密钥」勾选后点保存会清除全部档案已保存的密钥。

使用 Kimi 时，视觉请求会将当前目标窗口截图和指令文本发送到 `https://api.moonshot.cn/v1`。截图在显示点击确认之前发送。请根据自己的账号核对使用额度和计费方式。

## 搭配实时语音前台：面壁 o5 / Qwen-Omni / StepAudio / OpenAI Realtime / GPT-Live（可选）

![实时语音配置演示](../assets/demos/quickstart-realtime-voice.gif)

如果你想让语音交互多一层自然的口头承接和结果播报，可以在视觉模型（自定义、DeepSeek 或本地 Qwen4）的基础上开启 **实时语音前台**。AirPilot 支持以下实时语音服务：

- **MiniCPM-o 5.5 本地**（`minicpm_local`）：先启动 llama.cpp-omni 的全双工服务并启用工具调用（`fc_mode`）。选择本地服务，填写 `ws://127.0.0.1:19095/backend`，端口按实际部署修改。模型由服务端加载，无需密钥。连接其他设备时请使用可信的本机端口转发。
- **面壁 MiniCPM-o 5.5 云端**（`modelbest`）：默认端点 `wss://api.modelbest.cn/v1/realtime`，模型 `minicpm-o5-realtime`。
- **阿里云 Qwen-Omni Realtime**（`qwen_realtime`，走 OpenAI Realtime 兼容协议）：端点 `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`（或控制台分配的区域地址），模型 `qwen3.8-omni-flash-realtime`，填写百炼 DashScope API Key。
- **阶跃 StepAudio 3 Realtime**（`stepfun_realtime`，走 OpenAI Realtime 兼容协议）：端点 `wss://api.stepfun.com/v1/realtime`（Step Plan 套餐走 `wss://api.stepfun.com/step_plan/v1/realtime`），模型 `stepaudio-3-realtime`，填写阶跃星辰 API Key。
- **OpenAI GPT-Live-1.2**（`gpt_live`）：使用 [Live WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets) 地址 `wss://api.openai.com/v1/live/sessions`，模型 `gpt-live-1.2`。请填写 OpenAI API Key。通过[客户端委派](https://developers.openai.com/api/docs/guides/live-delegation)将语音请求交给 AirPilot，沿用当前视觉模型看屏和执行，不必另配委派模型。语音及任务反馈会发送至 OpenAI，Live 不接收桌面视频。可以直接说“我想看看昨天那份报表”，无需使用固定操作词。委派后，视觉模型会结合当前画面判断意图。目标不清时可先追问。协作模式下，可在核对确认卡后口头回答或使用按钮。
- **自定义 OpenAI Realtime**（`openai_realtime`）：支持 OpenAI 官方 `wss://api.openai.com/v1/realtime`（如 `gpt-4o-realtime-preview`）以及任意兼容 OpenAI Realtime 事件协议的第三方或本机 `ws://127.0.0.1` 网关（本机回环地址密钥可留空）。

后台看屏干活的模型不用换，仍是「视觉模型」里当前绑定的档案。

1. 确认你选用的实时语音平台账号已开通对应实时模型权限（面壁 `minicpm-o5-realtime`、阿里云百炼 `qwen3.8-omni-flash-realtime`、阶跃星辰 `stepaudio-3-realtime` 或 OpenAI Realtime / GPT-Live），并在控制台创建 API 密钥（本机回环 `ws://127.0.0.1` 网关可不填密钥）。
2. 先按前文配好「视觉模型」的密钥与连通性，否则前台把活派下去后后台没有可用的看屏模型。
3. 打开「设置 → 模型 → 语音方式」，把下拉从「语音识别」改为「实时语音对话」，在下方「实时服务」选择目标厂商（本地面壁服务仅需设置地址，云端面壁使用固定地址和模型），填入「实时语音密钥」（或通过 `apiKeyEnv` 如 `AIRPILOT_REALTIME_API_KEY` 注入环境变量）后点「保存」。同一服务留空会沿用已保存的密钥。更换服务、地址或档案类型后请重新填写对应密钥，旧密钥和原有环境变量绑定不会自动带到新服务；界面保存的密钥由 Windows 系统安全存储加密写入本机配置，不会明文落盘。
4. 「语音回复与播报」默认勾选。不想让它出声时取消勾选并保存即可进入静音纯控制模式，不需要换密钥或换模型。
5. 回到主条点一下麦克风（按钮变成蓝色停止态）即开始实时对话；再点一下、按 Esc 或在设置里切回「语音识别」都会断开实时连接并释放名额。

实时语音连接仅允许加密 `wss://` 或本机回环 `ws://127.0.0.1` / `localhost` / `[::1]`，拒绝远端明文 `ws://`。保存设置或点「测试连接」不会自动替你开通平台权限；若遇到 HTTP 401/403，先检查密钥与所选服务地址是否匹配以及账号是否已开通对应模型。遇到 HTTP 429 说明并发名额正忙，GPT-Live 连接失败时直接回落普通语音识别，本地 MiniCPM 断开时停止通话，其余服务退避重试后仍失败时回落普通语音识别。

## 一、准备本地服务

你需要能够接收 HTTP 请求的推理服务。仅下载模型文件、安装聊天客户端或拥有网页版账号都不足以提供接口。向服务维护者获取三个信息：API 基础地址、部署后的模型 ID、是否需要 Bearer 密钥。

| 档案设置项 | 本地示例 | 怎么确定 |
|---|---|---|
| 语音服务地址 | `http://127.0.0.1:8090/v1` | 应提供 `POST /v1/audio/transcriptions` |
| 语音识别模型 | `Qwen3-ASR-1.7B` | 填写语音服务接受的模型标识，需支持中文 |
| 视觉服务地址 | `http://127.0.0.1:8080/v1` | 应提供 `POST /v1/chat/completions` |
| 视觉执行模型 | `Qwen3-VL-2B-Instruct` | 使用该服务实际返回的模型 ID。示例名称不一定适用于你的部署 |
| 协议 `protocol` | `assist` 或 `json` | 见下方协议说明 |
| 坐标空间 | `unit` | 0 至 1000 千分相对坐标，最通用 |

上表端口仅为示例。AirPilot 不启动模型服务器。`127.0.0.1` 指运行客户端的这台电脑。如果在另一台电脑推理，使用可访问的 HTTPS 地址，或通过本地端口转发访问。不要在界面直接填写远端明文 HTTP、包含密钥的 URL 或网页登录页（只允许 HTTPS 或 `127.0.0.1` / `localhost` / `[::1]` 的 HTTP）。

### 协议怎么选

- `assist`：要求服务支持 OpenAI 工具调用并严格返回一次名为 `assist` 的工具调用。适合 Kimi、本地 llama.cpp 上的 Qwen3-VL 等已验证工具调用的服务。
- `computer_use`：提供 `computer_use` 工具，解析时兼容单次或多次工具调用以及 JSON 文本。
- `json`：请求不带工具定义，只要求模型在文本里输出 JSON 动作，解析器兼容完整代码块和 `<tool_call>` 包装。点击必须明确返回动作和坐标，仅返回坐标、混合动作与完成信号或回复被截断时，按格式错误处理。适合 GUI-Owl 1.5 等原生输出文本动作的 GUI 模型，或微调蒸馏后的学生模型。
- `auto`：请求带 `assist` 工具，但解析时依次尝试工具调用、`<tool_call>`、JSON、GELab 格式，适合不确定服务格式的初次接入。
- `gelab`：解析 `action: CLICK point: (x,y)` 等文本格式。

坐标空间 `unit`（0 至 1000 整数）、`norm`（0 至 1 小数）、`pixel`（按截图宽高像素）会在解析后统一换算为 0 至 999 千分坐标，超出 `unit` 0 至 1000 范围会直接判为越权拦截。完整规则见[多模式与模型配置](modes-and-models.md)。

## 二、配置和检查

1. 在主条点齿轮。打开设置时会结束监听，底部常驻主条暂时收起。
2. 在「模型」页点要配置的档案所在行的「管理」，进入档案二级页选择或新建档案。建议把基础地址写到 `/v1` 为止，应用会补全 `/v1` 和端点，不用把模型名称填到地址栏。地址不能包含查询参数、用户名、密码或片段，请求不跟随重定向。
3. 超时范围 3000 至 180000 毫秒（在「高级参数」折叠区修改）：自定义档案默认 30 秒，内置 DeepSeek 与 Kimi 档案默认 90 秒（预置 `qwen4-local` 默认 60 秒）。`maxTokens` 范围 16 至 65536，本地自定义档案默认 512，DeepSeek 与 Kimi 默认 4096。
4. 点击「测试连接」验证端点。此操作不自动保存。服务可能对静音报错或不提供模型列表，这两种情况都要进一步用真实指令核对。
5. 返回设置首页，用「语音识别」「视觉模型」两行下拉指向目标档案，点击「保存」。原地址不变时密钥输入框留空会保留原密钥；更换地址后需重新核对密钥。
6. 在「通用」页选择「麦克风」设备，确认「识别字幕」处于开启状态。该选项默认开启。说完一句话，通常在短暂停顿及转写完成后显示原文约 16 秒，可点 × 提前隐藏。关闭显示只影响字幕，操作确认仍会显示必要内容。更多操作说明在设置右上角的「?」按钮里。

### 如何找视觉模型 ID

如果本地服务不需要密钥，可在 PowerShell 查看它列出的模型。替换为实际端口。

```powershell
(Invoke-RestMethod -Uri 'http://127.0.0.1:8080/v1/models').data |
    Select-Object -ExpandProperty id
```

使用完整的 id，包括大小写。有些服务返回部署别名或完整模型文件路径。只有服务返回这种格式时才照填。语音服务与视觉服务通常有各自的标识。

## 三、分层验收

| 顺序 | 操作 | 判断 |
|---|---|---|
| 1 | 在公开文章窗口使用键盘按钮输入“往下滚动” | 验证本机目标、滚动和权限 |
| 2 | 对同一窗口说“往下滚动” | 核对字幕是否准确，再看页面是否滚动 |
| 3 | 在普通编辑器里说“输入测试文字” | 检查确认卡里的应用名和输入内容，拒绝时不应出现文字 |
| 4 | 对没有敏感内容的窗口说“点击搜索框” | 看到正确的红圈才说明本次图片和动作提议链路可用，可先拒绝 |
| 5 | 默认 `react` 多步闭环下，给一条两步以内的无风险指令 | 确认多步历史、画面变化核验和最大步数停止正常工作 |

## 四、服务端兼容要求

语音端接收 multipart 表单，包含 `file`、`model` 和 `language=zh`。文件为单声道 PCM16 WAV，采样率 16 kHz。成功结果应类似 `{"text":"往下滚动。"}`。

视觉端需要接收消息中的 `image_url` 数据 URI 并返回非流式 JSON：

- 使用 `assist` 协议时，服务必须支持 `tools` 工具调用，回复包含恰好一个 `assist` 工具调用且 `finish_reason` 不为 `length`，`arguments` 是 JSON 字符串，解码后形如 `{"steps":[{"action":"click","x":420,"y":315}]}`。一次输出多个工具调用会被判为格式错误。
- 使用 `json` 协议时，服务不需要支持工具调用，只需在 `message.content` 返回 JSON 文本（如 `{"action":"click","x":420,"y":315}` 或 `{"action":"done"}`）。坐标默认按所选坐标空间解释。
- 任何协议下，回车 `enter`、退格 `backspace`、删除 `delete`、`escape` 等 25 个白名单按键均可正常解析，并按所选确认策略走确认卡；非白名单按键（如 `alt+f4`）、中键点击、带换行的文本写入和越界坐标仍会被本地安全层拦截或要求重问，不会直接执行。

## 五、故障排查

| 现象 | 优先检查 |
|---|---|
| HTTP 401 或 403 | 密钥属于哪一份档案、是否有模型权限、更改地址后是否重新填写 |
| HTTP 404 | 服务根地址与端点是否匹配，是否误用了聊天网页或其他 API 协议 |
| 服务超时或无法连接 | 服务是否已运行、本地端口转发是否还在、TLS 证书是否可信。超时在档案的 `timeoutMs` 中调整（最长 180 秒） |
| 未列出此模型 | 对照服务返回的 `data[].id`。未提供模型列表时，单独用真实指令查验 |
| 字幕识别错误 | 确认麦克风、环境噪声、中文支持和发音。可将短句分开说或用键盘指令 |
| 只能滚动，找不到按钮 | 核对 `policy` 档案协议是否匹配模型输出习惯。工具调用不稳定的模型改用 `json` 协议再试 |
| 多步任务报「无法解析模型回复格式」 | 当前模型指令遵循不足或协议选错，优先换协议，或把 `policy` 换成更强的模型 |
| 窗口或焦点变化 | 回到目标软件、点击编辑区域、移开遮挡后重新说。不要在输入已经发生但状态未知时盲目重试 |

分享错误信息前，请移除密钥、内部服务地址、窗口标题和个人内容。详见[数据流与权限边界](privacy.md)。


## 本地模型一键后台托管脚本（统一 llama.cpp）

本地模型推理统一收敛到 **`llama.cpp`（`llama-server`）** 单一框架，Windows / macOS / Linux 只需安装一个运行环境即可同时跑本地 ASR（Qwen3-ASR）、本地视觉模型（Qwen4）与本地全模态模型（MiniCPM-o 4.5）。使用仓内自带的跨平台管理脚本 [scripts/local-models/manage.js](../scripts/local-models/manage.js) 与配方表 [scripts/local-models/recipes.json](../scripts/local-models/recipes.json)：

```powershell
# 1. 检测本机 llama-server 与可用内存
npm run models -- doctor

# 2. 查看内置 llama.cpp 配方（asr-qwen3 / vlm-qwen4 / omni-minicpm-o4 / omni-qwen3）
npm run models -- list

# 3. 后台启动本地视觉、语音或全模态服务并等待健康检查就绪
npm run models -- start vlm-qwen4
npm run models -- start asr-qwen3
npm run models -- start omni-minicpm-o4
npm run models -- start omni-qwen3

# 或直接用 llama-server 前台启动开源全模态模型（无需 Node.js）
llama-server -hf openbmb/MiniCPM-o-4_5-gguf:Q4_K_M --port 8081
llama-server -hf ggml-org/Qwen3-Omni-30B-A3B-Instruct-GGUF:Q4_K_M --port 8082

# 4. 查看运行状态、日志或一键停止
npm run models -- status
npm run models -- logs vlm-qwen4
npm run models -- stop all
```
