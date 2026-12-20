# 开发与验证

按 [README](README.md) 准备 Windows x64、Node.js 24 和依赖。不要提交本地模型配置、密钥、语音、截图或 node_modules。

## 代码入口

- `main.js` 负责窗口生命周期、目标绑定、配置落盘（`syncLegacy` 与密钥加密）及审核接线。
- `modes.js` 定义交互模式（`MODES`）与角色参与矩阵；`models.js` 负责模型档案、角色绑定解析与统一请求；`protocols.js` 把 5 种模型输出协议与 3 种坐标空间翻译并白名单化。
- `engine.js` 是生产与离线评测共用的执行引擎（`single`、`react`、`plan_execute`、`cascade`、`workflow` 与确认策略）；`duplex.js` 的 `DuplexSession` 负责语音视觉、全双工与混合模式的开麦、预抢占、控制词和语境合并。
- `core.js` 负责起止检测、转写、命令分流及视觉工具响应校验。`desktop.js` 负责 Windows 焦点、坐标、按键和受控输入。`actions.js` 提供启动词、预览内容和画面比较。
- `capture.js` 管理看屏视野（本地屏幕合成采集源、窗口外扩裁剪、关联弹窗局部并集与整屏兜底切换），`vision.js` 提供裁剪几何计算、物理像素裁剪与千分坐标映射和近纯色坏帧检测。`input-control.js` 封装 `SendInput` 鼠标键盘注入（含相对位移 `MOUSEEVENTF_MOVE` 与平滑拖拽路径细分）、窗口属主链与菜单归属判定、点击落点与光标读回检查，以及任务结束时的按键与鼠标键释放兜底。
- `overlay-art.js` 负责把 `draw` 参数（形状、千分坐标、尺寸、颜色、花瓣数）换算成预计算贝塞尔/圆弧笔迹点列；`overlay.js` 管理全屏透明鼠标穿透窗口（`focusable: false`）的懒创建、逐笔播放与中止清空；`overlay.html` 与 `overlay-preload.js` 负责离屏画布缓存和逐笔动画渲染。三者不依赖键鼠注入，急停信号直接清空画布。
- `skills.js` 从成功轨迹提取参数化技能并本地回放；`distill.js` 从成功轨迹构造与线上同源提示的 SFT 样本并校验模板族隔离。
- `ui.js`、`index.html` 和 `style.css` 实现浮条、字幕、设置及确认卡。`preload.js` 隔离渲染进程与系统权限。
- `control.js` 实现可选的本地回环控制服务（`--control-port` 开启，默认关闭）与真实会话桥接；`cli.js` 是纯 Node 命令行客户端（`node src/cli.js --help` 查看用法）；`eval/verify_control_cli.js` 是 `npm test` 会自动调起的离屏 Electron 集成测试，通过真实子进程 `node src/cli.js` 驱动浮条 DOM、确认卡、急停、字幕与密码保护。
- `eval/` 存放合成沙盒离线评测、多模式与换模实测脚本（`scenarios.js`、`sandbox.js`、`run_eval.js`、`verify_modes_live.js`、`verify_model_switch.js` 等），均使用隐藏离屏窗口，不控制真实桌面。

## 变更检查

```powershell
npm test
npm run smoke
```

单元测试模拟网络。smoke 在隐藏 Electron 渲染器中模拟浏览器与编辑器，不向用户桌面注入按键，不打开麦克风。检查切换窗口、过期确认和隐藏字幕。它不能证明某个真实应用兼容。在 shell 已设置 `ELECTRON_RUN_AS_NODE=1` 的环境中，运行 `npm run smoke` 前需去掉该变量（例如 Git Bash 中执行 `env -u ELECTRON_RUN_AS_NODE npm run smoke`），否则 Electron 会以纯 Node 模式启动而报 `app` 未定义。

可选的联机检查需要先在应用里配置已运行的本地转写及视觉服务，测试路径只使用无需密钥的服务。将 AIRPILOT_TEST_DIR 指向可写的独立测试目录，准备名为 scroll.wav 的 16 kHz 单声道 PCM16 合成样本，内容为“往下滚动”。仅在可以向这两端发送测试音频及帮助窗口截图时，设置 AIRPILOT_TEST_REMOTE 为 1 后运行 npm run smoke。测试输出可能包含模型 ID、字幕和截图，请勿加入版本控制。

改动输入路径时同时检查批准后切换目标、旧回复迟到、拒绝、插话与焦点丢失。确保输入前检查仍在本机完成。新增动作应包含允许和拒绝用例。涉及配置、隐私或交互变动时同步更新[连接指南](docs/model-setup.md)、[隐私说明](docs/privacy.md)和应用内帮助。

贡献说明应包含使用场景、复现步骤、已运行的检查、未覆盖的平台和风险。请保留上游许可及署名，见[第三方说明](THIRD_PARTY_NOTICES.md)。