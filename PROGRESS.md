# 开发进度 · Rocket Chat NSH

[English](README.md) · [简体中文](README.zh-CN.md) · [功能清单](TODO.md) · [CI](.github/workflows/ci.yml)

**0.1.0 · 桌面端首版**　参考 Rocket.Chat Desktop 4.20.0 的布局与 Rocket.Chat 9.1 的协议。目标平台为 Linux、macOS 和 Windows。客户端原生渲染，服务端无需改动。

已勾选表示当前实现中可以找到对应功能。平台实测与完整验收单独记录。

## 已实现

- [x] 工作区标签栏、切换与添加账号、窄窗收起侧栏
- [x] 多工作区登录会话持久化与重启恢复（恢复当前工作区及上次打开的房间；离线/临时故障保留会话，401 失效提示并清理，退出登录立即清除令牌，不保存密码）
- [x] 原生桌面系统通知（`stream-notify-user` 实时通知流、去重、忙碌勿扰与前台当前房间静默、加密消息隐私保护、偏好开关与预览开关、点击聚焦对应工作区/房间/线程、`Notifications.setBadge` 角标同步）
- [x] 其他成员真实头像（消息列表与单人私聊同源鉴权加载、200 条有界缓存与 `updateAvatar` 实时刷新）
- [x] 新建单人/多人私聊、创建公开/私有/只读频道、浏览并加入公开频道（含加入口令重试）及在会话信息内确认后退出频道或关闭私聊
- [x] 非图片文件附件卡片同源鉴权下载（保存至下载目录、文件名净化、冲突重命名、8 MiB 限制、取消/重试/复制路径）与已加载图片原生大图弹窗（缩放与另存）
- [x] 引用回复（悬停引用、引用横幅、官方链接格式、引用块展示与点击回跳高亮/缺失提示）与线程侧栏（线程列表、线程详情回复、`tshow` 同时发到频道、关注/取消关注、独立草稿与实时线程消息分流）
- [x] `@` 成员（含 `@all`/`@here`）与 `#` 频道原生自动补全浮层（支持键盘上下选择、Enter/Tab 填入继续输入与 Esc 仅收起浮层）
- [x] 自绘标题栏与窗口按钮，支持拖动、双击、四边和四角缩放、最小化、最大化／还原及退出全屏
- [x] 聊天室搜索、分组折叠、收藏、未读计数、已读请求
- [x] [头像菜单](docs/account.png)与[独立设置弹窗](docs/preferences.png)，分为资料、账号安全和偏好设置，打开时暂停自动已读
- [x] 偏好设置和登录页同步切换跟随系统、亮色或暗色主题，重启恢复上次选择
- [x] 简体中文和英文，首次按系统首选语言选择，登录页和偏好设置可切换，重启恢复手动选择
- [x] 界面、状态、报错、托盘与无障碍标签同步切换，自动校验双语词条和占位符
- [x] 主界面 Esc 和窗口关闭按钮隐藏窗口，单击托盘图标恢复。Esc 优先关闭头像菜单或设置弹窗
- [x] 托盘菜单提供当前状态子菜单、显示和退出。头像菜单与托盘同步切换在线、离开、忙碌、离线
- [x] 当前账号自定义状态文字、个人状态推送与重连后刷新，网络连接状态单独显示
- [x] 允许按工作区权限编辑姓名、用户名、昵称、邮箱、个人简介，支持头像预览、上传、HTTPS 链接和重置
- [x] 修改密码并二次输入确认，按服务器要求提交当前密码摘要、验证器动态码或邮箱验证码
- [x] 托盘未读提醒可选小红点（默认）、数字、整个图标闪烁或不显示，选择保存在本机，未读清零时停止闪烁
- [x] 跨账号未读汇总，数字上限 99，悬停查看总数，窗口隐藏时暂停自动已读
- [x] 启动直接进入工作区登录页，已移除内置模拟演示数据与死代码
- [x] 服务器路径校验、密码登录、身份复核、按账号退出
- [x] 按工作区和账号隔离连接、当前房间与内存草稿
- [x] 已加入的团队、频道、私有群组和私聊列表
- [x] 历史消息、向前分页、虚拟列表、搜索已加载消息
- [x] 消息表情回应（快捷回应栏、消息下方回应胶囊与回应成员提示、实时双向同步）
- [x] 消息置顶/取消置顶与置顶列表、消息星标/取消星标与星标列表、消息转发弹窗、复制永久链接、从此消息标为未读，以及复制附件文案回退和编辑/删除权限与时限校验
- [x] 房间服务端全文搜索面板（`chat.search` 分页与定位）、房间成员列表面板（筛选与分页）及用户资料卡弹窗（真实头像、在线状态、角色、简介与一键私聊）
- [x] 剪贴板粘贴图片与拖放本地文件到聊天区上传（含拖放提示与 16 MiB 校验）
- [x] 进入未读房间时展示未读横幅与新消息分隔线，支持一键跳到首条未读或标为已读
- [x] 按工作区隔离的离线消息缓存（断网重启可离线浏览已同步房间和消息，不存加密正文，退出与 401 自动清理，偏好支持手动清除）
- [x] 登录二次验证（TOTP 验证器码与邮件验证码、重发与重试）与工作区外部 SSO/OAuth 服务探测
- [x] 空闲自动离开与活动恢复（偏好可配置关闭 / 5 / 10 / 15 / 30 分钟，严格保留手动忙碌/离线状态）
- [x] 实时接收 DDP `deleteMessage` 撤回事件，其他端删除消息后立即同步移除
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
- [x] 拆分 [CI](.github/workflows/ci.yml)（日常质量检查与三平台测试）与 [Release](.github/workflows/release.yml)（仅 `v*` 标签触发三平台四架构打包、`git-cliff` 自动发布说明与 GitHub Release），并提供 `pnpm release`（`bumpp`）一键改版本、提交与打标签

## 待验证和下一步

在[功能清单](TODO.md)中逐项跟踪已实现的操作、剩余功能和[已知问题](TODO.md#已知问题)。完成一项就勾选对应行，实测结果记录在下表。[平台验收](TODO.md#平台验收)和[端到端验收](TODO.md#端到端验收)分别跟踪安装包、真实工作区及跨设备验证。

## 已执行的验证

| 条件                      | 结果                                                                                                                                                                                                              | 边界                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 开发工具                  | `pnpm run check` 和本地 `actionlint` 校验通过                                                                                                                                                                     | 类型、Oxlint、Oxfmt 和生成图标一致性                                                                                                                                                                    |
| Linux · NSH 0.9 / 0.10    | `nsh check`、`nsh test --release`、`nsh build --release` 通过                                                                                                                                                     | [应用测试](App.test.tsx)和[活动测试](Activity.test.ts)共 90 项，覆盖 P0 与全部 P1 功能                                                                                                                  |
| P0 / P1 核心聊天与桌面    | 覆盖会话恢复、系统通知、他人头像、房间增删、附件下载、引用/线程、`@`/`#`补全，以及 P1 表情回应、置顶/星标/转发、服务端搜索、成员与资料卡、未读跳转、粘贴/拖放上传、离线缓存、登录 2FA/SSO 与自动离开              | 90 项自动化测试与 Podman 真实 Rocket.Chat 9.1.0 后端 P0（9 组）+ P1（3 组）实时端到端验收全部通过；Windows/macOS 实机验收待补                                                                           |
| Podman 真实后端验收       | rootless Podman 部署 Rocket.Chat 9.1.0 + MongoDB 8.0 + Mailpit，P0（9 组）+ P1（3 组）全量实时 E2E 全通过，实测 Mailpit 邮件、下载字节、真实头像、回应/置顶/星标/转发/搜索/成员/未读/粘贴拖放/离线缓存与 DDP 推送 | 实测定位并修复 3 处兼容缺陷：`channels.join` `error-code-required`、`/avatar/` 同源 Cookie、`attachments` 纯附件消息误标系统消息；无界面测试不支持 `OffscreenCanvas` PDF 渲染（PDF 仍以 GTK4 实测为准） |
| 导出消息                  | 本地模拟服务核对两种邮件请求、拒绝和部分收件人缺失处理。GTK4 实测 JSON 文件、PDF 图片及中英文文字提取、日历和窄窗                                                                                                 | 无真实邮件发送。NSH 0.9 单次写入上限 8 MiB，PDF 使用原生画布排版并附可提取文字，图片不可用时保留说明                                                                                                    |
| 输入和上传状态            | 验证私聊、群组、频道、排除本人和线程、切房、断线重订阅、慢上传续报、失败清理和 15 秒超时                                                                                                                          | 本地 REST 与 DDP 模拟服务。Linux 发行包另测工作区姓名设置延迟响应                                                                                                                                       |
| 图片预览                  | GTK4 窗口验证带鉴权的图片请求、模糊预览、清晰图原位替换、拒绝访问及损坏图片后的手动重试                                                                                                                           | 使用模拟工作区和合成图片。自动化测试覆盖窄窗口、默认折叠、按需加载和拦截外站请求                                                                                                                        |
| 自绘标题栏                | Linux 发行包验证窗口拖动、双击、最小化、最大化／还原、退出全屏、八个方向缩放、关闭隐藏与托盘恢复                                                                                                                  | 隔离的 X11 和 Openbox 会话。三平台模拟布局检查覆盖窄窗和中英文，Windows 和 macOS 尚未实机验证                                                                                                           |
| Fedora 45，GTK4 原生窗口  | 检查亮暗主题、窗口伸缩、登录、选房和键盘输入                                                                                                                                                                      | [亮色截图](docs/light.png)与[暗色截图](docs/dark.png)（历史演示截图）                                                                                                                                   |
| Linux 富文本              | 编辑、引用、链接、列表、代码块、切换房间和失败重试等测试通过，Linux 压缩包实测键盘输入和发送                                                                                                                      | [富文本截图](docs/rich-text.png)，使用模拟服务检查发送内容，输入法组合输入通过无界面模拟                                                                                                                |
| 中英文切换                | 检查首选语言、非中文回退、手动切换、重启恢复、草稿与登录表单保留、已显示的错误文案和托盘更新                                                                                                                      | [英文亮色](docs/light-en.png)与[英文暗色](docs/dark-en.png)（历史演示截图），另测 620 × 475 窄窗                                                                                                        |
| 账号与偏好设置            | 模拟请求覆盖资料差异提交、头像预览和重置、三种身份验证、密码策略、工作区权限限制和账号隔离                                                                                                                        | 未修改真实用户资料或密码                                                                                                                                                                                |
| Linux 发行包              | 解压后在隔离的 X11 和 D-Bus 会话验证四种状态及勾选、显示、单击恢复、退出，620 × 475 下检查设置页面                                                                                                                | 回环 REST 和 WebSocket 服务验证托盘和头像菜单双向同步、本人状态推送、资料保存与当前密码摘要                                                                                                             |
| Linux 托盘                | 验证 Esc 隐藏、单击和菜单恢复、退出、四种托盘模式、隐藏时闪烁、未读清零、数字上限和重启恢复                                                                                                                       | GTK4 精简包，隔离的 X11 和 D-Bus 会话，模拟服务提供未读变化，未覆盖所有桌面面板                                                                                                                         |
| KDE Plasma 托盘           | 闪烁时原图与全透明 PNG 交替，逐像素对比只有 22 × 22 图标区域变化。单击透明位置可恢复主窗口                                                                                                                        | 隔离的 KDE 系统托盘组件，未在 Windows 和 macOS 实测                                                                                                                                                     |
| 回环 REST 和 DDP 模拟服务 | 两个账号之间收发、草稿隔离、重复推送去重、退出通过                                                                                                                                                                | 使用规格库的模拟服务，未操作外部工作区                                                                                                                                                                  |
| 临时故障测试              | 丢弃发送响应后通过原消息号找回记录，断开 WebSocket 后恢复订阅并取回期间新增的消息                                                                                                                                 | 单房间小样本，未验证多页缺口                                                                                                                                                                            |
| Linux x86_64 精简包       | 解压打包产物并独立启动，动态依赖中没有 WebKitGTK 和 JavaScriptCore                                                                                                                                                | 预编译开发宿主与精简发行运行器的依赖不同                                                                                                                                                                |
| GitHub Actions            | [f1874fd](https://github.com/ywenhao/rocket-chat-nsh/actions/runs/49809994994) 质量检查与 Linux、macOS、Windows 全通过                                                                                            | 三平台无界面测试各 67 项全通过，均完成发行包构建、图标校验并归档，仍待 Windows 与 macOS 实机验收                                                                                                        |

## 实现入口

- [应用和账号切换](App.tsx) · [导航与登录](src/Navigation.tsx) · [聊天和输入区](src/Chat.tsx) · [Rocket.Chat 富文本转换](src/richText.ts)
- [头像菜单](src/AccountMenu.tsx) · [设置弹窗与偏好](src/Settings.tsx) · [资料、头像和账号安全](src/Profile.tsx)
- [颜色与外观偏好](src/theme.ts) · [原生控件和图标](src/ui.tsx)
- [语言偏好](src/language.ts) · [中文资源](locales/zh-CN.json) · [英文资源](locales/en.json) · [窗口与托盘](src/tray.ts)
- [REST 与 DDP](src/protocol.ts) · [工作区会话与消息合并](src/workspace.ts) · [登录会话持久化](src/sessions.ts) · [系统通知](src/notifications.ts)
- [私聊与频道创建加入](src/Rooms.tsx) · [线程侧栏](src/ThreadPanel.tsx) · [房间面板与弹窗](src/RoomPanels.tsx) · [表情回应](src/reactions.ts) · [消息权限](src/permissions.ts) · [离线缓存](src/cache.ts) · [自动离开](src/idle.ts) · [房间活动](src/activity.ts) · [图片与文件解析](src/images.ts) · [图片大图与文件下载](src/ImageAttachment.tsx)
- [导出面板](src/ExportPanel.tsx) · [权限、JSON 和本地保存](src/export.ts) · [PDF 生成](src/exportPdf.ts) · [官方导出面板](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/views/room/contextualBar/ExportMessages/ExportMessages.tsx) · [服务端导出接口](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/server/api/v1/rooms.ts#L1015)
- 官方 Rocket.Chat 9.1 源码参考包括[活动上报](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/lib/UserAction.ts)、[输入框提示](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/views/room/composer/ComposerUserActionIndicator/ComposerUserActionIndicator.tsx)、[图片加载](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/client/components/message/content/attachments/structure/AttachmentImage.tsx)和[图片附件生成](https://github.com/RocketChat/Rocket.Chat/blob/e206626ed35f1f72b23fc00418ae5054187b3340/apps/meteor/server/meteor-methods/messages/sendFileMessage.ts)
- [图标源文件](assets/icon.svg) · [图标生成和校验](scripts/icons.ts) · [开发命令](package.json)
