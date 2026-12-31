# Rocket Chat NSH

## 开发目标

v1.0 之前是全力开发阶段。功能和交互以官方 Rocket.Chat 客户端为准，协议和数据格式以对应版本的官方服务端为准。无需为旧版 Rocket Chat NSH 额外保留兼容逻辑。官方当前支持的格式仍按官方行为处理。

## NSH 官方 Skills

- 开发、调试、测试或打包 NSH 应用前，先读 [nsh](.agents/skills/nsh/SKILL.md)，按任务查阅其中的 TSX 和工具指南。涉及界面、交互、动效或文案时，先读 [nsh-design-guides](.agents/skills/nsh-design-guides/SKILL.md) 及其[设计指南](.agents/skills/nsh-design-guides/references/design-guides.md)，沿用项目现有组件、主题和 Rocket.Chat 交互约定。
- 两套 Skills 已随仓库提交。若当前会话未自动发现，直接按上面的路径读取。指南可能包含未发布的 API，先核对 `nsh --version` 和项目生成的 `.nsh/types`，再用当前稳定版验证。
- Skills 跟随 [longbridge/nsh 的 main 分支](https://github.com/longbridge/nsh/tree/main/skills)，可独立于运行时更新。升级 NSH 时在仓库根目录执行 `npx skills check -p nsh nsh-design-guides`。有更新时执行 `npx skills update -p nsh nsh-design-guides`，审阅变更并一并提交两个技能目录和 [skills-lock.json](skills-lock.json)。锁文件记录本次同步的提交和内容摘要。
- 保持上游文件原样，项目特有约定写在本文件。两套 Skills 适用 [Apache-2.0 许可证](.agents/skills/LICENSE-APACHE)。

## 新增或修改 rc-native 功能

- 先更新[命令清单](src/nativeCommands.json)。一次性请求用 `"reply"`，持续到显式关闭的任务用 `{"until":"关闭命令名"}`，对应关闭命令用 `"close"`。`"control"` 只用于读取循环直接处理的进程控制命令。
- TS 通过 [nativeRequest](src/nativeBridge.ts) 调用。Rust 的[分发逻辑](native/rc-native/src/main.rs)使用生成的枚举，逐项匹配。保留编译器的穷尽检查，避免通配分支吞掉新命令。
- 异步请求由 `Requests::spawn` 跟踪。回复后仍运行的任务把句柄放入 `DaemonState`，在 `is_idle`、正常关闭和 `shutdown_all` 中处理。用实际任务判断是否空闲，静音、息屏或长时间无消息的连接也可能仍在使用。
- 在[原生测试](native/rc-native/src/lifecycle_tests.rs)为每类新会话提供静默场景，验证存活期间拒绝退出、按清单关闭后允许退出。在[桥接测试](tests/NativeBridge.test.ts)覆盖相关的取消、重连及迟到响应。
- 修改后运行 `pnpm check`、`nsh test --release tests/NativeBridge.test.ts` 和 `cargo test --locked --manifest-path native/rc-native/Cargo.toml`。开发时重启 `pnpm dev` 以重新打包辅助程序。

## 发布约定

- 正式发布只使用 NSH 稳定版。开发环境、桌面 CI 和发布工作流当前使用 0.12.0。通知头像和快捷回复已使用 NSH 原生接口。升级时核对[上游变更和验收记录](TODO.md#nsh-稳定版升级)。
- “发布下版本”“发布一次”“发布小版本”默认递增末位版本号（`patch`），例如 `v0.3.7` → `v0.3.8`。
- 只有用户明确要求发布大版本时才递增主版本号（`major`）。用户明确指定版本号时，以指定值为准。
- 提交信息使用英文。发布时同步更新 `package.json` 和 `nsh.json` 的版本，一次推送 `main` 和对应的 `v*` 标签。仅要求推送时不发版。
