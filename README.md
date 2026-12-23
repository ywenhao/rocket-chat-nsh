# Rocket Chat NSH

[简体中文](README.zh-CN.md) · [Feature checklist & verification (中文)](TODO.md) · [Desktop CI](.github/workflows/ci.yml)

An unofficial desktop client for [Rocket.Chat](https://www.rocket.chat/). It draws the workspace tabs, room list, timeline and composer with [Native Shell](https://github.com/longbridge/nsh) controls. The TypeScript client talks directly to the server over REST and WebSocket (DDP). The app contains no WebView, Electron shell or custom Rust code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark-en.png">
  <img src="docs/light-en.png" alt="The native desktop client with a workspace tab bar, a grouped room list and a conversation timeline">
</picture>

[Light appearance](docs/light-en.png) · [Dark appearance](docs/dark-en.png)

## Try it

Install pnpm 12.29.0 and [NSH 0.10.1](https://github.com/longbridge/nsh/releases/tag/v0.10.1) for Linux, macOS or Windows. Run these commands in the repository root. pnpm downloads Node.js 26.15.1 for project scripts if needed.

```sh
nsh --version
pnpm install --frozen-lockfile
pnpm dev
```

On first launch the app opens directly to the **workspace sign-in** screen with no mock demo workspace.

1. Enter a trusted Rocket.Chat base URL, including any deployment subpath, and sign in with your username or email and password (supports offline status detection, TOTP & email 2FA challenges, public and invitation registration, required profile fields, first-login password changes, password recovery, workspace legal documents and external SSO/OAuth discovery; use **+** in the tab bar to add more workspaces or accounts, or right-click a workspace tab to copy URL, reconnect, clear cache, reorder or remove). Both HTTPS (default when scheme is omitted) and HTTP (e.g. intranet deployments) are supported.
2. Switch workspaces in the tab bar or workspace sidebar, reorder them by dragging, import their addresses from JSON, or open `rocketchat://` and `https://go.rocket.chat/` deep links (unknown hosts prompt for confirmation). Click **+** in the toolbar to start a 1:1 or group DM, create a public/private/read-only channel or team, or preview and join directory channels; click the Directory button to search channels, users and teams across the workspace. Create and reorder sidebar groups, enable last-message and timestamp previews, star rooms to pin them to Favorites, or manage Room Files, Mentions, Discussions, Meeting History, Team Channels, Room Settings (invites, auto-translate, 2-step history prune, delete & notifications), Hide and Leave from Room Info.
3. Press Enter to send and Shift+Enter to add a line. Type `@`, `#` or `/` for member, `@all`/`@here`, channel and slash-command autocomplete. Search workspace custom emojis and recent emojis in the picker. Attach files via the paperclip, clipboard image paste or drag-and-drop. Rename each file and add a description before sending. Site restrictions apply up to the client limit of 16 MiB per file. Failed unencrypted text sends can retry with the original message ID.
4. Use **Search workspace messages** next to the room search to search unencrypted conversations in the current workspace sidebar. Open a result to jump to its message or thread reply, then reopen the panel to return to the same results. Use Ctrl+K to find a room and Ctrl+F to search loaded messages (with Prev/Next navigation, Jump-to-Date, Back-to-Latest and one-click Server Search across full history). On macOS use Command. Hover over a message to react, quote, reply in a thread or DM, start a discussion, translate inline, forward, star, pin, copy text or permalink, mark unread, inspect read receipts, report, edit or delete. Click any member or author to open their profile card (DM, ignore, block).

   In **Forward**, select several messages to quote in their original order. Public channels can forward to other writable rooms. Private groups, direct messages, discussions and support chats keep multi-message quotes in the original conversation. Encrypted rooms use single-message replies.

5. In encrypted rooms, initialize or unlock Rocket.Chat 9.1 E2EE (standard EJSON `$binary` keys interoperable with official clients, legacy v2 unwrap, 150-bit recovery passphrases, `RSA-2048-OAEP` room keys, `rc.v2.aes-sha2` / `rc.v1.aes-sha2` messages) to decrypt and send messages natively, and lock or reset keys from Account Security at any time.
6. The interface uses NSH 0.10.1 native UI-thread animations (`src/motion.tsx`): crisp modal/panel/popover entrances, error-shake feedback on login & E2EE passphrase mismatch, spring zoom in the image lightbox, animated typing dots, pulsing reconnect indicator, loading shimmers, collapsible group layout animations and smooth wheel scrolling, all automatically honoring the system `reduceMotion` setting.

## Rich text

In the [native editor](docs/rich-text.png), select text and choose a format, or choose a format before typing. The toolbar offers bold, italic, strikethrough, inline code, code blocks, bulleted and numbered lists, quotes and links. Scroll the toolbar horizontally in narrow windows. Use the link button to add an HTTP or HTTPS address to the selection.

**Enter** sends and **Shift+Enter** adds a line or continues a list. Sending trims surrounding whitespace while preserving internal spaces and line breaks. Without an attachment, blank messages and empty formatting blocks disable Send and Enter has no effect. Drafts retain their formatting across room changes and failed requests.

The client sends Rocket.Chat markup and reads messages with the [official message parser](https://www.npmjs.com/package/@rocket.chat/message-parser). Unsupported markup appears as source text. Web links open in the system browser when clicked.

## Typing, uploads and image previews

In direct messages, groups and channels, the line below the composer shows who is typing or uploading. It groups names by activity and gives uploads priority over typing. Other members can see when you enter nonblank text or start an upload. Activity updates contain the room, display name and activity type. Drafts and filenames stay out of these updates.

Preview a selected image in the composer before sending. In the timeline, the client reserves space using the image dimensions and shows a [blurred preview while loading](docs/image-loading-en.png) when available. The [loaded image](docs/image-loaded-en.png) replaces it in place. Click the filename or its chevron to collapse or expand the image, or click a failed preview to retry. The client honors account and workspace preferences for automatic loading and collapsed media.

Previews support PNG, JPEG, GIF and WebP served directly by the workspace, up to 16 MiB per preview. The client prefers server-generated thumbnails and skips external images, redirects and encrypted messages. Click the thumbnail for a full-window preview with zoom and save controls. **Download** next to the filename works even when the thumbnail is collapsed. Audio and video attachments play natively with `AudioPlayer` and `<Video>`. On Linux, GTK playback for an unencrypted room uses a randomly named file in the app’s private `playback` directory. The client removes it when the preview closes or the app quits, and clears leftovers after a crash on the next start. Markdown and plain-text attachments open in a separate native window. Opening another document cancels the previous preview. Markdown supports both rendered and source views.

**Download** and **Save As** open the system save dialog with the filename filled in. Choose a folder and optionally rename the file. Confirming starts the download (up to 8 MiB per file). The Downloads Manager lets you copy the path, open files within your home folder, and show them in the file manager.

## Export messages

Open **… → Export messages** at the top right of a conversation. The [export panel](docs/export-en.png) opens beside the messages. The workspace must grant `mail-messages` for this room. Direct messages, groups, channels and teams use the same controls.

| Method              | What gets exported                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send email          | Select messages, choose workspace users or enter comma-separated email addresses, and review the subject. The server sends the selected messages as HTML.                                               |
| Send file via email | Choose HTML or JSON and optional dates. The server prepares a ZIP of the room history and attachments in that range and emails a download link to your account. Both dates blank means the entire room. |
| Download file       | Select messages and save JSON or, with `export-messages-as-pdf`, an A4 PDF. JSON includes loaded replies to selected messages. PDF includes available image previews.                                   |

**Select all loaded** covers the messages already in the timeline. During a search it selects the matching messages. Switching methods clears the selection. Close the panel to return to your draft. A successful email request confirms submission. Delivery depends on the workspace mail service.

Choose where to save the unencrypted JSON or PDF in the system save dialog. The client splits exports over the NSH write limit of 8 MiB into batches and prompts for each file. Cancelling stops subsequent batches. The export panel shows the saved paths and any ranges too large to write. Encrypted rooms are excluded from export.

## Presence and account

Click your avatar to open the [account menu](docs/account.png). Choose **Online**, **Away**, **Busy** or **Offline**, or use **Custom status** to set a message, choose when it expires or clear it. The tray submenu and the avatar menu share the current workspace’s presence. Choosing Offline keeps the chat connection active.

**Profile** and **Preferences** open a [settings dialog](docs/preferences.png). The conversation and draft stay in place. Automatic read receipts pause while the dialog is open.

- **Profile** lets you edit your name, username, nickname, email and bio. Preview a local image, enter an HTTPS image URL or reset the avatar. Choose **Save avatar** to apply the change. Local PNG, JPEG, GIF and WebP images can be up to 8 MiB, subject to workspace limits.
- **Security** lets you change your password (with current password digest, TOTP or email challenge), unlock/lock/reset E2EE keys, manage email and authenticator two-factor authentication and recovery codes, inspect/revoke active sessions and create/revoke Personal Access Tokens.
- **Preferences** includes search filtering, language, appearance, message density (comfortable/compact), extended sidebar preview, font scaling, tray indicators, desktop notifications, idle auto-away, Launch at Login, window placement reset, offline cache clearing, server account preference sync (`users.getPreferences` / `setPreferences`), plus quick access to the **Downloads Manager**, **Diagnostics & Updates** (sanitized logs, server compatibility, in-app updates) and the role-gated **Admin & Omnichannel Console** for users, rooms, permissions, data imports, email, moderation, contacts, conversations and canned replies. Audit and device management require the corresponding site licenses and permissions. **Sign out** in the avatar menu ends the current account session.

Install the first updater-enabled release from GitHub Releases. In **Diagnostics & Updates → About & Updates**, choose **Check for updates**, then **Download update** and **Install and restart** for stable releases. Pre-releases and installations that NSH cannot replace use the GitHub release page for manual download.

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

## PDF, calendar and phone links

- **Document preview** opens an unencrypted PDF in a separate native window with page controls. Install Poppler’s `pdfinfo` and `pdftoppm` on the executable path. The viewer removes its temporary files after each render. Text and Markdown display up to 512 KiB. The preview size preference (`documentLimit`, 1–8 MiB, default 8) applies before rendering. **Save As** still works without Poppler or above a smaller preview limit, up to the existing 8 MiB download limit.
- Open **More → Calendar** in a room to browse dates and event details. **Connect Outlook** appears when the workspace or account advertises an Exchange Web Services (EWS) endpoint. Check the address before entering your Exchange credentials. Sync copies today’s events into that Rocket.Chat account and reconciles external IDs. A partial result stops deletions. Sync needs a curl build with NTLM support and uses the system certificate store for HTTPS. The interval (`calendarMinutes`) defaults to 60 minutes and accepts 1–60. Administrators can lock both numeric preferences. Remembering Exchange credentials requires the Linux keyring.
- Enable **Phone links** in **Preferences** to prefill a number manually, from a link, or from the clipboard on request. A global shortcut is optional. On Linux the installed app can register a separate handler for `tel:` and `callto:`. Choose the default handler in system settings. The workspace selection controls which workspace opens. Only explicit confirmation passes the number to your system SIP app, which chooses the outgoing account. Windows and macOS do not register these schemes automatically.

## Data and compatibility

This client targets Rocket.Chat 9.1. The app stores the last room, window placement, drafts and pending sends for unencrypted conversations, and a bounded per-workspace cache in its private storage. Offline restarts open cached rooms read-only. Rocket.Chat passwords, E2EE private keys and encrypted message bodies stay out of this storage. The app supports encrypted text via WebCrypto (`rc.v2.aes-sha2` and `rc.v1.aes-sha2`). Encrypted attachments, in-app meetings, screen sharing and in-app SIP calls remain on the [checklist](TODO.md).

On Linux with a session bus, the client uses Secret Service through `/usr/bin/secret-tool` for sign-in tokens. It migrates existing tokens after restoring the account. If the keyring is locked, unlock it and retry. A failed migration keeps the previous record. New sign-ins can be temporary if saving fails. Signing out or confirming an expired session removes the account and queues a retry if the keyring cannot clear its token. Windows, macOS and Linux without a session bus retain app-private storage for unprotected sessions. Accounts already in the keyring always require it.

The app deduplicates desktop alerts and stores their destinations per account so a notification can reopen the right conversation. It clears dismissed targets when messages are read, edited or deleted. The app saves your last reading position separately for each room and account. After a restart, it loads the surrounding history when needed. On reconnect it catches up added, edited and deleted messages across multiple pages and refreshes unread counts for background rooms.

On Linux, the stock NSH development host loads GTK 4 and WebKitGTK 6 libraries even for a native-only interface. Fedora provides them as `gtk4`, `webkitgtk6.0` and `javascriptcoregtk6.0`. A trimmed Linux runner built by NSH with GTK development packages can omit the web engine. App code lives in TS and TSX files.

### Desktop settings and distribution

Use `pnpm dev` to run with a separate data directory and a `.development` application ID. This leaves the installed app’s `rocketchat:` registration intact. Running `nsh run` directly from the repository root uses the product configuration.

Settings show where each preference comes from. The [policy included in the build](src/overridden-settings.json) takes precedence over `overridden-settings.json` in the NSH app data directory, then personal choices and defaults. A policy is a JSON object such as `{"appearance":"system","notificationsPreview":"off","trayMode":"dot"}`. Only valid [desktop preference values](src/preferences.ts) are locked. Remove a policy and restart to restore personal choices. Two rotating snapshots preserve desktop preferences without storing tokens, drafts or messages. The app offers a retry when saving fails.

Before packaging, distributors can set `canUpdate` to `false` in [update settings](src/update.json) to disable updates. Store builds set `store` to an object with a `type` of `apple`, `microsoft`, `snap` or `flatpak` and the product’s actual listing `id`. For an enterprise feed, replace `updater.github` in [nsh.json](nsh.json) with an HTTPS `url` and `publicKey` and publish a signed manifest. Failed enterprise checks stay on that feed. The included release workflow targets the default GitHub channel.

Each release includes a `quality-*.json` report and JUnit XML per target. Reports identify the host, build, archive hashes and test results, distinguishing simulated server responses from live workspace checks.

## Develop and package

Use the development tools listed above. The packaged app includes the message parser and runs without Node.js or pnpm.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm build
```

| Command                             | Purpose                                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm run check`                    | Run the same read-only quality checks as CI.                                                    |
| `pnpm typecheck`                    | Generate NSH declarations, then use TSRS to check the app, tests, and Node scripts.             |
| `pnpm lint` / `pnpm lint:fix`       | Run type-aware Oxlint with TSRS or apply safe fixes.                                            |
| `pnpm format:check` / `pnpm format` | Check formatting with Oxfmt or format files in place.                                           |
| `pnpm icons:check` / `pnpm icons`   | Verify or regenerate the PNGs referenced by [nsh.json](nsh.json).                               |
| `pnpm release`                      | Bump `package.json` and `nsh.json` via `bumpp`, run checks, commit, create a `v*` tag and push. |

Run `pnpm typecheck` on a new checkout before using standalone linting or editor diagnostics. NSH generates its local type declarations under `.nsh/`. [EditorConfig](.editorconfig) and [Git attributes](.gitattributes) keep text files consistent across systems.

Keep the [English](locales/en.json) and [Simplified Chinese](locales/zh-CN.json) catalogs in sync. NSH generates typed translation keys and parameters. The test suite checks both catalogs for missing keys, empty translations and mismatched placeholders.

Edit [the SVG icon](assets/icon.svg) and run `pnpm icons`. Commit the source and both generated PNGs together. Linux and Windows share the full-size artwork. The macOS image has an 824 px mark centered on a transparent 1024 px canvas.

Run the matching packaging command on each desktop OS.

| Host    | Command                                          |
| ------- | ------------------------------------------------ |
| Linux   | `pnpm package:linux`                             |
| macOS   | `nsh package --target macos --sign - --out dist` |
| Windows | `nsh package --target windows --out dist`        |

The [Linux packaging script](scripts/package-linux.ts) writes `rocketchatnsh.desktop`, `io.github.ywenhao.rocketchatnsh.png`, and `rocketchatnsh.metainfo.xml` to both the app directory and the archive (a single icon matching the GTK application ID so NSH's Linux runner resolves Wayland/KDE taskbar icons automatically without shipping duplicate PNGs).

[Desktop CI](.github/workflows/ci.yml) installs the pinned NSH CLI with [native-shell/setup-nsh](https://github.com/native-shell/setup-nsh) and runs quality checks plus headless tests and builds across Linux, macOS (`macos-15-intel`) and Windows on branch pushes and pull requests. [Desktop Release](.github/workflows/release.yml) runs only when a `v*` tag is pushed (for example via `pnpm release`), verifies the tag matches `package.json` and `nsh.json`, packages Linux x64, macOS arm64/x64 (ad-hoc signed with `--sign -`) and Windows x64 archives, generates `SHA256SUMS.txt` and release notes via `git-cliff` ([cliff.toml](cliff.toml)), and publishes the GitHub Release. Archives have no Developer ID notarization or Authenticode signing yet.

Release assets include `latest.json`, with version-specific URLs and SHA-256 digests for the four desktop targets. NSH uses the Linux and Windows download archives and its signed macOS update archives. [NSH App Updates](https://nsh.dev/docs/app-updates/)
