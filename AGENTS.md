# Rocket Chat NSH

## 开发目标

v1.0 之前是全力开发阶段。功能和交互以官方 Rocket.Chat 客户端为准，协议和数据格式以对应版本的官方服务端为准。无需为旧版 Rocket Chat NSH 额外保留兼容逻辑。官方当前支持的格式仍按官方行为处理。

## 新增或修改 rc-native 功能

- 先更新[命令清单](src/nativeCommands.json)。一次性请求用 `"reply"`，持续到显式关闭的任务用 `{"until":"关闭命令名"}`，对应关闭命令用 `"close"`。`"control"` 只用于读取循环直接处理的进程控制命令。
- TS 通过 [nativeRequest](src/nativeBridge.ts) 调用。Rust 的[分发逻辑](native/rc-native/src/main.rs)使用生成的枚举，逐项匹配。保留编译器的穷尽检查，避免通配分支吞掉新命令。
- 异步请求由 `Requests::spawn` 跟踪。回复后仍运行的任务把句柄放入 `DaemonState`，在 `is_idle`、正常关闭和 `shutdown_all` 中处理。用实际任务判断是否空闲，静音、息屏或长时间无消息的连接也可能仍在使用。
- 在[原生测试](native/rc-native/src/lifecycle_tests.rs)为每类新会话提供静默场景，验证存活期间拒绝退出、按清单关闭后允许退出。在[桥接测试](tests/NativeBridge.test.ts)覆盖相关的取消、重连及迟到响应。
- 修改后运行 `pnpm check`、`nsh test --release tests/NativeBridge.test.ts` 和 `cargo test --locked --manifest-path native/rc-native/Cargo.toml`。开发时重启 `pnpm dev` 以重新打包辅助程序。

## 发布约定

- 正式发布只使用 NSH 稳定版。当前已升级至 0.11.1（已含 `#7808` Linux 文本控件释放、`#8005` Wayland 弹层隐藏、`#8041` Wayland 托盘首次激活等修复）；通知操作按钮（`#7798`）与通知图标（`#7834`）留待下一 NSH 稳定小版本（预计 0.12.0）发布后再一次性升级替换 GJS 通知桥接。见 [NSH 稳定版升级](TODO.md#nsh-稳定版升级)。
- “发布下版本”“发布一次”“发布小版本”默认递增末位版本号（`patch`），例如 `v0.3.7` → `v0.3.8`。
- 只有用户明确要求发布大版本时才递增主版本号（`major`）。用户明确指定版本号时，以指定值为准。
- 提交信息使用英文。发布时同步更新 `package.json` 和 `nsh.json` 的版本，一次推送 `main` 和对应的 `v*` 标签。仅要求推送时不发版。
