# NSH 上游反馈跟进与 `nshm` 能力评估

> 2026-12-29 核对 · 当前基准为 NSH `0.11.1`（稳定版预构建运行器）和独立伴随进程 [`native/rc-native`](../native/rc-native) · [上游修复与验收进度](../TODO.md#nsh-稳定版升级)

本文跟踪向上游 `longbridge/nsh` 提交的 [#8110](https://github.com/longbridge/nsh/issues/8110)、[#8111](https://github.com/longbridge/nsh/issues/8111)（以及此前 [#7722](https://github.com/longbridge/nsh/issues/7722)）的维护者回复，系统梳理官方 [`nshm`（NSH Modules）](https://github.com/longbridge/nsh/blob/main/website/docs/nshm.md) 提供的能力、与本项目现有功能的对照关系以及分阶段演进路线。

---

## 一、上游维护者回复摘要与本项目跟进结论

| Issue                                                                                                             | 上游回复要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 本项目跟进动作                                                                                                                                                                                                                                                                                                                                                                                                         | 当前状态                            |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| [#8110](https://github.com/longbridge/nsh/issues/8110#issuecomment-8113359155)<br>全局未捕获异常 / Promise 拒绝   | **已关闭（`not planned`，不新增 JS 全局钩子）**；官方[调试文档](https://github.com/longbridge/nsh/blob/main/website/docs/dev-server-and-debugging.md#log-files-and-levels-on-the-desktop)定稿两种方案：<br>1. 桌面打包应用已自动将未捕获异常、未处理拒绝（含消息与堆栈）和 Rust panic 写入滚动日志 `process.logFile`（5 MB 轮转保留 3 份；`nsh run`/`nsh test`/移动端下为 `null`），应用在启动或诊断时读取并脱敏即可；<br>2. 若需实时逐条拦截（含移动端），可在应用自己的 Rust `nshm` `#[native_module]` 中安装 `log::set_logger`。 | **已按方案 1 落地**：在 [`src/logger.ts`](../src/logger.ts) 新增 `parseRuntimeLogErrors` / `syncRuntimeLogFile`，在启动与打开诊断中心、复制/导出日志及生成匿名计数时读取 `process.logFile`（含 `app.1.log` 轮转），按持久化 `(time, count)` 水位去重并全部经 `sanitizeLogText` 脱敏，同时在 [`src/DiagnosticsDialog.tsx`](../src/DiagnosticsDialog.tsx) 增加「定位运行日志」入口。方案 2 纳入后续 `ext/` `nshm` 路线。 | ✅ 已结案落地并补齐测试（`LOG-05`） |
| [#8111](https://github.com/longbridge/nsh/issues/8111#issuecomment-8085850374)<br>每源 TLS 证书 / mTLS / 代理认证 | **已关闭（不纳入核心）**。核心 `fetch`/`websocket` 仅面向跨平台 GUI 通用需求，继续复用 OS 根证书与系统代理；维护者明确建议通过 Rust **`nshm`** 自建基于 `rustls` 的 HTTP/WebSocket 客户端（按工作区隔离校验器、私钥、客户端证书、代理认证和取消函数），如 `nshm` 本身存在阻碍可另开 Issue。                                                                                                                                                                                                                                         | **短期保持现状，中期对齐 `ext/` `nshm`**：本项目已通过纯 Rust [`native/rc-native`](../native/rc-native)（`rustls` + `tokio-tungstenite`）实现全部每源 TLS/mTLS/代理功能并抽象在 [`src/nativeBridge.ts`](../src/nativeBridge.ts)（`NativeTransport`）之后。待下一 NSH 稳定版升级窗口再评估整体迁入进程内 `ext/` `nshm`。                                                                                                | 📝 已记录路线，持续沿用 `rc-native` |
| [#7722](https://github.com/longbridge/nsh/issues/7722)<br>屏幕与窗口采集                                          | 维护者同样明确该类桌面原生媒体能力通过独立 `nshm` 扩展，不进入 NSH 核心。                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 已先以 `native/rc-native` 的 `screen`（`x11rb` / `zbus`）与 `media`（`str0m` / LiveKit）落地，后续随 `#8111` 同步迁入进程内 `ext/` `nshm`。                                                                                                                                                                                                                                                                            | 📝 与 `#8111` 统一并轨              |

---

## 二、`nshm` 核心能力概览

依据上游 [`website/docs/nshm.md`](https://github.com/longbridge/nsh/blob/main/website/docs/nshm.md) 与本地 `nsh 0.11.1` CLI：

1. **两种模块形态**：
   - **Rust `nshm`**：普通 Cargo library crate，在根部提供 `#[native_module("<specifier>")]`，可向 TSX 导出原生组件（`#[component]`）、模块函数（`#[module]`）和带生命周期句柄的对象类（`#[class]` + `dispose()`），并自动生成 `.nsh/types/<crate>.d.ts` 供 `nsh check` 做静态类型检查。
   - **TSX `nshm`**：纯 TSX 包，直接打入前端 bundle，无需 Rust 工具链。
2. **应用内私有 Rust 模块（`ext/` 约定）**：
   - 保持项目根目录为 TSX 应用，把应用专属 Rust crate 放在 `ext/<name>/`，在 `nsh.json` `"dependencies"` 中以 `"path"` 引用并由 `nsh.lock` 锁定；共享编译产物缓存在 `~/.nsh/builds`，并支持 `nsh vendor --offline` 离线构建与 `nsh compat check` API 兼容检查。
   - 异步函数（`pub async fn`）直接向 TSX 返回 `Promise`，阻塞任务用 `blocking(...)` 移出 UI 线程，无需子进程 IPC 或 JSON/Base64 序列化。
3. **系统 UI、文件与打包元数据钩子**：
   - 安全路径校验 `sys.readable_file(path)`（与 `capabilities.fs.read` 一致）；
   - 原生窗口与视图锚点：`nsh_platform_linux::presenting_window()`（`gtk::Window`）、`nsh_platform_windows::presenting_window()`（`HWND`）、`nsh_platform_macos::presenting_view()`、`run_on_main_thread`；
   - `Cargo.toml` 内 `[package.metadata.nsh]` 自动合并 macOS/iOS `Info.plist`、本地化文案与 `entitlements`（如摄像头、麦克风、录屏权限声明）；
   - `nsh.json` 支持 `"targets": ["macos", "windows", ...]` 按平台裁剪 Rust 编译，并用 `"resolve.alias"` 或动态 `import()` 处理未链接平台。
4. **日志拦截钩子**：
   - 在 `#[native_module]` 初始化时注册 `log::set_logger` 即可在进程内实时截获全部 Rust 与 JS 日志（含 `target = "js"` 的未捕获异常、未处理 Promise 拒绝及 `panic`）。
5. **官方扩展库 `nsh-extra`**（按 Cargo feature 启用）：
   - `camera`、`location`、`photos`、`push`、`share`、`speech` 六个模块。

---

## 三、`nsh-extra` 与本项目功能对照

| `nsh-extra` Feature       | 平台支持                                        | 本项目是否需要        | 说明                                                                                                                                  |
| ------------------------- | ----------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `camera`                  | iOS、Android                                    | ❌ 不需要             | 桌面端 `available()` 为 `false`；桌面视频录制与会议走桌面摄像头采集。                                                                 |
| `location`                | macOS、Windows、iOS、Android、Web（不含 Linux） | ❌ 不需要（有意关闭） | 见 [`TODO.md`](../TODO.md) `C05`：位置消息明确由用户手填经纬度并确认，不读取设备定位以减少权限与隐私暴露。                            |
| `photos` / `PhotosPicker` | 仅 iOS                                          | ❌ 不需要             | 桌面端使用核心 `Picker.pickImages`/`pickFiles`、剪贴板粘贴与拖放上传。                                                                |
| `push`                    | iOS、Android                                    | ❌ 不需要             | 桌面端基于 DDP 长连接 + `Notifications.show` 实现实时通知。                                                                           |
| `share`                   | macOS、Windows、iOS、Android、Web（不含 Linux） | 🟡 可选增强（P2）     | 若后续启用 Rust `nshm` 构建，可仅对 `targets: ["macos", "windows"]` 启用，在消息菜单或下载项提供系统分享面板；Linux 保持复制/另存为。 |
| `speech`                  | macOS、Windows、iOS、Android、Web（不含 Linux） | 🟡 可选增强（P2）     | 若后续启用 Rust `nshm` 构建，可仅对 `targets: ["macos", "windows"]` 在输入栏提供语音听写转文字入口（与 `C01` 语音消息互补）。         |

---

## 四、本项目现有原生与外部能力向 `nshm` 的映射清单

### 1. 当前独立伴随进程 [`native/rc-native`](../native/rc-native)（高优先迁移候选）

目前 `rc-native` 以 `asset:/rc-native[.exe]` 随包分发，经 [`src/nativeBridge.ts`](../src/nativeBridge.ts) 的 stdin/stdout JSON-RPC 通信。TS 与 Rust 共用[命令及生命周期清单](../src/nativeCommands.json)。连续 60 秒无活动后，TS 请求 `idle-check`，Rust 核对异步任务和长期会话。确认期间若有新活动，原确认失效。

迁移到进程内 `ext/rc-native` 时应保留[生命周期测试](../native/rc-native/src/lifecycle_tests.rs)，并将进程退出检查改为对应资源的释放检查。各模块的迁移收益如下。

| 现有模块与命令                                                                                          | 本项目调用入口                                                                                                                  | 迁入 `ext/` `nshm` 后的直接收益                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **企业 TLS / mTLS / 代理**<br>`tls-inspect`、`http-request`、`ws-open`、`ws-send`、`ws-close`、`cancel` | [`src/certificates.ts`](../src/certificates.ts)、[`src/protocol.ts`](../src/protocol.ts)                                        | 直接响应 `#8111` 维护者建议：免除每条 HTTP/WS 报文的 JSON + Base64 编解码与子进程 1 MiB 管道背压；可用 `#[class]` 管理每工作区连接池与取消令牌，私钥与信任决策留在宿主进程可控边界内。                             |
| **屏幕与窗口采集**<br>`screen-list`、`screen-frame`                                                     | [`src/screen.ts`](../src/screen.ts)                                                                                             | 直接响应 `#7722`：可直接接入 `presenting_window()` 与平台原生采集 API（Linux `x11rb`/`zbus`、macOS `ScreenCaptureKit` 替代 `screencapture` CLI、Windows WGC/DXGI 替代 PowerShell GDI），降低共享帧延迟与内存拷贝。 |
| **WebRTC 通话 & LiveKit 会议**<br>`rtc-*`（12 项）、`livekit-join`                                      | [`src/conference.ts`](../src/conference.ts)、[`src/mediaCall.ts`](../src/mediaCall.ts)、[`src/Meeting.tsx`](../src/Meeting.tsx) | `str0m` / LiveKit 远端视频与屏幕帧不再经 stdout 行协议做 Base64 传输；可通过 `[package.metadata.nsh.macos]` 自动注入摄像头/麦克风/录屏权限描述与 entitlements。                                                    |
| **实时运行时日志捕获**（`#8110` 方案 2）                                                                | [`src/logger.ts`](../src/logger.ts)                                                                                             | 在 `#[native_module]` 安装 `log::set_logger` 实时接收 `js` 未捕获异常、未处理 Promise 拒绝和 `panic`，在保留 `process.logFile` 的同时无需等文件轮询即可实时计数与入环形缓冲。                                      |

### 2. 当前外部 CLI / 系统工具（`nsh.json` `capabilities.process.execute`）

| 外部工具                                                                                                                                  | 现有用途与源码                                                                                                                                                        | 建议归属                        | 理由                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usr/bin/gjs`                                                                                                                            | Linux D-Bus 通知按钮、头像及关闭回调（[通知桥接](../src/desktopAlerts.ts)）                                                                                           | **NSH 核心升级**（无需 `nshm`） | 稳定版提供 `icon` 和 `actions` 后验证原生通知。NSH [不计划统一关闭事件](https://github.com/longbridge/nsh/issues/7720#issuecomment-8023868277)，应用自行清理通知目标。 |
| `/usr/bin/sqlite3`                                                                                                                        | Linux 按账号离线关系型数据库（[`src/offline.ts`](../src/offline.ts)）                                                                                                 | **迁入 `ext/` `nshm`（P1）**    | 引入 `rusqlite`（bundled）后可在 Linux / macOS / Windows 三平台统一提供关系型离线库，不再依赖系统 CLI，且免去每次查询创建子进程（与官方 `Disktree` 范例一致）。        |
| `/usr/bin/secret-tool`                                                                                                                    | Linux Secret Service 登录令牌安全存储（[`src/nativeTools.ts`](../src/nativeTools.ts)）                                                                                | **迁入 `ext/` `nshm`（P1）**    | 在 `nshm` 中封装跨平台凭据库（Linux Secret Service、macOS Keychain、Windows Credential Manager），一次补齐三平台系统密钥环并消除 `secret-tool` 子进程依赖。            |
| `/usr/bin/curl`、`curl.exe`                                                                                                               | 大于 8 MiB 附件断点续传与证书回退（[`src/transfers.ts`](../src/transfers.ts)）                                                                                        | **迁入 `ext/` `nshm`（P1）**    | 与企业 TLS `nshm` 共用同一套 `rustls` 流式下载器，天然支持企业自签 CA/mTLS/代理下的大文件断点续传，同时移除外部 `curl` 依赖。                                          |
| `/usr/bin/gdbus`                                                                                                                          | Linux 锁屏/休眠监听（[`src/idle.ts`](../src/idle.ts)）与桌面监控（[`src/tray.ts`](../src/tray.ts)）                                                                   | **迁入 `ext/` `nshm`（P2）**    | 用 `zbus`（Linux）+ macOS `NSWorkspace` + Windows 电源事件替换常驻 `gdbus` 子进程，把锁屏/休眠自动离开能力扩展至三平台。                                               |
| `/usr/bin/ffmpeg`、`/usr/bin/pactl`、`/usr/bin/paplay`                                                                                    | 音视频设备枚举、采集与试听（[`src/devices.ts`](../src/devices.ts)、`rc-native`）                                                                                      | **视媒体栈演进评估（P2）**      | 后续可逐步引入纯 Rust 音频/摄像头采集（如 `cpal` 等）降低外部二进制依赖，避免影响跨平台稳定性。                                                                        |
| `/usr/bin/hunspell`                                                                                                                       | 输入框拼写检查（[`src/composerTools.ts`](../src/composerTools.ts)）                                                                                                   | **可选迁入 `nshm`（P2）**       | 可按平台对接 macOS `NSSpellChecker` / Windows `ISpellChecker` 或内嵌词典。                                                                                             |
| `pdfinfo`、`pdftoppm`                                                                                                                     | PDF 逐页预览（[`src/pdfPreview.ts`](../src/pdfPreview.ts)）                                                                                                           | **暂保留 CLI（P3）**            | 缺工具时已有优雅降级另存为；若未来去除 Poppler 依赖，可在 `nshm` 按平台对接 PDFKit / WinRT PDF 或纯 Rust 渲染器。                                                      |
| `/usr/bin/xrandr`、`/usr/bin/xprop`、`xdg-mime`、`update-desktop-database`、`/usr/bin/plutil`、`reg.exe`、`/usr/bin/gio`、`/usr/bin/open` | 协议注册、默认浏览器启动与低频桌面查询（[`src/phone.ts`](../src/phone.ts)、[`src/ExternalLinks.tsx`](../src/ExternalLinks.tsx)、[`src/screen.ts`](../src/screen.ts)） | **保留系统调用**                | 属低频 OS 集成操作，直接调系统工具最稳妥；其中 `xrandr`/`xprop` 在 `rc-native` 的 `x11rb` 中已有替代基础。                                                             |

---

## 五、当前暂不立即切换为 `ext/` `nshm` 的工程原因

虽然 `nshm` 是中长期最契合 NSH 架构的方向，但当前（NSH `0.11.1`）**保持独立伴随进程 `native/rc-native` + 官方预构建运行器**仍是更稳妥的工程选择：

1. **打包链路与 macOS 双架构跨编译约束**：一旦在 `nsh.json` 引入任何 Rust `nshm`，`nsh package` / `nsh run` / `nsh test` 将脱离官方预构建运行器，改为在开发机和 CI 中从源码编译整个 NSH 宿主二进制。本项目当前发布工作流（[`.github/workflows/release.yml`](../.github/workflows/release.yml)）在单台 `macos-15-intel` 上通过官方预构建 `nsh-macos-arm64.tar.gz` + `NSH_RUNTIME` 同时产出 `macos-arm64` 与 `macos-x64`（避开 GitHub 托管 macOS ARM64 runner 配额与超时），改用 `nshm` 前必须先单独验证单机跨架构链接整个 NSH 宿主或重新评估 macOS ARM64 runner 方案。
2. **与 NSH 稳定小版本升级同步**。Rust `nshm` 的 `nsh-core` 依赖版本与运行器绑定。按[发布约定](../AGENTS.md#发布约定)使用稳定版，在包含通知操作按钮与图标的版本上评估迁入 `ext/` 的成本。托盘恢复修复 [#8675](https://github.com/longbridge/nsh/pull/8675) 单独跟踪，升级时核对实际发行说明。
3. **当前已预留平滑迁移边界**：所有原生调用已统一收敛在 [`src/nativeBridge.ts`](../src/nativeBridge.ts) 的 `NativeTransport` 接口之后；未来切入 `ext/rc-native` 时，可先提供进程内 `nshm` 传输实现再逐步替换为强类型直接调用，TS 业务代码改造成本低。

---

## 六、分阶段落地计划

1. **阶段 0（当前 · NSH `0.11.1`，已完成）**
   - NSH `0.11.1` 已验证 `#7808` 输入法控件释放、`#8005` 弹层隐藏与 `#8041` 普通托盘恢复。最小化后再隐藏的情况仍需[单独复测](../TODO.md#窗口与托盘)。
   - `#8110`：通过 `process.logFile`（含 `app.1.log` 轮转）落地运行时未捕获异常、未处理 Promise 拒绝与 Rust panic 的脱敏采集、匿名计数和「定位运行日志」按钮。
   - `#8111` & `#7722`：继续通过 `native/rc-native` 伴随进程交付企业 TLS/mTLS/代理、无 GJS 屏幕采集与 WebRTC/LiveKit，维持预构建运行器与三平台 CI 稳定。
2. **阶段 1（稳定版包含通知操作按钮与图标后）**
   - 核对 [#7798](https://github.com/longbridge/nsh/pull/7798) 和 [#7834](https://github.com/longbridge/nsh/pull/7834) 的接口。在无 GJS 的 Linux 环境和 Windows 上完成[通知验收](../README.zh-CN.md#linux-上的-gjs-运行依赖)，确认无关闭回调时仍能清理目标，再替换通知桥接并移除 `/usr/bin/gjs` 执行许可。
   - 在独立分支做 `ext/rc-native` `nshm` PoC，验证 Linux / Windows / macOS（arm64 + x64）构建耗时、产物体积与 `nsh test` 表现；若遇到 `nshm` 能力或跨平台打包阻碍，按维护者在 `#8111` 的指引向上游提 Issue。
3. **阶段 2（PoC 验证通过后）**
   - **P0**：将 `rc-native`（TLS/mTLS/代理、屏幕采集、WebRTC/LiveKit）与 `log::set_logger` 实时异常捕获迁入 `ext/rc-native` `nshm`，移除伴随进程 IPC 与 Base64 帧拷贝。
   - **P1**：在 `ext/` 补齐跨平台 SQLite 离线库（替代 `sqlite3`）、三平台系统凭据库（替代 `secret-tool`）与企业 TLS 断点下载（替代 `curl`）。
   - **P2**：按需迁入三平台锁屏/休眠监听（替代 `gdbus`）、系统拼写检查及 `nsh-extra` 的 `share`/`speech`（仅 `targets: ["macos", "windows"]`）。
