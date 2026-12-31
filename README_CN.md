<div align="center">
  <img src="assets/airpilot.png" width="96" alt="AirPilot Logo" />
  <h1>AirPilot</h1>
  <p><strong>OpenAI Skydive 的 Windows 原生开源平替。开口即执行，中途随时打断，直接用嘴驱动 Claude Code、Codex 与任意桌面软件。</strong></p>

  <p>
    <a href="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml"><img src="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest"><img src="https://img.shields.io/badge/Release-v0.1.0-2563EB.svg" alt="Release: v0.1.0" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11%20主力支持-0078D6.svg" alt="Platform: Windows 10/11 主力支持" />
    <img src="https://img.shields.io/badge/macOS%20%26%20Linux-Preview-6E7781.svg" alt="macOS and Linux: Preview" />
  </p>

  <p>
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest/download/AirPilot-0.1.0-win-x64.exe"><img src="https://img.shields.io/badge/下载-Windows%20安装包%20(.exe)-0078D6?style=for-the-badge&amp;logo=windows11&amp;logoColor=white" alt="下载 AirPilot Windows 安装包" /></a>
  </p>

  <p>
    <a href="#让你的-ai-助手一键安装配置">让 AI 帮你装</a> ·
    <a href="#快速开始">一行命令安装</a> ·
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest">全部安装包</a> ·
    <a href="docs/model-setup.md">模型配置指南</a> ·
    <a href="https://github.com/li-xiu-qi/AirPilot/discussions">Discussions 交流区</a>
  </p>

  <p>
    <a href="README.md">English</a> | <strong>简体中文</strong>
  </p>
</div>

---

闭源订阅制桌面智能体（如 OpenAI Skydive）绑定月费与固定云端模型，而市面上大多数开源平替主打 macOS、Windows 仅作预览。**AirPilot 专注 Windows 10/11 原生体验**：一个轻量悬浮条，让你开口操控电脑、中途随时打断改口，还能直接用嘴指挥 Claude Code、Codex 与任意桌面应用。**外部云端 API 与本地模型双轨兼容，并支持自由混搭**：普通笔记本接 DeepSeek、Kimi、Qwen、阶跃、OpenAI 即可零门槛上手，有算力或重隐私时切到 `llama.cpp` / Ollama 全本地运行，零月费、不被任何厂商绑死。

## 实测演示

以下 7 组实测均在 Windows 桌面由 AirPilot 语音悬浮条真实录屏完成。

<p align="center">
  <img src="assets/demos/case1-interactive-hut.gif" width="800" alt="互动画小屋实测：语音画小屋中途插话改成小河并添加太阳" />
</p>
<p align="center">
  <strong>主打实测：互动画小屋（全双工语音实时打断与续改）</strong><br/>
  语音在桌面画红顶小屋，画到一半直接插话「等一下，改成一条小河」「右上角再加个太阳」，无需重来即时续改。
</p>

| 梵高星空（透明覆盖层创作与追问） | 文件夹整理（24 个真实文件分类） | 2048 游戏操作（视觉读屏与决策） |
| :---: | :---: | :---: |
| ![梵高星空](assets/demos/case2-starry-night.gif) | ![文件夹整理](assets/demos/case3-folder-organize.gif) | ![2048 游戏操作](assets/demos/case4-2048-game.gif) |
| 在鼠标穿透的透明覆盖层上逐笔画出梵高风格星空，画完追问「在左边添一棵柏树」完成增量编辑。 | 在 Windows 资源管理器中将 24 个混合文件（PDF、表格、Word、PPT、图片）逐个拖入 5 个分类目录，最后语音「打开图片文件夹」验收。 | 实时读取 2048 棋盘状态，连续执行向左、向下、向右三步完成方块合并。 |

| 驱动 Claude Code（动态鹈鹕骑车动画） | 驱动 Claude Code + Calc（原生表格分析与图表） | 驱动 Codex `imagegen`（生成 RTX Spark 海报） |
| :---: | :---: | :---: |
| ![大嘴鹈鹕骑自行车动画](assets/demos/case5-pelican-claudecode.gif) | ![原生表格数据分析与图表](assets/demos/case6-excel-calc-claudecode.gif) | ![Codex 生成 RTX Spark 海报](assets/demos/case7-codex-rtxspark.gif) |
| 语音指令驱动左侧 Claude Code 编写大嘴鹈鹕骑自行车 HTML 动画，跨应用自动跟进 Edge 浏览器弹出验收并语音播报。 | 右侧预置销售明细表，语音驱动左侧 Claude Code 读表生成含公式与 3 张原生图表的汇总报表，自动跟进 LibreOffice Calc 验收。 | 语音驱动左侧 Codex 调用 `imagegen` 生成 RTX Spark 能力海报并自动在 Edge 打开验收，全程全双工语音协同。 |

## 为什么选 AirPilot

- **随时插话改口，不用杀掉重来**：内置本地语音起声检测，任务跑到一半你随时开口打断，动作立即冻结且保留上下文；说「改成小河」直接接着改，说「停止」或按 `Esc` 立刻刹停。
- **把语音变成 Claude Code / Codex 与桌面软件的控制器**：不只点按钮、理文件，还能动嘴给左侧终端派活，等浏览器或表格弹出成果后自动跟进到新窗口看屏验收并语音汇报。
- **外部 API + 本地模型双轨兼容，支持自由混搭**：MIT 开源，无月度席位费与平台配额。**无显卡也能轻装上手**：视觉可接 DeepSeek、Kimi、Qwen、阶跃、OpenAI 等任意 OpenAI 兼容外部 API，按量计费；**有算力或重隐私可切全本地**：通过 `llama.cpp` / Ollama 运行本地视觉与本地语音识别，画面与音频不出本机、零边际成本；**视觉与语音完全解耦**，可自由组合「本地 VAD + 云端视觉 + 实时语音（MiniCPM-o 5.5 / Qwen-Omni / StepAudio 3 / GPT-Live-1.2 / OpenAI Realtime）」或「本地视觉 + 云端语音」，按预算、硬件与隐私需求随时切换。
- **透明覆盖层画指引，不抢焦点**：直接在屏幕透明层平滑画图与圈选，鼠标穿透不改动下方应用，默认开启防截图避免污染模型视野。
- **看得见的安全护栏，碰键鼠立刻让权**：低风险点击直执，输入文字、拖拽与删除/发送/付款等敏感操作先弹卡确认，所有档位拦截密码框写入；你物理碰一下鼠标或键盘立即交还控制权（细则见 [docs/privacy.md](docs/privacy.md) 与 [docs/modes-and-models.md](docs/modes-and-models.md)）。

### AirPilot 与闭源桌面 Agent 的结构对比

| 维度 | AirPilot | 闭源云端桌面 Agent（如 Skydive） |
| :--- | :--- | :--- |
| **平台定位** | **Windows 10/11 原生主力**（兼容 x64 与 ARM64）；macOS / Linux 预览 | 闭源 SaaS 或主打 macOS 的开源平替，Windows 多为预览 |
| **协议与费用** | MIT 开源，无席位订阅费；自带 Key 或本地模型零边际成本 | 闭源商业软件，绑定月付订阅与平台配额 |
| **外部 API 与本地模型** | 双轨兼容且支持混搭：无显卡接任意 OpenAI 兼容外部 API，重隐私/省成本接 `llama.cpp` / Ollama 全本地，视觉与语音独立切换 | 仅限厂商固定的云端模型，无法接入本地模型或自由混搭 |
| **中途语音打断** | 内置本地 Silero VAD，操作中途随时插话冻结并带上下文改道 | 依赖云端链路与平台实现 |
| **驱动终端 Agent** | 原生支持语音驱动 Claude Code、Codex 并自动跨窗口视觉验收 | 未针对本地 CLI Agent 协同优化 |
| **数据与隐私控制** | VAD 纯本地运行，支持全本地闭环，密码框默认拦截 | 默认云端优先链路 |

## 让你的 AI 助手一键安装配置

如果你平时使用 **Claude Code**、**Codex**、**Cursor** 或 **Antigravity**，直接把下面这句话发给它：

```text
请阅读 https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/skills/airpilot-setup/SKILL.md，按里面的步骤帮我安装并配置 AirPilot。
```

1. 自动下载并校验最新安装包
2. 询问你想接入哪家外部 API 或本地 `llama.cpp` / Ollama 模型
3. 通过环境变量安全写入配置（不在配置文件里落明文密钥）

## 快速开始

### 环境要求

- Windows 10 或 11（x64 / ARM64）
- Node.js 22+ 与 npm（仅从源码运行或使用 `npm run models` 后台管理脚本时需要；直接安装 Release 安装包无需安装）
- 麦克风（仅打字派活时可不需要）

### 1. 一行命令安装

**Windows（PowerShell 一行自动拉取最新 Release、校验 SHA-256、创建快捷方式，并可选引导配置模型与 API Key）**：

```powershell
irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 | iex
```

<p align="center">
  <img src="assets/demos/quickstart-install.gif" width="760" alt="AirPilot Windows 一键安装与启动冒烟验证演示" />
</p>
<p align="center">
  <sub>Windows 真机实录：一行命令安装 → SHA-256 校验通过 → 弹出悬浮条 → 本地指令冒烟验证</sub>
</p>

**macOS / Linux**：

```bash
curl -fsSL https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.sh | bash
```

<details>
<summary>国内镜像加速与安装前预演（--dry-run）</summary>

- **先预览再安装（不改系统）**：下载脚本后加 `-DryRun`（Windows）或 `--dry-run`（macOS/Linux），也可加 `-ChinaMirror` / `--china-mirror` 走国内 GitHub 镜像加速：
  ```powershell
  # Windows：下载脚本 -> 走国内镜像并预演
  irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 -OutFile install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -ChinaMirror -DryRun
  # 确认无误后正式安装（加 -InstallLlamaCpp 可顺手装好本地模型框架）：
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -ChinaMirror
  ```
- **交互式配置向导（源码用户）**：克隆仓库后运行 `npm run setup`，终端会一步步引导你选择镜像源、云端 DeepSeek 或本地 Qwen4 并自动生成配置文件。

</details>

也可以手动前往 [GitHub Releases 最新版](https://github.com/li-xiu-qi/AirPilot/releases/latest) 按系统下载：

| 平台 | 推荐安装包 | 说明 |
| :--- | :--- | :--- |
| **Windows 10 / 11** | `AirPilot-0.1.0-win-x64.exe`（安装版）或 `AirPilot-0.1.0-win-x64.zip`（免安装便携版） | 未签名预览版，如遇 SmartScreen 提示点「更多信息 → 仍要运行」；Windows ARM64（如 RTX Spark）可直接通过系统兼容层运行 |
| **macOS（Apple Silicon）** | `AirPilot-0.1.0-mac-arm64.dmg` | 实验预览版（未公证）；首次运行需在系统设置授予辅助功能与录屏权限 |
| **Linux（X11 x64）** | `AirPilot-0.1.0-linux-x86_64.AppImage` | 实验预览版；`chmod +x` 后运行，依赖 `xdotool` / `xprop` |

每次发布均附带 `SHA256SUMS` 供校验。首次启动后桌面上只会出现一条轻悬浮条，应用本身不自带大模型权重；点击浮条右侧 `×` 退出。

<details>
<summary>开发者：从源码安装与运行（含国内镜像源与 PowerShell 排坑）</summary>

确保已安装 **Node.js 22+** 与 npm：

```powershell
git clone https://github.com/li-xiu-qi/AirPilot.git
cd AirPilot
npm ci
node node_modules/electron/install.js
npm start
```

- **纯云端轻量打包（不含本地 ONNX VAD 推理）**：如果只走云端 API、不需要本地语音打断推理，可用 `npm run pack:cloud` 打包（源码运行也可用 `npm ci --omit=optional`），应用会自动回退到云端或能量打断检测。
- **中国大陆网络加速**：下载 npm 包或 Electron 缓慢时，先执行下面两行再运行 `npm ci`：
  ```powershell
  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
  npm ci --registry=https://registry.npmmirror.com
  ```
- **Windows PowerShell 提示「禁止运行脚本」**：若执行 `npm` 报 `PSSecurityException`（无法加载 `npm.ps1`），直接把 `npm` 换成 `npm.cmd`（如 `npm.cmd ci`、`npm.cmd start`），或运行一次 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。

</details>

### 2. 验证悬浮条

确认悬浮条可见。Windows 上先按第 3 步配置执行模型，再试「用 Chrome 打开百度」。核对确认卡上的浏览器和网址。打开网页后，执行模型会查看新窗口并判断任务是否完成。

### 3. 1 分钟配好模型（内置 3 步 UI 新手向导，也支持设置页自定义）

首次启动且尚未配置密钥时，AirPilot 会自动弹出 **3 步 UI 新手向导**（选择纯云端或本地/混合推理 → 选视觉与语音方案并实测连接 → 确认安全规则；之后随时可在设置页左下角点「新手向导」重跑）。也可以直接点击悬浮条右侧齿轮进入「设置 → 模型」：

1. **接入任意自定义模型（OpenAI 兼容，放最前面）**：点击视觉模型右侧 **「管理」→「新建」**，默认即为 **自定义服务（OpenAI 兼容）**，填入 **服务地址（Base URL）**、**模型 ID** 与 **API 密钥**，点「测试连接」后返回选中并保存即可。所有支持 OpenAI `/v1/chat/completions` 多模态接口的厂商都通用：

| 厂商 / 平台 | OpenAI 兼容服务地址（Base URL） | 模型 ID 示例 |
| :--- | :--- | :--- |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o` / `gpt-5` |
| **阿里云百炼 Qwen** | `https://dashscope.aliyuncs.com/compatible-mode/v1`（国际站 `dashscope-intl.aliyuncs.com/compatible-mode/v1`） | `qwen-vl-max` / `qwen4:35b-a3b` |
| **Kimi（月之暗面）** | `https://api.moonshot.cn/v1`（国际站 `https://api.moonshot.ai/v1`） | `kimi-k3.2-flash` |
| **阶跃星辰（StepFun）** | `https://api.stepfun.com/v1`（Step Plan：`https://api.stepfun.com/step_plan/v1`） | `step-5` |
| **DeepSeek** | `https://api.deepseek.com/v1` | `deepseek-flash` |

2. **或直接用开箱预置档**：下拉框里已内置 **DeepSeek 云端**（填 Key 即用）与 **本地 · Qwen4（llama.cpp）**（默认 `http://127.0.0.1:8080/v1`，见第 4 步），懒得手动填地址可直接选。
3. **语音方式（可选，二选一）**：只想先打字体验可暂时不管；需要语音控制时，既可以按第 4 步拉起本地 ASR，也可以在「设置 → 模型 → 语音方式」切到 **「实时语音对话」**，按需选择 **面壁 MiniCPM-o 5.5**、**阿里云 Qwen-Omni Realtime**（`qwen3.8-omni-flash-realtime`）、**阶跃 StepAudio 3 Realtime**（`stepaudio-3-realtime`）、**OpenAI GPT-Live-1.2**（由已选视觉模型执行任务）或任意 **自定义 OpenAI Realtime**（`wss://` 或本机 `ws://127.0.0.1`）实时语音接口，详见[模型连接指南](docs/model-setup.md)。

| 视觉模型配置（自定义任意厂商与预置切换） | 面壁 MiniCPM-o 5.5 实时语音配置 |
| :---: | :---: |
| ![视觉模型配置演示](assets/demos/quickstart-model-setup.gif) | ![面壁实时语音配置演示](assets/demos/quickstart-realtime-voice.gif) |
| 新建任意 OpenAI 兼容模型档案，或直接在下拉框一键切换预置的云端与本地模型。 | 进入「设置 → 模型 → 语音方式」切为「实时语音对话」，填入面壁密钥保存即用。 |

<details>
<summary>进阶：用 JSON 配置文件或环境变量管理模型</summary>

配置按以下优先级加载：① 启动参数 `--config <路径>` 或环境变量 `AIRPILOT_CONFIG`；② 用户目录 `settings.json`（Windows 下为 `%APPDATA%\AirPilot\settings.json`，与界面「保存」互通）；③ 首次启动按 [`config.example.json`](config.example.json) 自动初始化。

如果你更习惯用环境变量管理密钥，可以直接设置 `DEEPSEEK_API_KEY`，运行时自动读取且不会将明文写回 `settings.json`。

</details>

### 4. 本地免费跑 Qwen4 与语音识别（统一 `llama.cpp`）

本地视觉模型和语音识别统一使用 **`llama.cpp`（`llama-server`）** 一个工具即可，不需要装多套框架：

1. 安装 `llama.cpp`（Windows：`winget install ggml.llamacpp`；macOS：`brew install llama.cpp`）。
2. 直接启动本地 Qwen4 视觉模型（中国大陆建议先设 HuggingFace 镜像源 `hf-mirror.com`，避免拉模型超时）：

```powershell
$env:HF_ENDPOINT = "https://hf-mirror.com"
llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --port 8080
```

（若从源码目录运行且装有 Node.js，也可用 `npm run models -- doctor`、`npm run models -- start vlm-qwen4` / `status` / `logs vlm-qwen4` / `stop all` 进行后台托管。）

3. 打开悬浮条「设置 → 模型」，把「视觉模型」下拉框切为 **「本地 · Qwen4（llama.cpp）」**（默认 `http://127.0.0.1:8080/v1`）并保存。
4. 如需本地语音转文字，下载 `Qwen3-ASR-1.7B` GGUF 与 `mmproj` 文件，在 `8090` 端口启动（与默认语音档案对齐）：

```powershell
llama-server -m "<Qwen3-ASR-1.7B-Q8_0.gguf 路径>" --mmproj "<mmproj-Qwen3-ASR-1.7B-Q8_0.gguf 路径>" --port 8090
```

5. **可选：本地跑开源全模态模型（面壁 MiniCPM-o 4.5 / Qwen3-Omni，同款 `llama.cpp`）**：用同一个 `llama-server` 即可启动开源全模态模型（源码用户也可用 `npm run models -- start omni-minicpm-o4` 或 `omni-qwen3`），启动后在「设置 → 模型 → 管理」将地址指向 `http://127.0.0.1:8081/v1` 或 `:8082/v1`：

```powershell
# 面壁 MiniCPM-o 4.5（9B，建议内存 >= 12 GB；启用视觉需额外加 --mmproj "<vision/MiniCPM-o-4_5-vision-F16.gguf 路径>"）
llama-server -hf openbmb/MiniCPM-o-4_5-gguf:Q4_K_M --port 8081

# Qwen3-Omni-30B-A3B（MoE，建议内存 >= 20 GB）
llama-server -hf ggml-org/Qwen3-Omni-30B-A3B-Instruct-GGUF:Q4_K_M --port 8082
```

<details>
<summary>其他接入方式：本地 Ollama 或云端阿里云 DashScope（百炼）</summary>

- **本地 Ollama**：运行 `ollama run qwen4:35b-a3b`（128GB RTX Spark 可用 `qwen4:35b-a3b-nvfp4`），在「设置 → 模型 → 管理」将地址改为 `http://127.0.0.1:11434/v1`、模型填对应名称即可。
- **云端 DashScope**：新建或修改视觉档案，地址填 `https://dashscope.aliyuncs.com/compatible-mode/v1`（国际站 `dashscope-intl.aliyuncs.com/compatible-mode/v1`），填入 `DASHSCOPE_API_KEY` 与已开通的模型 ID。更多说明见[模型连接指南](docs/model-setup.md)。

</details>

## 工作原理

<div align="center">
  <img src="assets/architecture_cn.png" alt="AirPilot 工作原理架构图" width="100%" />
</div>

## 数据去哪了

本地优先指的是语音活动检测与可选本地模型在你的电脑上运行、数据流向由你掌控；当你把视觉或语音档案绑定到云端服务时，对应画面或音频会发往你配置的服务端点。

| 数据 | 默认去向 | 如何完全留在本机或收紧范围 |
| :--- | :--- | :--- |
| 插话检测音频（Silero VAD） | 仅在本机 CPU 内存推理，不联网、不落盘 | 默认即为纯本地处理 |
| 语音转写音频片段 | 发给你绑定的 `asr` 端点（默认本机 `127.0.0.1:8090`） | 使用本地 ASR 服务；打字输入不发送语音 |
| 屏幕画面与动作历史 | 发给 `policy` 视觉端点（默认为 DeepSeek 云端 `api.deepseek.com`；`auto` 看屏在弹窗越界或坏帧时会临时发整屏） | 改绑本地视觉模型，或将看屏范围固定为 `window` 禁止整屏外发 |
| 覆盖层墨迹与任务记录 | 墨迹只在本机内存画布渲染且默认带防截图标记；默认不写轨迹文件 | 默认即如此；密钥经 Windows `safeStorage` 加密存储在本机 |

完整外发清单与可选实时语音前台行为见[数据流与权限边界](docs/privacy.md)。

## 常用口令示例

| 你可以直接说 | 实际行为 |
| :--- | :--- |
| 往下滚动、往上滚动 | 经视觉模型确认当前页面后直接滚动，无需弹确认卡。 |
| 点击右上角的搜索框 | 截取当前窗口交由视觉模型定位坐标并执行点击。 |
| 把这些文件按扩展名分类整理 | 进入多步闭环，拖拽前弹确认卡，逐步完成文件归类。 |
| 在屏幕上画一座小屋 / 右上角再加个太阳 | 在透明鼠标穿透覆盖层上逐笔绘制，不点击底层应用。 |
| 擦掉屏幕上的画 | 立即清空覆盖层全部墨迹，恢复干净画面。 |
| 停止、暂停、继续、关麦 | 打字输入立即本地停止；语音口令在转写完成后生效并保持开麦。 |

## 当前边界

- **级联全双工而非端到端全模态直出**：默认全双工由本地 VAD、独立语音识别、视觉语言模型与本地执行核验串联完成；端到端 `omni` 模型直接输出桌面坐标尚未实装，默认关闭 TTS 语音播报以避免扬声器回流干扰识别。
- **复杂任务成功率取决于所选视觉模型**：找按钮和多步规划效果与 `policy` 模型的视觉定位及指令遵循能力直接相关；本地小参数模型若输出格式不稳定，可在模型档案中切换 `json` 协议或更换更强模型，详见[模型连接指南](docs/model-setup.md)。
- **安全护栏不能撤回已进入系统队列的输入**：物理键鼠让权或按 `Esc` 会立即中断后续动作并松开按住的键鼠，但极少量已进入 Windows 消息队列的瞬时输入无法撤回。

## 进阶文档

| 文档 | 内容说明 |
| :--- | :--- |
| [模型连接指南](docs/model-setup.md) | 配置 OpenAI 兼容的本地（llama.cpp / Ollama）与云端视觉/语音端点、协议选择与故障排查。 |
| [多模式与模型配置](docs/modes-and-models.md) | 交互模式、ReAct 闭环、受控短批、确认分级与多协议坐标说明。 |
| [进阶使用与工程参考](docs/advanced-usage.md) | 可选实时语音前台、鼠标接管、动态看屏裁剪与本地 CLI 控制模式（`src/cli.js`）。 |
| [数据流与权限边界](docs/privacy.md) | 完整本地与外发数据清单及权限边界说明。 |
| [开发与验证](CONTRIBUTING.md) | 运行单元测试（`npm test`）与 Electron 冒烟测试（`npm run smoke`）。 |

## 许可协议与致谢

- 本项目采用 [MIT License](LICENSE) 开源发布。
- 部分基础代码改编自 [OpenSky](licenses/LICENSE-OpenSky.txt)（MIT），并内置 [Silero VAD](licenses/LICENSE-SileroVAD.txt)（MIT）本地语音检测模型，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

如果 AirPilot 对你的工作流有帮助，欢迎点一颗 Star 支持，也欢迎到 [Discussions](https://github.com/li-xiu-qi/AirPilot/discussions) 分享你的本地或云端模型配置。
