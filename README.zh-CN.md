# Rocket Chat NSH

[English](README.md) · [开发进度](PROGRESS.md) · [桌面端 CI](.github/workflows/ci.yml)

这是一个非官方 [Rocket.Chat](https://www.rocket.chat/) 桌面客户端。工作区标签、会话列表、聊天记录和输入框都使用 [Native Shell](https://github.com/longbridge/nsh) 原生控件。客户端用 TypeScript 通过 REST 和 WebSocket（DDP）直连服务器，无需嵌入网页。应用代码只用 TS 和 TSX，没有自编写的 Rust 模块。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/light.png" alt="原生桌面客户端的本地体验工作区，顶部为标签和搜索栏，左侧为分组会话，右侧为消息和输入框">
</picture>

[查看亮色界面](docs/light.png) · [查看暗色界面](docs/dark.png)

## 开始使用

从源码运行需要 Node.js 24.15 或更高的 24.x 版本、pnpm 12.29.0 和 [NSH 0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)，在仓库根目录运行以下命令。

```sh
nsh --version
pnpm install --frozen-lockfile
nsh run
```

首次打开会进入**本地体验**。无需联网即可切换房间、试发消息、编辑、删除和切换主题。示例消息只在本机保留到应用退出。

1. 点击顶部 **+** 或 **连接工作区**，填写可信的 Rocket.Chat 服务器地址、用户名或邮箱和密码。地址要保留部署子路径。仅本机回环地址允许使用 HTTP。
2. 在顶部标签栏切换工作区。左侧按收藏、团队、频道和私聊分组。点击房间标题旁的星标可以收藏或取消收藏。
3. 按 Enter 发送，Shift+Enter 换行。连接服务器后可用回形针选择最大 16 MiB 的附件，点击发送后才会上传并确认。服务器可能另有限制。
4. Ctrl+K 快速找会话，Ctrl+F 搜索已加载的消息。macOS 使用 Command 键。悬停消息可查看操作，点击右上角头像可退出当前账号。

## 富文本消息

在[原生富文本编辑器](docs/rich-text.png)中，选中文字后点击工具栏，或先选择格式再输入。支持加粗、斜体、删除线、行内代码、代码块、无序列表、有序列表、引用和链接。窄窗口可横向滚动格式工具栏。点击链接按钮可为选区设置 HTTP 或 HTTPS 地址。

按 **Enter** 发送，按 **Shift+Enter** 换行，在列表中会继续下一项。发送前自动去除消息首尾空白，保留正文中的空格和换行。没有附件时，空消息、纯空白和空的格式块会禁用发送按钮，按 Enter 不会发送。切换房间或发送失败时保留草稿格式。

客户端按 Rocket.Chat 格式发送文本，通过[官方消息解析器](https://www.npmjs.com/package/@rocket.chat/message-parser)读取消息。未支持的标记按原文显示。点击有效网页链接才会交给系统浏览器打开。

## 状态和账号

点击右上角头像打开[账号菜单](docs/account.png)，切换**在线、离开、忙碌、离线**，或选择**自定义状态**填写或清除状态文字。右键托盘图标也能切换这四种状态。两个入口同步显示当前工作区的选择。离线状态仍保留登录和聊天连接。

**资料**和**偏好设置**会打开[独立设置弹窗](docs/preferences.png)。打开弹窗时保留聊天布局和草稿，暂停自动标记已读。

- **资料**可以修改姓名、用户名、昵称、邮箱和个人简介。头像可以从本机选择并预览、填写 HTTPS 图片链接或重置，点击**保存头像**才提交。支持 8 MiB 以内的 PNG、JPEG、GIF 和 WebP 图片，工作区可另设限制。
- **账号安全**可以修改密码。输入并确认新密码，提交后按工作区要求提供当前密码、验证器动态码或邮箱验证码。客户端按工作区公开的策略限制编辑，服务器进行最终校验。
- **偏好设置**可以切换本机语言、主题和托盘未读提醒。登录后，头像菜单底部的**退出**只退出当前账号。

本地体验可以试用状态和偏好设置。资料和密码需要登录工作区后才能修改。

## 语言、外观与托盘

首次启动时，系统首选语言为中文（含繁体中文）时使用**简体中文**，其余语言使用**英文**。点击右上角头像进入**偏好设置**，或在登录页右上角选择 **简体中文** 或 **English**。切换立即生效，本机会记住选择。切换时保留草稿和已填的登录信息。内置示例随语言切换，服务器上的消息、频道名和文件名保留原文。

点击右上角头像，在**偏好设置 → 主题色**中切换外观。显示器、太阳和月亮依次对应**跟随系统、亮色、暗色**。默认跟随系统。登录页的主题按钮与这里同步，重启后保留选择。

工作区标签栏兼作标题栏。Linux、Windows 和 macOS 共用右上角的最小化、最大化／还原和关闭按钮。拖动标签栏空白处移动窗口，双击执行系统的标题栏双击操作。普通窗口可以拖动四边和四角调整大小。

在主界面按 **Esc** 或点击窗口关闭按钮会隐藏窗口，程序继续运行并保留连接和草稿。打开头像菜单或设置弹窗时，**Esc** 先关闭菜单或弹窗。单击托盘图标或在托盘菜单选择**显示**可恢复窗口。选择托盘菜单的**退出**会结束程序。Linux 桌面需支持 StatusNotifierItem，GNOME 用户可启用 AppIndicator 扩展。

点击右上角头像，在**偏好设置 → 托盘未读提醒**中选择显示方式。默认使用**小红点**，切换后立即生效并保存在本机。

| 选项   | 有未读时的托盘图标                                                     |
| ------ | ---------------------------------------------------------------------- |
| 小红点 | 显示一个红点。                                                         |
| 数字   | 汇总所有账号的未读数，最多显示 99。只有提醒、没有数量时显示红点。      |
| 闪烁   | 应用图标与全透明图片交替，保留托盘位置和点击操作。未读清零后图标常亮。 |
| 不显示 | 保留普通图标，悬停时也不显示未读信息。                                 |

前三种模式可悬停查看实际未读数。切换模式不影响会话列表和工作区标签的未读标记。窗口隐藏期间收到的消息不会自动标为已读。

## 数据和兼容性

当前版本以 Rocket.Chat 9.1 协议为目标。密码、会话令牌、消息和分房间草稿只在内存中处理，重启后需要重新登录。如需撤销服务器会话，请先在头像菜单点击**退出**。加密房间禁止发送明文。单点登录、登录时的二次验证、离线数据库和通话尚未完成，详见[开发进度和验证范围](PROGRESS.md)。

Linux 下 NSH 预编译开发宿主会加载 GTK 4 和 WebKitGTK 6 运行库。Fedora 对应软件包为 `gtk4`、`webkitgtk6.0` 和 `javascriptcoregtk6.0`。具备 GTK 开发依赖时，NSH 可以为这个纯原生应用构建不链接网页引擎的精简 Linux 运行器。

## 开发与打包

开发环境与上面的源码运行环境相同。消息解析器随应用打包，安装包无需 Node.js 或 pnpm 即可运行。

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm build
```

| 命令                                | 用途                                                        |
| ----------------------------------- | ----------------------------------------------------------- |
| `pnpm run check`                    | 执行和 CI 一致的质量检查，不改写源码                        |
| `pnpm typecheck`                    | 生成 NSH 类型声明，检查应用与测试，再单独检查 Node 图标脚本 |
| `pnpm lint` / `pnpm lint:fix`       | 使用 Oxlint 进行类型感知检查，或应用安全修复                |
| `pnpm format:check` / `pnpm format` | 使用 Oxfmt 检查格式，或直接格式化文件                       |
| `pnpm icons:check` / `pnpm icons`   | 检查或重新生成 [nsh.json](nsh.json) 引用的 PNG 图标         |

新克隆的仓库先运行一次 `pnpm typecheck`，让 NSH 在 `.nsh/` 生成类型声明，再单独运行 lint 或使用编辑器诊断。[EditorConfig](.editorconfig) 和 [Git 属性](.gitattributes) 统一不同操作系统的文本格式。

界面文案同时维护[简体中文](locales/zh-CN.json)和[英文](locales/en.json)两套资源。NSH 根据词条生成类型声明，自动化测试检查缺失词条、空译文和占位符差异。

修改 [SVG 图标源文件](assets/icon.svg) 后运行 `pnpm icons`，将源文件和生成的两张 PNG 一起提交。Linux 和 Windows 共用完整图标，macOS 在 1024 像素的透明画布上居中放置 824 像素的图案。

在相应的桌面系统上执行打包命令。

| 系统    | 命令                                      |
| ------- | ----------------------------------------- |
| Linux   | `pnpm package:linux`                      |
| macOS   | `nsh package --target macos --out dist`   |
| Windows | `nsh package --target windows --out dist` |

[Linux 打包脚本](scripts/package-linux.ts)会在应用目录和压缩包内生成 `rocketchatnsh.desktop`、`rocketchatnsh.png` 和 `rocketchatnsh.metainfo.xml`，保留原有 GTK 应用 ID 和窗口类名。

[GitHub Actions](.github/workflows/ci.yml) 通过 [native-shell/setup-nsh](https://github.com/native-shell/setup-nsh) 安装固定版本。质量检查通过后，三个平台分别执行无界面测试、构建和桌面打包，核对平台图标后再上传测试压缩包。测试包没有配置面向公开分发的签名或公证。
