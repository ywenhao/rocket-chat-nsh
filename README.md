# Rocket Chat NSH

[简体中文](README.zh-CN.md) · [Feature checklist & verification (中文)](TODO.md) · [Desktop CI](.github/workflows/ci.yml)

An unofficial desktop client for [Rocket.Chat](https://www.rocket.chat/). It draws the workspace tabs, room list, timeline and composer with [Native Shell](https://github.com/longbridge/nsh) controls. The TypeScript client talks directly to the server over REST and WebSocket (DDP). The app contains no WebView, Electron shell or custom Rust code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark-en.png">
  <img src="docs/light-en.png" alt="The native desktop client with a workspace tab bar, a grouped room list and a conversation timeline">
</picture>

[Light appearance](docs/light-en.png) · [Dark appearance](docs/dark-en.png)

## Try it

To run from source, install Node.js 24.x (24.15 or later), pnpm 12.29.0 and [NSH 0.10.0](https://github.com/longbridge/nsh/releases/tag/v0.10.0) for Linux, macOS or Windows. Run these commands in the repository root.

```sh
nsh --version
pnpm install --frozen-lockfile
nsh run
```

On first launch the app opens directly to the **workspace sign-in** screen with no mock demo workspace.

1. Enter a trusted Rocket.Chat base URL, including any deployment subpath, and sign in with your username or email and password (supports TOTP & email 2FA challenges and external SSO/OAuth discovery; use **+** in the tab bar to add more workspaces or accounts). The client requires HTTPS except on loopback.
2. Switch workspaces in the tab bar. Click **+** in the toolbar to start a 1:1 or group DM, create a public/private/read-only channel, or browse and join directory channels. Select a team, channel or direct message in the sidebar, star a room to pin it to Favorites, or leave/close a room from Room Info; use the room header buttons for Members, Threads, Pinned messages, Starred messages, Room Info and Search.
3. Press Enter to send and Shift+Enter to add a line. Type `@` or `#` for member, `@all`/`@here` and channel autocomplete. Attach files up to 16 MiB via the paperclip, clipboard image paste or drag-and-drop; sending uploads and confirms them with the workspace.
4. Use Ctrl+K to find a room and Ctrl+F to filter loaded messages (with one-click Server Search across full history). On macOS use Command. Hover over a message to react, quote, reply in a thread, forward, star, pin, copy text or permalink, mark unread, edit or delete; click any member or author to open their profile card and start a DM; jump directly to the first unread message when entering an unread room.

## Rich text

In the [native editor](docs/rich-text.png), select text and choose a format, or choose a format before typing. The toolbar offers bold, italic, strikethrough, inline code, code blocks, bulleted and numbered lists, quotes and links. Scroll the toolbar horizontally in narrow windows. Use the link button to add an HTTP or HTTPS address to the selection.

**Enter** sends and **Shift+Enter** adds a line or continues a list. Sending trims surrounding whitespace while preserving internal spaces and line breaks. Without an attachment, blank messages and empty formatting blocks disable Send and Enter has no effect. Drafts retain their formatting across room changes and failed requests.

The client sends Rocket.Chat markup and reads messages with the [official message parser](https://www.npmjs.com/package/@rocket.chat/message-parser). Unsupported markup appears as source text. Web links open in the system browser when clicked.

## Typing, uploads and image previews

In direct messages, groups and channels, the line below the composer shows who is typing or uploading. It groups names by activity and gives uploads priority over typing. Other members can see when you enter nonblank text or start an upload. Activity updates contain the room, display name and activity type. Drafts and filenames stay out of these updates.

Preview a selected image in the composer before sending. In the timeline, the client reserves space using the image dimensions and shows a [blurred preview while loading](docs/image-loading-en.png) when available. The [loaded image](docs/image-loaded-en.png) replaces it in place. Click the filename to collapse or expand the image, or click a failed preview to retry. The client honors account and workspace preferences for automatic loading and collapsed media.

Previews support PNG, JPEG, GIF and WebP served directly by the workspace, up to 16 MiB per preview. The client prefers server-generated thumbnails and skips external images, redirects and encrypted messages. Open a loaded image in the native lightbox to zoom or save it; non-image attachments show a file card with authenticated same-origin download to your Downloads folder (up to 8 MiB per write, with safe filename sanitization, collision handling, and native Open / Show in folder actions).

## Export messages

Open **… → Export messages** at the top right of a conversation. The [export panel](docs/export-en.png) opens beside the messages. The workspace must grant `mail-messages` for this room. Direct messages, groups, channels and teams use the same controls.

| Method              | What gets exported                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send email          | Select messages, choose workspace users or enter comma-separated email addresses, and review the subject. The server sends the selected messages as HTML.                                               |
| Send file via email | Choose HTML or JSON and optional dates. The server prepares a ZIP of the room history and attachments in that range and emails a download link to your account. Both dates blank means the entire room. |
| Download file       | Select messages and save JSON or, with `export-messages-as-pdf`, an A4 PDF. JSON includes loaded replies to selected messages. PDF includes available image previews.                                   |

**Select all loaded** covers the messages already in the timeline. During a search it selects the matching messages. Switching methods clears the selection. Close the panel to return to your draft. A successful email request confirms submission. Delivery depends on the workspace mail service.

Downloads are saved unencrypted in `~/Downloads/Rocket Chat NSH` or `~/下载/Rocket Chat NSH` on Chinese Linux desktops. Open the saved file, reveal it in your file manager or copy the path from the confirmation. NSH 0.10 limits each write to 8 MiB. Select fewer messages if a file exceeds the limit. Encrypted rooms are excluded until this client supports decryption.

## Presence and account

Click your avatar to open the [account menu](docs/account.png). Choose **Online**, **Away**, **Busy** or **Offline**, or use **Custom status** to set or clear a message. The tray submenu and the avatar menu share the current workspace’s presence. Choosing Offline keeps the chat connection active.

**Profile** and **Preferences** open a [settings dialog](docs/preferences.png). The conversation and draft stay in place. Automatic read receipts pause while the dialog is open.

- **Profile** lets you edit your name, username, nickname, email and bio. Preview a local image, enter an HTTPS image URL or reset the avatar. Choose **Save avatar** to apply the change. Local PNG, JPEG, GIF and WebP images can be up to 8 MiB, subject to workspace limits.
- **Security** lets you enter and confirm a new password. When prompted, verify the change with your current password, authenticator code or email code. The client respects published account restrictions. The workspace validates each change.
- **Preferences** controls language, appearance, tray indicators, desktop notifications (enable/disable and message preview privacy), idle auto-away timeout and clearing the offline cache on this device. **Sign out** in the avatar menu ends the current account session.

## Language, appearance and tray

On first launch, the app uses **Simplified Chinese** for any Chinese system language, including Traditional Chinese, and **English** for all other languages. Choose **简体中文** or **English** at the top right of the sign-in screen or under **Preferences** in the avatar menu. The choice takes effect immediately and is saved on this device. Switching languages preserves drafts, sign-in fields and workspace content. Workspace messages, channel names and filenames stay in their original text.

Click your avatar and open **Preferences → Theme**. The monitor, sun and moon select **System**, **Light** and **Dark**. System is the default and follows desktop appearance changes. The sign-in screen shares this preference. Your choice is saved between launches.

The workspace tab bar doubles as the hidden native title bar (`titleBar.controls: "app"`). Linux, Windows and macOS share the same minimize, maximize/restore and close buttons at the top right while keeping native window shadows, rounded corners, edge resizing and Windows Snap Layouts. Drag an empty part of the bar to move the window, or double-click it for the desktop’s title bar action.

In the main view, press **Esc** or close the window to hide it. Connections and drafts stay active. When the account menu or settings dialog is open, **Esc** dismisses it first. Click the tray icon once or choose **Show** from its menu to restore the window. Choose **Quit** from the tray menu to exit. Linux desktops need a StatusNotifierItem host to show the icon. On GNOME, enable AppIndicator support.

Click your avatar and choose **Preferences → Tray unread indicator**. The default is **Red dot**. Changes take effect immediately and are saved on this device.

| Option  | Tray icon with unread messages                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| Red dot | Shows a single red dot.                                                                                      |
| Number  | Shows the unread total across accounts, capped at 99. An alert without a count shows a dot.                  |
| Blink   | The app icon alternates with a transparent image until all messages are read. Its tray slot stays clickable. |
| Off     | Keeps the plain icon and hides unread information from the tooltip.                                          |

Hover over the icon in the first three modes for the full unread total. The setting leaves room and workspace badges unchanged. A hidden window does not mark incoming messages as read.

## Data and compatibility

This implementation targets the Rocket.Chat 9.1 API. Workspace session tokens, the last selected room, and a bounded per-workspace cache of non-encrypted messages are stored in app-private storage (passwords and encrypted content are never persisted; offline restarts open cached rooms read-only until reconnected, and expired 401 tokens or **Sign out** clear credentials and cached messages immediately). Encrypted rooms block plaintext sending and desktop notifications never leak ciphertext. E2EE decryption, calls and admin panels are still pending. See the [feature checklist and verification log](TODO.md).

On Linux, the stock NSH development host loads GTK 4 and WebKitGTK 6 libraries even for a native-only interface. Fedora provides them as `gtk4`, `webkitgtk6.0` and `javascriptcoregtk6.0`. A trimmed Linux runner built by NSH with GTK development packages can omit the web engine. App code lives in TS and TSX files.

## Develop and package

Use the development tools listed above. The packaged app includes the message parser and runs without Node.js or pnpm.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm build
```

| Command                             | Purpose                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm run check`                    | Run the same read-only quality checks as CI.                                                       |
| `pnpm typecheck`                    | Generate NSH declarations, check the app and tests, then type-check the Node icon tool separately. |
| `pnpm lint` / `pnpm lint:fix`       | Run type-aware Oxlint or apply safe fixes.                                                         |
| `pnpm format:check` / `pnpm format` | Check formatting with Oxfmt or format files in place.                                              |
| `pnpm icons:check` / `pnpm icons`   | Verify or regenerate the PNGs referenced by [nsh.json](nsh.json).                                  |
| `pnpm release`                      | Bump `package.json` and `nsh.json` via `bumpp`, run checks, commit, create a `v*` tag and push.    |

Run `pnpm typecheck` on a new checkout before using standalone linting or editor diagnostics. NSH generates its local type declarations under `.nsh/`. [EditorConfig](.editorconfig) and [Git attributes](.gitattributes) keep text files consistent across systems.

Keep the [English](locales/en.json) and [Simplified Chinese](locales/zh-CN.json) catalogs in sync. NSH generates typed translation keys and parameters. The test suite checks both catalogs for missing keys, empty translations and mismatched placeholders.

Edit [the SVG icon](assets/icon.svg) and run `pnpm icons`. Commit the source and both generated PNGs together. Linux and Windows share the full-size artwork. The macOS image has an 824 px mark centered on a transparent 1024 px canvas.

Run the matching packaging command on each desktop OS.

| Host    | Command                                          |
| ------- | ------------------------------------------------ |
| Linux   | `pnpm package:linux`                             |
| macOS   | `nsh package --target macos --sign - --out dist` |
| Windows | `nsh package --target windows --out dist`        |

The [Linux packaging script](scripts/package-linux.ts) writes `rocketchatnsh.desktop`, `rocketchatnsh.png` and `rocketchatnsh.metainfo.xml` to both the app directory and the archive. It keeps the GTK application ID and window class unchanged.

[Desktop CI](.github/workflows/ci.yml) installs the pinned NSH CLI with [native-shell/setup-nsh](https://github.com/native-shell/setup-nsh) and runs quality checks plus headless tests and builds across Linux, macOS (`macos-15-intel`) and Windows on branch pushes and pull requests. [Desktop Release](.github/workflows/release.yml) runs only when a `v*` tag is pushed (for example via `pnpm release`), verifies the tag matches `package.json` and `nsh.json`, packages Linux x64, macOS arm64/x64 (ad-hoc signed with `--sign -`) and Windows x64 archives, generates `SHA256SUMS.txt` and release notes via `git-cliff` ([cliff.toml](cliff.toml)), and publishes the GitHub Release. Archives have no Developer ID notarization or Authenticode signing yet.
