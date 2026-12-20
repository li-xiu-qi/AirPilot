---
name: airpilot-setup
description: |
  Install and configure AirPilot (open-source desktop agent) for a user on Windows, macOS, or Linux.
  Use when the user asks their AI assistant (Claude Code, Codex, Cursor, Antigravity, etc.) to
  install AirPilot, set up its vision model (DeepSeek, OpenAI, Qwen DashScope, Kimi, or local llama.cpp Qwen4),
  or configure voice mode (ModelBest MiniCPM-o 5.5, Alibaba Cloud Qwen-Omni Realtime, Custom OpenAI Realtime, or local Qwen3-ASR).
---

# AirPilot Guided Install & Model Setup Skill

Follow this 4-step workflow to install and configure **AirPilot** cleanly for the user without ever writing plaintext API keys into `settings.json`.

## Security Rules (Non-Negotiable)

- **Never write plaintext API keys into `settings.json` or any tracked file.** Always store API keys in user-level environment variables (e.g. `DEEPSEEK_API_KEY`, `AIRPILOT_VISION_API_KEY`, `AIRPILOT_REALTIME_API_KEY`) and reference only the variable name via `"apiKeyEnv"` in `settings.json`.
- **Never echo, log, or print the user's API key back in terminal output or chat replies.**
- **Ask before modifying system settings or installing optional runtimes** (such as `llama.cpp`).

---

## Step 1: Ask the User 2 Quick Questions First

Before running any installer or writing config, ask the user:

1. **Vision Model (required for screen control)** — Which provider do you want to use?
   - **DeepSeek Cloud** (`https://api.deepseek.com/v1`, model `deepseek-flash`, env `DEEPSEEK_API_KEY`)
   - **Custom OpenAI-Compatible** — e.g.:
     - OpenAI: `https://api.openai.com/v1` (`gpt-4o` / `gpt-5`)
     - Alibaba Cloud Qwen (DashScope): `https://dashscope.aliyuncs.com/compatible-mode/v1` (intl: `dashscope-intl.aliyuncs.com/compatible-mode/v1`, e.g. `qwen-vl-max` / `qwen4:35b-a3b`)
     - Kimi (Moonshot): `https://api.moonshot.cn/v1` (intl: `https://api.moonshot.ai/v1`, model `kimi-k3.2-flash`)
     - StepFun: `https://api.stepfun.com/v1` (Step Plan: `https://api.stepfun.com/step_plan/v1`, model `step-5`)
   - **Local Qwen4 via `llama.cpp`** (`http://127.0.0.1:8080/v1`, model `unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL`, free offline, >= 24 GB RAM recommended)
2. **Voice Mode (optional)** — How do you want to talk to AirPilot?
   - **Text only / configure later** (fastest to try immediately)
   - **Realtime Voice** — choose one:
     - ModelBest MiniCPM-o 5.5 (`provider: "modelbest"`, `wss://api.modelbest.cn/v1/realtime`, `minicpm-o5-realtime`)
     - Alibaba Cloud Qwen-Omni Realtime (`provider: "qwen_realtime"`, `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`, `qwen3.8-omni-flash-realtime`)
     - StepFun StepAudio 2.5 Realtime (`provider: "stepfun_realtime"`, `wss://api.stepfun.com/v1/realtime` or Step Plan `wss://api.stepfun.com/step_plan/v1/realtime`, `stepaudio-2.5-realtime`)
     - Custom OpenAI Realtime (`provider: "openai_realtime"`, `wss://api.openai.com/v1/realtime` or local `ws://127.0.0.1:...`)
   - **Local ASR (`Qwen3-ASR-1.7B`)** via `llama.cpp` on `http://127.0.0.1:8090/v1`
3. If the user chose a cloud vision or realtime voice provider, ask them for the corresponding API key(s) (or confirm the environment variable is already set). Also check if they are in China mainland (if so, use the `-ChinaMirror` / `--china-mirror` flag and `HF_ENDPOINT=https://hf-mirror.com`).

---

## Step 2: Install AirPilot

Run the official installer with `-SkipSetup` / `--skip-setup` (since you will write the exact config in Step 3):

- **Windows (PowerShell)**:
  ```powershell
  irm https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.ps1 -OutFile $env:TEMP\airpilot-install.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File $env:TEMP\airpilot-install.ps1 -SkipSetup # add -ChinaMirror in China mainland
  ```
- **macOS / Linux (Bash)**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/li-xiu-qi/AirPilot/main/scripts/install.sh -o /tmp/airpilot-install.sh
  bash /tmp/airpilot-install.sh --skip-setup # add --china-mirror in China mainland
  ```

---

## Step 3: Store API Keys in User Env & Write `settings.json`

### Config file path by OS
- **Windows**: `%APPDATA%\AirPilot\settings.json`
- **macOS**: `~/Library/Application Support/AirPilot/settings.json`
- **Linux**: `~/.config/AirPilot/settings.json`

### Storing API keys safely (env vars only, never in `settings.json`)
- **Windows (PowerShell)**:
  ```powershell
  [Environment]::SetEnvironmentVariable("DEEPSEEK_API_KEY", $key, "User")
  # For custom vision: AIRPILOT_VISION_API_KEY
  # For realtime voice: AIRPILOT_REALTIME_API_KEY
  ```
- **macOS / Linux**: Append `export <VAR_NAME>="..."` to `~/.zshrc` or `~/.bashrc` (with `chmod 600` if needed) and export in the current shell.

### Example `settings.json` (UTF-8 without BOM)

**Example A — Custom Vision (e.g. Alibaba Qwen) + Qwen-Omni Realtime Voice:**
```json
{
  "voiceFront": "realtime",
  "rtVoiceOut": true,
  "roles": {
    "asr": "local-asr",
    "policy": "custom-vision"
  },
  "profiles": {
    "custom-vision": {
      "label": "Qwen Vision",
      "kind": "vision",
      "provider": "custom",
      "url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "model": "qwen-vl-max",
      "apiKeyEnv": "AIRPILOT_VISION_API_KEY",
      "protocol": "assist",
      "coordinateSpace": "unit"
    },
    "realtime-o5": {
      "kind": "realtime",
      "provider": "qwen_realtime",
      "url": "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
      "model": "qwen3.8-omni-flash-realtime",
      "apiKeyEnv": "AIRPILOT_REALTIME_API_KEY"
    }
  }
}
```

**Example B — Local Qwen4 (`llama.cpp`) + ModelBest MiniCPM-o 5.5 Realtime Voice:**
```json
{
  "voiceFront": "realtime",
  "rtVoiceOut": true,
  "roles": {
    "asr": "local-asr",
    "policy": "qwen4-local"
  },
  "profiles": {
    "realtime-o5": {
      "kind": "realtime",
      "provider": "modelbest",
      "url": "wss://api.modelbest.cn/v1/realtime",
      "model": "minicpm-o5-realtime",
      "apiKeyEnv": "AIRPILOT_REALTIME_API_KEY"
    }
  }
}
```

*(Note: Built-in profiles `deepseek`, `qwen4-local`, `local-asr`, and `realtime-o5` are merged automatically by AirPilot on startup — you only need to include the fields you override.)*

---

## Step 4: Verify & Launch

1. **If Local Qwen4 or Local ASR was chosen**:
   - Check if `llama-server` is installed (`llama-server --version`). If missing, offer to install via `winget install ggml.llamacpp` (Windows) or `brew install llama.cpp` (macOS).
   - Start local Qwen4 (`HF_ENDPOINT=https://hf-mirror.com` in China mainland):
     ```bash
     llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL --port 8080
     ```
2. **Launch AirPilot** (`%LOCALAPPDATA%\AirPilot\app\AirPilot.exe` on Windows, or Applications / AppImage on macOS/Linux) — make sure the new user environment variables are inherited by the launched process.
3. **30-second verification**: Tell the user to type `打开记事本` (Windows) or click the gear icon -> **Settings -> Models** to verify their configured Vision & Voice profiles show as ready (key saved via env).
