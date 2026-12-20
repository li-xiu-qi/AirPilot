# 第三方说明

AirPilot 使用了 OpenSky 项目中的代码。audio.js、speech.js、input-guard.js、windows-apps.js 和 Windows 输入逻辑包含原始或改编部分。对应的版权及许可文本见 [LICENSE-OpenSky.txt](licenses/LICENSE-OpenSky.txt)。

Electron、Koffi 和可选的 onnxruntime-node 的版本由 [package-lock.json](package-lock.json) 锁定。打包时应核对安装产物内的 Electron、Chromium、原生组件和其他依赖许可，保留相应声明。

本仓库附带 Silero Team 的 VAD 模型 `vendor/silero_vad.onnx`（Silero VAD，MIT License），仅用于本地 CPU 语音活动检测；其许可证全文见 [LICENSE-SileroVAD.txt](licenses/LICENSE-SileroVAD.txt)。其余语音识别、实时语音与视觉语言模型不在本仓库内附带，模型、部署服务、API 账户的条款由其提供方决定。AirPilot 本体采用 [MIT License](LICENSE) 发布。