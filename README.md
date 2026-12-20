<div align="center">
  <img src="assets/airpilot.png" width="96" alt="AirPilot Logo" />
  <h1>AirPilot</h1>
  <p><strong>Open-source Windows desktop agent — talk to your PC, interrupt anytime, run with local or cloud vision models.</strong></p>

  <p>
    <a href="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml"><img src="https://github.com/li-xiu-qi/AirPilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/li-xiu-qi/AirPilot/releases/latest"><img src="https://img.shields.io/badge/Release-v0.1.0-2563EB.svg" alt="Release: v0.1.0" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11-0078D6.svg" alt="Platform: Windows 10/11" />
    <img src="https://img.shields.io/badge/macOS%20%26%20Linux-Preview-6E7781.svg" alt="macOS and Linux: Preview" />
  </p>

  <p>
    <strong>English</strong> | <a href="README_CN.md">简体中文</a>
  </p>
</div>

---

**AirPilot** is a lightweight, open-source Windows desktop agent built as a local-first alternative to closed, subscription-based desktop agents (such as OpenAI Skydive). It runs as a minimal floating bar with on-device Silero VAD, full-duplex voice barge-in, and a transparent drawing overlay, executing real desktop actions through a ReAct observe-act-verify loop. Bring your own API key or connect local model servers with no subscription lock-in or platform usage quotas.

## Demo Showcase

All demos below were recorded directly on Windows using AirPilot's floating voice bar.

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

- **Full-Duplex Voice & Live Barge-in**: In the default cascaded full-duplex mode, bundled on-device **Silero VAD** confirms speech onset after two 32 ms frames (~64 ms audio window) and immediately freezes further GUI action dispatch while releasing held inputs, without cancelling the task (recoverable on false triggers). Mid-flight changes carry context into the new instruction. Spoken stop commands take effect after end-of-speech detection and ASR transcription while keeping the mic listening; typing a stop command or pressing `Esc` stops locally without waiting for ASR.
- **BYOK & Model Freedom**: No monthly subscription seat and no platform-imposed usage quotas. Speech-to-text points to a local ASR endpoint by default (self-hosted, optional for text-only use), and vision models work with any OpenAI-compatible multimodal endpoint — cloud APIs billed by token or local llama.cpp / Ollama servers.
- **Transparent Drawing Overlay**: Renders smooth vector sketches and screen highlights (`draw` / `draw_batch`) on a click-through transparent layer without stealing window focus or modifying underlying apps. Capture protection is enabled by default so drawn cues stay out of model screenshots.
- **Safety Guardrails by Default (guardrails, not a sandbox)**: Defaults to low-risk auto-approve (`low_risk`), where normal clicks, non-sensitive double-clicks, scrolling, and overlay drawing run directly while typing, dragging, right-clicks, and hotkeys ask first. Switch to always-confirm (`always`) or session-scoped approval (`session`, where whitelisted hotkeys are authorized as a category for the listening session). Password fields, non-whitelisted keys, and sensitive keywords (delete, send, pay) are guarded across all tiers. During task execution, a scoped low-level input monitor distinguishes physical keyboard/mouse input from synthetic actions and yields control immediately without logging keystrokes.
- **Windows Native & Automation-Ready**: Supports both background window clicks and smooth cursor takeover, plus an opt-in local CLI/HTTP control bridge (`node src/cli.js`) for scripted testing and screen recording.

## Quick Start

### Prerequisites

- Windows 10 or 11 (x64 / ARM64)
- Node.js 22+ and npm *(only needed when running from source or using `npm run models`; not required for Release installers)*
- A microphone (optional for text-only use)

### 1. One-Line Install (Recommended)

> **Let your AI agent install & configure AirPilot for you** (Claude Code, Codex, Cursor, Antigravity):
> Send this prompt to your AI — it will ask which model & API key you want to use, install AirPilot, and configure `settings.json` safely using environment variables:
> ```text
> Read https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/skills/airpilot-setup/SKILL.md and follow it to install and configure AirPilot for me.
> ```

**Windows (PowerShell — downloads the latest Release, verifies SHA-256, creates shortcuts, and optionally guides you through Vision & Voice API key setup)**:

```powershell
irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 | iex
```

<p align="center">
  <img src="assets/demos/quickstart-install.gif" width="760" alt="AirPilot Windows Quick Start: one-line install, SHA-256 verification, floating bar launch, and local Notepad check" />
</p>
<p align="center">
  <sub>Real Windows walkthrough: one-line install -> SHA-256 verified -> launch floating bar -> 30-second local check (no API key needed)</sub>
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

- **China Mainland Mirror Acceleration**: Set mirrors before `npm ci` if npm or Electron downloads are slow:
  ```powershell
  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
  npm ci --registry=https://registry.npmmirror.com
  ```
- **Windows PowerShell execution policy error**: If `npm` fails with `PSSecurityException` (`npm.ps1` cannot be loaded), use `npm.cmd` instead (e.g., `npm.cmd ci`, `npm.cmd start`) or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

</details>

### 2. 30-Second Local Check (No API Key Needed)

Type `打开记事本` (open Notepad) or `打开计算器` (open Calculator) in the floating bar and press `Enter`. Built-in app launches are handled locally without calling a vision model; type `停止` or press `Esc` to cancel immediately.

### 3. 1-Minute Model Setup (Custom OpenAI-Compatible or Built-in Presets)

Click the gear icon on the floating bar to open **Settings -> Models**:

1. **Bring Any Custom Model (OpenAI-Compatible — Recommended First)**: Click **Manage** next to Vision Model -> **New**, keep **Custom Service (OpenAI-compatible)**, fill in **Base URL**, **Model ID**, and **API Key**, then click **Test Connection** -> back -> **Save**. Any multimodal endpoint that supports OpenAI `/v1/chat/completions` works out of the box:

| Provider | OpenAI-Compatible Base URL | Example Vision Model ID |
| :--- | :--- | :--- |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o` / `gpt-5` |
| **Qwen (DashScope)** | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` *(CN: `dashscope.aliyuncs.com/compatible-mode/v1`)* | `qwen-vl-max` / `qwen4:35b-a3b` |
| **Kimi (Moonshot)** | `https://api.moonshot.cn/v1` *(intl: `https://api.moonshot.ai/v1`)* | `kimi-k3.2-flash` |
| **StepFun** | `https://api.stepfun.com/v1` *(Step Plan: `https://api.stepfun.com/step_plan/v1`)* | `step-5` |
| **DeepSeek** | `https://api.deepseek.com/v1` | `deepseek-flash` |

2. **Or Pick a Built-in Preset**: AirPilot ships with two ready-to-use presets in the dropdown — **DeepSeek Cloud** (`deepseek-flash`, paste your key in **Manage**) and **Local · Qwen4 (llama.cpp)** (`http://127.0.0.1:8080/v1`, see Step 4).
3. **Voice Input (Optional — Two Ways)**: Skip this if you want to try text input first. For voice control, either start local ASR in Step 4, or switch **Settings -> Models -> Voice Mode** to **Realtime Voice** and choose **ModelBest MiniCPM-o 5.5**, **Alibaba Cloud Qwen-Omni Realtime** (`qwen3.8-omni-flash-realtime`), **StepFun StepAudio 2.5 Realtime** (`stepaudio-2.5-realtime`), or any **Custom OpenAI Realtime** (`wss://` or local `ws://127.0.0.1`) endpoint. See [Model Setup](docs/model-setup.md) for details.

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
