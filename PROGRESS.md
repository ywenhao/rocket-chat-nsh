# 开发进度 · Rocket Chat NSH

[English](README.md) · [简体中文](README.zh-CN.md) · [CI](.github/workflows/ci.yml)

**0.1.0 · 桌面端首版**　参考 Rocket.Chat Desktop 4.20.0 的布局与 Rocket.Chat 9.1 的协议。目标平台为 Linux、macOS 和 Windows。客户端原生渲染，服务端无需改动。

已勾选表示当前实现中可以找到对应功能。平台实测与完整验收单独记录。

## 已实现

- [x] 工作区标签栏、切换与添加账号、窄窗收起侧栏
- [x] 自绘标题栏与窗口按钮，支持拖动、双击、四边和四角缩放、最小化、最大化／还原及退出全屏
- [x] 聊天室搜索、分组折叠、收藏、未读计数、已读请求
- [x] [头像菜单](docs/account.png)与[独立设置弹窗](docs/preferences.png)，分为资料、账号安全和偏好设置，打开时暂停自动已读
- [x] 偏好设置和登录页同步切换跟随系统、亮色或暗色主题，重启恢复上次选择
- [x] 简体中文和英文，首次按系统首选语言选择，登录页和偏好设置可切换，重启恢复手动选择
- [x] 界面、状态、报错、托盘、无障碍标签与示例内容同步切换，自动校验双语词条和占位符
- [x] 主界面 Esc 和窗口关闭按钮隐藏窗口，单击托盘图标恢复。Esc 优先关闭头像菜单或设置弹窗
- [x] 托盘菜单提供当前状态子菜单、显示和退出。头像菜单与托盘同步切换在线、离开、忙碌、离线
- [x] 当前账号自定义状态文字、个人状态推送与重连后刷新，网络连接状态单独显示
- [x] 允许按工作区权限编辑姓名、用户名、昵称、邮箱、个人简介，支持头像预览、上传、HTTPS 链接和重置
- [x] 修改密码并二次输入确认，按服务器要求提交当前密码摘要、验证器动态码或邮箱验证码
- [x] 托盘未读提醒可选小红点（默认）、数字、整个图标闪烁或不显示，选择保存在本机，未读清零时停止闪烁
- [x] 跨账号未读汇总，数字上限 99，悬停查看总数，窗口隐藏时暂停自动已读
- [x] 离线可用的本地体验，与真实工作区隔离
- [x] 服务器路径校验、密码登录、身份复核、按账号退出
- [x] 按工作区和账号隔离连接、当前房间与内存草稿
- [x] 已加入的团队、频道、私有群组和私聊列表
- [x] 历史消息、向前分页、虚拟列表、搜索已加载消息
- [x] 文本收发、表情、复制、编辑本人消息、确认删除
- [x] 会话右上角“更多”菜单与[导出消息面板](docs/export.png)，支持勾选、全选已加载消息或搜索结果、清空、重置和取消
- [x] 通过邮件发送指定消息，支持成员搜索、附加邮箱、主题和缺失收件人提示。按日期打包 HTML 或 JSON 时由服务器将链接发到本人邮箱
- [x] [本地下载](docs/export-en.png)支持 JSON 和 A4 PDF。按房间检查 `mail-messages`，PDF 另查全局 `export-messages-as-pdf`，写入前复核成员身份与权限
- [x] NSH 原生富文本编辑器与消息展示，支持加粗、斜体、删除线、行内代码、代码块、两种列表、引用与网页链接
- [x] Enter 发送、Shift+Enter 换行、去除首尾空白、空消息禁发、输入法组合输入保护、格式草稿恢复
- [x] 原生文件选择与两步上传，单个附件上限 16 MiB
- [x] 私聊、群组、频道实时收发输入和上传状态，输入框下方按活动合并人名，支持显示其他客户端的录制和播放状态
- [x] 图片发送前本地预览、消息缩略图、[加载占位](docs/image-loading.png)、[原位显示](docs/image-loaded.png)、收起展开、按需加载和失败重试
- [x] 按工作区与用户偏好决定图片自动加载和默认折叠，仅请求当前站点直接提供的 PNG、JPEG、GIF 和 WebP，单张预览上限 16 MiB
- [x] DDP 鉴权、当前房间订阅、重连、回声去重和丢失回执查询
- [x] 刷新时合并消息更新与删除，丢弃切换房间前的迟到结果
- [x] 加密房间阻止明文发送
- [x] pnpm 锁文件、Oxlint 类型感知检查、Oxfmt、EditorConfig 和 Git 换行规则
- [x] NSH 应用和 Node 图标脚本各自进行严格 TypeScript 检查
- [x] SVG 源图、Linux 和 Windows 共用图标、macOS 留白图标与生成一致性校验
- [x] [Linux 打包脚本](scripts/package-linux.ts)统一启动器、图标和 AppStream 元数据文件名，CI 检查目录和压缩包
- [x] 三平台 CI 配置，包含质量检查、测试、构建、打包、图标检查和测试包归档

## 待验证和下一步

- [ ] 在获准写入的 Rocket.Chat 9.1 工作区验证登录、收发、撤回、附件、状态同步、头像、资料和密码修改
- [ ] 在已配置邮件服务的工作区验证消息邮件和 ZIP 下载链接送达。加密会话导出依赖端到端解密支持
- [ ] 消息菜单补充无正文附件的说明或标题复制，按工作区角色、编辑和删除时限控制可用操作
- [ ] 复测超长历史、多页断线补拉、多人同时编辑和后台未读一致性
- [ ] 验证 Windows、macOS 实机输入法、缩放、系统外观切换、语言、托盘交互与安装包
- [ ] 验证 GitHub 托管的三个桌面作业，并配置发行签名和公证
- [ ] 系统凭据库、登录恢复、离线消息库和持久发送队列
- [ ] 单点登录、登录时的二次验证及端到端加密互操作
- [ ] 新建或加入会话、线程、回复、表情回应、表格、任务列表等扩展格式与服务器全文检索
- [ ] 原图查看、文件下载、外部对象存储跳转、其他文件类型预览、上传百分比和取消
- [ ] 系统通知、深链接、通话与屏幕共享
- [ ] 多工作区长期运行的内存、断网恢复与退出清理测试

## 已执行的验证

| 条件                      | 结果                                                                                                              | 边界                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 开发工具                  | `pnpm run check` 通过                                                                                             | 类型、Oxlint、Oxfmt 和生成图标一致性                                                                 |
| NSH 0.9.0                 | `nsh check`、`nsh test --release`、`nsh build --release` 通过                                                     | [应用测试](App.test.tsx)和[活动测试](Activity.test.ts)共 66 项，使用合成响应，不依赖真实账号         |
| 导出消息                  | 本地模拟服务核对两种邮件请求、拒绝和部分收件人缺失处理。GTK4 实测 JSON 文件、PDF 图片及中英文文字提取、日历和窄窗 | 无真实邮件发送。NSH 0.9 单次写入上限 8 MiB，PDF 使用原生画布排版并附可提取文字，图片不可用时保留说明 |
| 输入和上传状态            | 验证私聊、群组、频道、排除本人和线程、切房、断线重订阅、慢上传续报、失败清理和 15 秒超时                          | 本地 REST 与 DDP 模拟服务。Linux 发行包另测工作区姓名设置延迟响应                                    |
| 图片预览                  | GTK4 窗口验证带鉴权的图片请求、模糊预览、清晰图原位替换、拒绝访问及损坏图片后的手动重试                           | 使用模拟工作区和合成图片。自动化测试覆盖窄窗口、默认折叠、按需加载和拦截外站请求                     |
| 自绘标题栏                | Linux 发行包验证窗口拖动、双击、最小化、最大化／还原、退出全屏、八个方向缩放、关闭隐藏与托盘恢复                  | 隔离的 X11 和 Openbox 会话。三平台模拟布局检查覆盖窄窗和中英文，Windows 和 macOS 尚未实机验证        |
| Fedora 45，GTK4 原生窗口  | 检查亮暗主题、窗口伸缩、登录、选房和键盘输入                                                                      | [亮色截图](docs/light.png)与[暗色截图](docs/dark.png)来自本地体验                                    |
| 富文本                    | 编辑、引用、链接、列表、代码块、切换房间和失败重试等测试通过，Linux 压缩包实测键盘输入和发送                      | [本地体验截图](docs/rich-text.png)，使用模拟服务检查发送内容，输入法组合输入通过无界面模拟           |
| 中英文切换                | 检查首选语言、非中文回退、手动切换、重启恢复、草稿与登录表单保留、已显示的错误文案和托盘更新                      | [英文亮色](docs/light-en.png)与[英文暗色](docs/dark-en.png)来自本地体验，另测 620 × 475 窄窗         |
| 账号与偏好设置            | 模拟请求覆盖资料差异提交、头像预览和重置、三种身份验证、密码策略、工作区权限限制和账号隔离                        | 未修改真实用户资料或密码                                                                             |
| Linux 发行包              | 解压后在隔离的 X11 和 D-Bus 会话验证四种状态及勾选、显示、单击恢复、退出，620 × 475 下检查设置页面                | 回环 REST 和 WebSocket 服务验证托盘和头像菜单双向同步、本人状态推送、资料保存与当前密码摘要          |
| Linux 托盘                | 验证 Esc 隐藏、单击和菜单恢复、退出、四种托盘模式、隐藏时闪烁、未读清零、数字上限和重启恢复                       | GTK4 精简包，隔离的 X11 和 D-Bus 会话，模拟服务提供未读变化，未覆盖所有桌面面板                      |
| KDE Plasma 托盘           | 闪烁时原图与全透明 PNG 交替，逐像素对比只有 22 × 22 图标区域变化。单击透明位置可恢复主窗口                        | 隔离的 KDE 系统托盘组件，未在 Windows 和 macOS 实测                                                  |
| 回环 REST 和 DDP 模拟服务 | 两个账号之间收发、草稿隔离、重复推送去重、退出通过                                                                | 使用规格库的模拟服务，未操作外部工作区                                                               |
| 临时故障测试              | 丢弃发送响应后通过原消息号找回记录，断开 WebSocket 后恢复订阅并取回期间新增的消息                                 | 单房间小样本，未验证多页缺口                                                                         |
| Linux x86_64 精简包       | 解压打包产物并独立启动，动态依赖中没有 WebKitGTK 和 JavaScriptCore                                                | 预编译开发宿主与精简发行运行器的依赖不同                                                             |
| GitHub Actions            | `actionlint` 本地校验通过                                                                                         | 未在 GitHub 执行                                                                                     |

## 实现入口

- [应用和账号切换](App.tsx) · [导航与登录](src/Navigation.tsx) · [聊天和输入区](src/Chat.tsx) · [Rocket.Chat 富文本转换](src/richText.ts)
- [头像菜单](src/AccountMenu.tsx) · [设置弹窗与偏好](src/Settings.tsx) · [资料、头像和账号安全](src/Profile.tsx)
- [颜色与外观偏好](src/theme.ts) · [原生控件和图标](src/ui.tsx) · [合成示例](src/sample.ts)
- [语言偏好](src/language.ts) · [中文资源](locales/zh-CN.json) · [英文资源](locales/en.json) · [窗口与托盘](src/tray.ts)
- [REST 与 DDP](src/protocol.ts) · [工作区会话与消息合并](src/workspace.ts)
- [房间活动](src/activity.ts) · [图片解析与读取](src/images.ts) · [原生预览](src/ImageAttachment.tsx)
- [导出面板](src/ExportPanel.tsx) · [权限、JSON 和本地保存](src/export.ts) · [PDF 生成](src/exportPdf.ts) · [官方导出面板](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/views/room/contextualBar/ExportMessages/ExportMessages.tsx) · [服务端导出接口](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/server/api/v1/rooms.ts#L1015)
- 官方 Rocket.Chat 9.1 源码参考包括[活动上报](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/lib/UserAction.ts)、[输入框提示](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/views/room/composer/ComposerUserActionIndicator/ComposerUserActionIndicator.tsx)、[图片加载](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/components/message/content/attachments/structure/AttachmentImage.tsx)和[图片附件生成](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/server/meteor-methods/messages/sendFileMessage.ts)
- [图标源文件](assets/icon.svg) · [图标生成和校验](scripts/icons.ts) · [开发命令](package.json)
