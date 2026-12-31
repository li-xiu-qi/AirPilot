<div align="center">
  <img src="assets/airpilot.png" width="96" alt="AirPilot Logo" />
  <h1>AirPilot</h1>
  <p><strong>Windows-first open-source alternative to OpenAI Skydive. Talk, interrupt mid-task, and drive Claude Code, Codex &amp; any desktop app.</strong></p>

  <p>
    <a href="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml"><img src="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest"><img src="https://img.shields.io/badge/Release-v0.1.0-2563EB.svg" alt="Release: v0.1.0" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11%20(Primary)-0078D6.svg" alt="Platform: Windows 10/11 Primary" />
    <img src="https://img.shields.io/badge/macOS%20%26%20Linux-Preview-6E7781.svg" alt="macOS and Linux: Preview" />
  </p>

  <p>
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest/download/AirPilot-0.1.0-win-x64.exe"><img src="https://img.shields.io/badge/Download-AirPilot%20for%20Windows%20(.exe)-0078D6?style=for-the-badge&amp;logo=windows11&amp;logoColor=white" alt="Download AirPilot for Windows" /></a>
  </p>

  <p>
    <a href="#install-with-your-ai-agent">Install with AI Agent</a> ·
    <a href="#quick-start">One-Line Install</a> ·
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest">All Releases</a> ·
    <a href="docs/model-setup.md">Model Setup</a> ·
    <a href="https://github.com/li-xiu-qi/AirPilot/discussions">Discussions</a>
  </p>

  <p>
    <strong>English</strong> | <a href="README_CN.md">简体中文</a>
  </p>
</div>

---

Closed desktop agents (like OpenAI Skydive) lock you into monthly subscriptions and fixed cloud models, while most open-source clones treat Windows as an afterthought. **AirPilot** is built **Windows-first**: a lightweight floating voice bar that lets you talk to control your PC, interrupt and redirect mid-task without starting over, and drive Claude Code, Codex, and any desktop app hands-free. **External APIs and local models work side-by-side**: start on any laptop with DeepSeek, Kimi, Qwen, StepFun, or OpenAI, run 100% locally via `llama.cpp` / Ollama for privacy and zero API cost, or mix cloud and local freely.

## Demo Showcase

All 7 demos below were recorded live on Windows using AirPilot's floating voice bar.

<p align="center">
  <img src="assets/demos/case1-interactive-hut.gif" width="800" alt="AirPilot live voice drawing and barge-in demo: drawing a hut, interrupting mid-task to change to a river and add a sun" />
</p>
<p align="center">
  <strong>Featured — Full-Duplex Voice Drawing & Live Barge-in</strong><br/>
  Draw a red-roof hut on screen, interrupt mid-task by voice (<em>"Wait, change it to a river"</em> / <em>"Add a sun at top-right"</em>), and update live without restarting.
</p>

| Complex Overlay Art & Follow-up | Real File Explorer Automation | Visual Game Control (2048) |
| :---: | :---: | :---: |
| ![Starry Night](assets/demos/case2-starry-night.gif) | ![Folder Organization](assets/demos/case3-folder-organize.gif) | ![2048 Game](assets/demos/case4-2048-game.gif) |
| Paint a Van Gogh-style Starry Night on the mouse-passthrough overlay, then follow up by voice (<em>"Add a cypress tree on the left"</em>). | Sort 24 mixed files (PDF, Excel, Word, PPT, PNG) by dragging each into 5 folders in Windows Explorer, then voice-open the Images folder to verify. | Read the live 2048 board state and execute sequential directional moves (<code>Left → Down → Right</code>) to merge tiles. |

| Drive Claude Code (Animated Pelican HTML) | Claude Code + LibreOffice Calc (Sales Report) | Drive Codex `imagegen` (RTX Spark Poster) |
| :---: | :---: | :---: |
| ![Animated Pelican](assets/demos/case5-pelican-claudecode.gif) | ![Native Calc Sales Report](assets/demos/case6-excel-calc-claudecode.gif) | ![Codex RTX Spark Poster](assets/demos/case7-codex-rtxspark.gif) |
| Voice-drive Claude Code to build an animated pelican-on-a-bicycle HTML demo, automatically following the opened Edge window to verify and report back. | Read an open raw sales spreadsheet via Claude Code, generate a multi-sheet workbook with live formulas and 3 native charts, and verify in LibreOffice Calc. | Voice-drive Codex `imagegen` to create a high-res RTX Spark poster and open it in Edge, with seamless cross-app window tracking and spoken confirmation. |

## Why AirPilot

- **Interrupt mid-task without starting over**: Bundled on-device Silero VAD detects your voice immediately, freezes queued GUI actions, and carries context when you change your mind mid-flight — say *"stop"* or press `Esc` anytime.
- **Hands-free voice controller for Claude Code, Codex & desktop apps**: Speak a goal to your terminal agent; when Edge or LibreOffice Calc pops open with the result, AirPilot automatically follows the new window, verifies the output visually, and reports back by voice.
- **External APIs + local models, freely mix-and-match**: MIT licensed with zero seat fees or platform quotas. **No GPU required to start** — plug in any OpenAI-compatible vision API (DeepSeek, Kimi, Qwen, StepFun, OpenAI) and pay only for what you use. **Go 100% local for privacy and zero API cost** — run vision and ASR locally via `llama.cpp` / Ollama so screen frames and audio stay on your machine. **Decoupled vision & voice** — freely combine local VAD, cloud or local vision, and local ASR or native real-time voice (MiniCPM-o 5.5, Qwen-Omni, StepAudio 3, GPT-Live-1.2, OpenAI Realtime) to match your hardware, budget, and privacy needs.
- **Click-through transparent overlay**: Draw sketches and visual callouts directly on screen without stealing focus or modifying underlying apps, with capture protection enabled by default.
- **Visible guardrails & instant human takeover**: Low-risk clicks run smoothly while typing, dragging, and sensitive actions (delete, send, pay) ask first; password fields are always blocked, and touching your physical mouse or keyboard yields control immediately (see [docs/privacy.md](docs/privacy.md) and [docs/modes-and-models.md](docs/modes-and-models.md)).

### AirPilot vs. Closed Desktop Agents

| Dimension | AirPilot | Closed SaaS Agents (e.g., Skydive) |
| :--- | :--- | :--- |
| **Platform Focus** | **Windows 10/11 primary** (native x64 + ARM64 compatible); macOS & Linux preview | Closed SaaS / macOS-first alternatives treat Windows as preview |
| **License & Cost** | MIT open source; bring your own API key or run locally | Closed source; tied to monthly subscription & quotas |
| **External APIs & Local Models** | Dual-track & hybrid: start on any laptop with external OpenAI-compatible APIs, run 100% local via `llama.cpp` / Ollama, or mix vision & voice freely | Fixed cloud models only; no local model or hybrid option |
| **Mid-Task Barge-In** | Local Silero VAD interrupts and redirects mid-action with context | Cloud-dependent; varies by plan |
| **Terminal Agent Driving** | Native voice front-end for Claude Code, Codex & cross-app window verification | Not tailored for local CLI agents |
| **Data Control** | VAD runs on-device; optional 100% local stack; password fields blocked | Cloud-first execution pipeline |

## Install with Your AI Agent

Already use **Claude Code**, **Codex**, **Cursor**, or **Antigravity**? Paste this prompt into your agent:

```text
Read https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/skills/airpilot-setup/SKILL.md and follow it to install and configure AirPilot for me.
```

1. Installs the latest verified Windows/macOS/Linux build
2. Asks which external API or local `llama.cpp` / Ollama models you want to use
3. Configures `settings.json` safely using environment variables (never writes plaintext secrets)

## Quick Start

### Prerequisites

- Windows 10 or 11 (x64 / ARM64)
- Node.js 22+ and npm *(only needed when running from source or using `npm run models`; not required for Release installers)*
- A microphone (optional for text-only use)

### 1. One-Line Install

**Windows (PowerShell — downloads the latest Release, verifies SHA-256, creates shortcuts, and optionally guides you through Vision & Voice API key setup)**:

```powershell
irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 | iex
```

<p align="center">
  <img src="assets/demos/quickstart-install.gif" width="760" alt="AirPilot Windows Quick Start: one-line install, SHA-256 verification, floating bar launch, and local Notepad check" />
</p>
<p align="center">
  <sub>Real Windows walkthrough: one-line install -> SHA-256 verified -> launch floating bar -> local Notepad smoke check</sub>
</p>

**macOS / Linux**:

```bash
curl -fsSL https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.sh | bash
```

<details>
<summary>Preview before installing (--dry-run) & China Mainland Mirror</summary>

```powershell
# Windows: download first, preview with China mirror (no system changes)
irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ChinaMirror -DryRun
# Install (add -InstallLlamaCpp to also install llama.cpp via winget):
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ChinaMirror
```

From a source checkout, you can also run `npm run setup` for an interactive step-by-step configuration wizard.

</details>

Or download packages manually from [GitHub Releases](https://github.com/li-xiu-qi/AirPilot/releases/latest) — no Node.js required:

| Platform | Package | Notes |
| :--- | :--- | :--- |
| **Windows 10 / 11** | `AirPilot-0.1.0-win-x64.exe` (Installer) or `AirPilot-0.1.0-win-x64.zip` (Portable) | Unsigned preview build (click **More info -> Run anyway** on SmartScreen). Works on Windows ARM64 (e.g., RTX Spark) via built-in x64 emulation |
| **macOS (Apple Silicon)** | `AirPilot-0.1.0-mac-arm64.dmg` | Experimental unsigned preview; grant Accessibility & Screen Recording permissions on first run |
| **Linux (X11 x64)** | `AirPilot-0.1.0-linux-x86_64.AppImage` | Experimental preview; `chmod +x` to run, requires `xdotool` / `xprop` |

Each release includes `SHA256SUMS` for verification. AirPilot launches as a compact floating bar with no bundled LLM weights; click `×` on the bar to exit.

<details>
<summary>Developers: Run from Source (with China Mainland Mirrors & PowerShell Tips)</summary>

Requires **Node.js 22+** and npm:

```powershell
git clone https://github.com/li-xiu-qi/AirPilot.git
cd AirPilot
npm ci
node node_modules/electron/install.js
npm start
```

- **Cloud-only lightweight packaging (no local inference / ONNX VAD)**: Run `npm run pack:cloud` (or `npm ci --omit=optional` from source) when you only use cloud APIs and want a smaller package; AirPilot automatically falls back to cloud/energy barge-in detection.
- **China Mainland Mirror Acceleration**: Set mirrors before `npm ci` if npm or Electron downloads are slow:
  ```powershell
  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
  npm ci --registry=https://registry.npmmirror.com
  ```
- **Windows PowerShell execution policy error**: If `npm` fails with `PSSecurityException` (`npm.ps1` cannot be loaded), use `npm.cmd` instead (e.g., `npm.cmd ci`, `npm.cmd start`) or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

</details>

### 2. Check the floating bar

Check that the floating bar appears. On Windows, configure the execution model in Step 3, then try “Open example.org in Chrome”. Review the browser and URL before approving. The model checks the resulting window and continues the task.

### 3. 1-Minute Model Setup (Built-in UI Setup Wizard or Settings)

On first launch without a configured API key, AirPilot automatically opens a **3-step UI Setup Wizard** (choose Cloud-Only vs. Local/Hybrid, pick vision & voice presets, test the connection, and review safety rules — you can reopen it anytime via **Settings → Setup Wizard**). You can also configure profiles directly under **Settings -> Models**:

1. **Bring Any Custom Model (OpenAI-Compatible — Recommended First)**: Click **Manage** next to Vision Model -> **New**, keep **Custom Service (OpenAI-compatible)**, fill in **Base URL**, **Model ID**, and **API Key**, then click **Test Connection** -> back -> **Save**. Any multimodal endpoint that supports OpenAI `/v1/chat/completions` works out of the box:

| Provider | OpenAI-Compatible Base URL | Example Vision Model ID |
| :--- | :--- | :--- |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o` / `gpt-5` |
| **Qwen (DashScope)** | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` *(CN: `dashscope.aliyuncs.com/compatible-mode/v1`)* | `qwen-vl-max` / `qwen4:35b-a3b` |
| **Kimi (Moonshot)** | `https://api.moonshot.cn/v1` *(intl: `https://api.moonshot.ai/v1`)* | `kimi-k3.2-flash` |
| **StepFun** | `https://api.stepfun.com/v1` *(Step Plan: `https://api.stepfun.com/step_plan/v1`)* | `step-5` |
| **DeepSeek** | `https://api.deepseek.com/v1` | `deepseek-flash` |

2. **Or Pick a Built-in Preset**: AirPilot ships with two ready-to-use presets in the dropdown — **DeepSeek Cloud** (`deepseek-flash`, paste your key in **Manage**) and **Local · Qwen4 (llama.cpp)** (`http://127.0.0.1:8080/v1`, see Step 4).
3. **Voice Input (Optional — Two Ways)**: Skip this if you want to try text input first. For voice control, either start local ASR in Step 4, or switch **Settings -> Models -> Voice Mode** to **Realtime Voice** and choose **ModelBest MiniCPM-o 5.5**, **Alibaba Cloud Qwen-Omni Realtime** (`qwen3.8-omni-flash-realtime`), **StepFun StepAudio 3 Realtime** (`stepaudio-3-realtime`), **OpenAI GPT-Live-1.2** (client delegation to AirPilot using your selected vision model), or any **Custom OpenAI Realtime** (`wss://` or local `ws://127.0.0.1`) endpoint. See [Model Setup](docs/model-setup.md) for details.

| Vision Model Setup (Custom & Built-in Presets) | Realtime Voice Setup (ModelBest MiniCPM-o 5.5) |
| :---: | :---: |
| ![Vision Model Setup](assets/demos/quickstart-model-setup.gif) | ![Realtime Voice Setup](assets/demos/quickstart-realtime-voice.gif) |
| Add any custom OpenAI-compatible endpoint, or switch directly between Cloud & Local `llama.cpp` presets. | Switch **Settings -> Models -> Voice Mode** to **Realtime Voice**, paste your ModelBest key, and save. |

<details>
<summary>Advanced: Managing Models via JSON Config or Environment Variables</summary>

Config loads in priority order: (1) `--config <path>` CLI flag or `AIRPILOT_CONFIG` env var; (2) user `settings.json` (`%APPDATA%\AirPilot\settings.json` on Windows, synced with GUI Save); (3) bundled [`config.example.json`](config.example.json) on first launch.

You can also export `DEEPSEEK_API_KEY` in your shell; AirPilot reads it at runtime via `apiKeyEnv` without ever writing plaintext secrets to `settings.json`.

</details>

### 4. Run Local Qwen4 & Local ASR (Unified `llama.cpp`)

Local vision and speech models share a single **`llama.cpp` (`llama-server`)** runtime:

1. Install `llama.cpp` (Windows: `winget install ggml.llamacpp`; macOS: `brew install llama.cpp`).
2. Start local Qwen4 vision directly with `llama-server` (set `HF_ENDPOINT` if you need a HuggingFace mirror):

```powershell
$env:HF_ENDPOINT = "https://hf-mirror.com"
llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --port 8080
```

*(From a source checkout with Node.js, you can also run `npm run models -- doctor` and `npm run models -- start vlm-qwen4` / `status` / `logs vlm-qwen4` / `stop all` for background daemon management.)*

3. Open **Settings -> Models** and switch the Vision Model dropdown to **Local · Qwen4 (llama.cpp)** (`http://127.0.0.1:8080/v1`), then save.
4. For local speech-to-text, download `Qwen3-ASR-1.7B` GGUF + `mmproj` and start on port `8090` (aligned with the default ASR profile):

```powershell
llama-server -m "<path to Qwen3-ASR-1.7B-Q8_0.gguf>" --mmproj "<path to mmproj-Qwen3-ASR-1.7B-Q8_0.gguf>" --port 8090
```

5. **Optional — Local Open-Source Omni Models (MiniCPM-o 4.5 / Qwen3-Omni via `llama.cpp`)**: You can also run open-source omni-modal models locally with the same `llama-server` binary (or `npm run models -- start omni-minicpm-o4` / `omni-qwen3`), then point a custom profile to `http://127.0.0.1:8081/v1` or `:8082/v1`:

```powershell
# MiniCPM-o 4.5 (9B, >= 12 GB RAM; add --mmproj "<path to vision/MiniCPM-o-4_5-vision-F16.gguf>" for vision)
llama-server -hf openbmb/MiniCPM-o-4_5-gguf:Q4_K_M --port 8081

# Qwen3-Omni-30B-A3B (MoE, >= 20 GB RAM)
llama-server -hf ggml-org/Qwen3-Omni-30B-A3B-Instruct-GGUF:Q4_K_M --port 8082
```

<details>
<summary>Other Options: Local Ollama or Alibaba Cloud DashScope</summary>

- **Local Ollama**: Run `ollama run qwen4:35b-a3b` (or `qwen4:35b-a3b-nvfp4` on 128GB RTX Spark), then set the vision profile URL to `http://127.0.0.1:11434/v1` and model name in **Settings -> Models -> Manage**.
- **Alibaba Cloud DashScope**: Point a vision profile to `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` (or `dashscope.aliyuncs.com/compatible-mode/v1` in China mainland) with `DASHSCOPE_API_KEY`. See [Model Setup](docs/model-setup.md) for details.

</details>

## How It Works

<div align="center">
  <img src="assets/architecture.png" alt="AirPilot Architecture — How It Works" width="100%" />
</div>

## Where Your Data Goes

Local-first means voice activity detection runs on-device and you decide where model requests go. When you bind vision or speech profiles to cloud providers, the corresponding screen crops or audio clips are sent to those endpoints.

| Data | Default Destination | How to Keep Local or Narrow Scope |
| :--- | :--- | :--- |
| Barge-in audio (Silero VAD) | In-memory local CPU inference only; never uploaded or saved | Local by default |
| Speech transcription audio | Sent to your configured `asr` endpoint (defaults to `127.0.0.1:8090`) | Run a local ASR server; typing sends no audio |
| Screen images & action history | Sent to your `policy` vision endpoint (DeepSeek cloud by default; `auto` view mode temporarily sends full-screen on popup overflow or blank crops) | Bind a local vision model, or lock view mode to `window` |
| Overlay ink & task logs | In-memory capture-protected overlay; no trajectory files written by default | Default behavior; API keys encrypted via Windows `safeStorage` |

Full details, including optional realtime voice behavior, are documented in [Privacy & Data Flow](docs/privacy.md).

## What You Can Say

| Example Command | Behavior |
| :--- | :--- |
| *"Scroll down"* / *"Scroll up"* | Runs through the vision loop without popping a confirmation card. |
| *"Click the search box at top-right"* | Captures the active window, locates coordinates via the vision model, and clicks. |
| *"Sort these files by extension into folders"* | Multi-step ReAct loop with confirmation cards before drag operations. |
| *"Draw a house on screen"* / *"Add a sun at top-right"* | Draws smooth vector primitives on the mouse-passthrough overlay without clicking apps. |
| *"Clear the drawings"* | Clears all overlay ink and restores a clean screen. |
| *"Stop"* / *"Pause"* / *"Continue"* | Typed stop cancels locally at once; spoken stop cancels after ASR while keeping the mic listening. |

## Current Limitations

- **Cascaded full-duplex, not end-to-end omni**: Default full-duplex chains local VAD, an ASR endpoint, a vision model, and local execution; end-to-end omni coordinate output is not yet implemented, and TTS playback is off by default to prevent speaker feedback loops.
- **Accuracy depends on the chosen vision model**: Button grounding and multi-step reliability scale with your `policy` model. If a smaller local model produces inconsistent tool calls, try switching its profile protocol to `json` or using a stronger model (see [Model Setup](docs/model-setup.md)).
- **Guardrails cannot undo already-queued OS input**: Physical input yield and `Esc` stop further actions and release held keys immediately, but a small number of inputs already inside the Windows message queue cannot be rolled back.

## Documentation

| Guide | Description |
| :--- | :--- |
| [Model Setup](docs/model-setup.md) | Configuring OpenAI-compatible local (llama.cpp / Ollama) and cloud vision/ASR endpoints, protocols, and troubleshooting. |
| [Modes & Architecture](docs/modes-and-models.md) | Interaction modes, ReAct loop, short-batch execution, confirmation tiers, and coordinate protocols. |
| [Advanced Usage](docs/advanced-usage.md) | Optional realtime voice front-end, mouse takeover, dynamic view crop, and local CLI control (`src/cli.js`). |
| [Privacy & Data Flow](docs/privacy.md) | Complete local vs outbound data inventory and permission boundaries. |
| [Contributing](CONTRIBUTING.md) | Running unit tests (`npm test`) and Electron smoke tests (`npm run smoke`). |

## License & Acknowledgments

- Released under the [MIT License](LICENSE).
- Built with adaptations from [OpenSky](licenses/LICENSE-OpenSky.txt) (MIT) and bundled with [Silero VAD](licenses/LICENSE-SileroVAD.txt) (MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.

---

If AirPilot helps your workflow, consider giving it a Star on GitHub or sharing your model setup in [Discussions](https://github.com/li-xiu-qi/AirPilot/discussions).
