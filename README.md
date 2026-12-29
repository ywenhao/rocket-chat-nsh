# Rocket Chat NSH

[简体中文](README.zh-CN.md) · [Feature checklist & verification (中文)](TODO.md) · [Desktop CI](.github/workflows/ci.yml)

An unofficial desktop client for [Rocket.Chat](https://www.rocket.chat/). It draws the workspace tabs, room list, timeline and composer with [Native Shell](https://github.com/longbridge/nsh) controls. The TypeScript client talks directly to the server over REST and WebSocket (DDP) with no embedded WebView or Electron shell, paired with a standalone pure-Rust native helper ([`rc-native`](native/rc-native)) for enterprise TLS/mTLS/proxy, WebRTC/LiveKit calls and zero-GJS screen capture.

**Rocket Chat NSH is in active development until v1.0.** The official Rocket.Chat client defines the target features and interactions. The corresponding Rocket.Chat server defines the protocol and data formats. Backward compatibility with earlier Rocket Chat NSH releases is optional.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark-en.png">
  <img src="docs/light-en.png" alt="The native desktop client with a workspace tab bar, a grouped room list and a conversation timeline">
</picture>

[Light appearance](docs/light-en.png) · [Dark appearance](docs/dark-en.png)

## Comparison with Official Rocket.Chat Desktop

Measured against official [Rocket.Chat Desktop 4.20.0](https://github.com/RocketChat/Rocket.Chat.Electron/releases/tag/4.20.0) and Rocket Chat NSH (NSH 0.11.1; package sizes from GitHub Releases `v0.3.14` with `v0.3.15` `rc-native` bundled delta noted, RAM measured on Linux KDE System Monitor on the same workspace):

| Metric                         | Official Rocket.Chat Desktop (`4.20.0`)        | Rocket Chat NSH (`0.3.x`)                                                                             | Reduction                                 |
| ------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Tech stack**                 | Electron + Chromium + React Web App            | Native Shell (NSH 0.11.1, GTK4 / AppKit / Win32 native UI) + QuickJS + TS/TSX + pure-Rust `rc-native` | No Chromium / WebView runtime             |
| **Linux x64 package**          | `134.7 MiB` (`.tar.gz`; `.AppImage` 143.2 MiB) | `25.3 MiB` (`v0.3.14`; `v0.3.15` w/ `rc-native` ~`25.1–29 MiB`)                                       | **~78%–81% smaller** (~106–109 MiB saved) |
| **macOS arm64 package**        | `223.5 MiB` (`.zip`; `.dmg` 231.7 MiB)         | `19.5 MiB` (`v0.3.14`; `v0.3.15` w/ `rc-native` ~`22–23 MiB`)                                         | **~90%–91% smaller** (~200–204 MiB saved) |
| **macOS x64 package**          | `223.5 MiB` (`.zip`; `.dmg` 231.7 MiB)         | `26.9 MiB` (`v0.3.14`; `v0.3.15` w/ `rc-native` ~`30 MiB`)                                            | **~86%–88% smaller** (~193–197 MiB saved) |
| **Windows x64 package**        | `113.7 MiB` (`.exe`; `.msi` 124.8 MiB)         | `21.9 MiB` (`v0.3.14` `.zip`; `v0.3.15` w/ `rc-native` ~`25 MiB`)                                     | **~78%–81% smaller** (~89–92 MiB saved)   |
| **Typical RAM (Linux)**        | `881.3 MiB` (main + renderer processes)        | `182.1 MiB` (`182–209 MiB RSS`; `92–106 MiB` private anon)                                            | **~76%–79% lower** (~670–699 MiB saved)   |
| **Long / multi-workspace RAM** | Up to `~1.6 GiB` (`~1,638 MiB`)                | `~182–215 MiB` (peak `215.1 MiB RSS` after 600 switch/preview rounds)                                 | **~87%–89% lower** (~1.4 GiB saved)       |

## Try it

Install pnpm 12.29.0 and [NSH 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1) for Linux, macOS or Windows. Run these commands in the repository root. pnpm downloads Node.js 26.15.1 for project scripts if needed.

```sh
nsh --version
pnpm install --frozen-lockfile
pnpm dev
```

On first launch the app opens directly to the **workspace sign-in** screen with no mock demo workspace.

1. Enter a trusted Rocket.Chat address including any deployment subpath. HTTPS is the default. Use an explicit HTTP address for an intranet deployment that requires it. Sign in with a username or email and password. Use **Register** or **Forgot password** below the sign-in button. Registration shows any invitation and profile requirements and the workspace’s terms, privacy policy and legal notice. Sign-in supports required password changes and two-factor authentication. Use **+** to add an account. Right-click a tab to copy the address, reconnect, clear the cache, reorder or remove the account.
2. Switch workspaces in the tab bar or workspace sidebar, reorder them by dragging, import their addresses from JSON, or open `rocketchat://` and `https://go.rocket.chat/` deep links (unknown hosts prompt for confirmation). Click **+** in the toolbar to start a 1:1 or group DM, create a public/private/read-only channel or team, or preview and join directory channels; click the Directory button to search channels, users and teams across the workspace. Create and reorder sidebar groups, enable last-message and timestamp previews, star rooms to pin them to Favorites, or manage Room Files, Mentions, Discussions, Meeting History, Team Channels, Room Settings (invites, auto-translate, 2-step history prune, delete & notifications), Hide and Leave from Room Info.
3. Press Enter to send and Shift+Enter to add a line. Type `@`, `#` or `/` for member, `@all`/`@here`, channel and slash-command autocomplete. Search workspace custom emojis and recent emojis in the picker. Attach files via the paperclip, clipboard image paste or drag-and-drop. Rename each file and add a description before sending. Site restrictions apply up to the client limit of 16 MiB per file. Failed unencrypted text sends can retry with the original message ID.
4. Click **Search messages** in a room header to search that room. If the server's search provider enables **Global search**, the panel offers a switch. It starts off. Turn it on to include other accessible, unencrypted rooms. Open a result to jump to the message or thread reply. Ctrl+K finds rooms and users. Ctrl+F searches loaded messages with previous and next matches and a date shortcut. On macOS use Command. Hover over a message to react, quote, reply in a thread or DM, start a discussion, translate inline, forward, star, pin, copy text or permalink, mark unread, inspect read receipts, report, edit or delete. Click any member or author to open their profile card (DM, ignore, block).

   In **Forward**, select several messages to quote in their original order. Public channels can forward to other writable rooms. Private groups, direct messages, discussions and support chats keep multi-message quotes in the original conversation. Encrypted rooms use single-message replies.

5. Save your recovery passphrase when you first set up end-to-end encryption (E2EE). Use it to unlock your account on another device. You can lock or reset your keys under Account Security. The client protects new private keys with the Rocket.Chat 9.1 v2 format, creates room keys with AES-256-GCM and UUIDs, and requests missing keys after an invitation.
6. The interface uses NSH 0.11.1 native UI-thread animations (`src/motion.tsx`): crisp modal/panel/popover entrances, error-shake feedback on login & E2EE passphrase mismatch, spring zoom in the image lightbox, animated typing dots, pulsing reconnect indicator, loading shimmers, collapsible group layout animations and smooth wheel scrolling, all automatically honoring the system `reduceMotion` setting.

## Enterprise sign-in and room access

- Press Enter in the address field, move focus away or select a saved workspace to load its [public sign-in options](https://developer.rocket.chat/apidocs/get-oauth-settings). Buttons such as Nextcloud appear below the address only when the workspace enables and displays them. Changing the address clears the previous options. If lookup fails, confirm the address again to retry or use the password form. LDAP and legacy Crowd use the password form.
- OAuth, SAML and CAS use the system browser for identity verification. Production Rocket.Chat 9.1 deployments need HTTPS for the secure OAuth session cookie. Keep the sign-in dialog open and return within five minutes. Allow the browser to open the desktop app or confirm completion for CAS. Check the workspace and account before continuing. If prompted, use an email code, authenticator code or recovery code.
- On a new server, register the first administrator and continue **Workspace setup** from the administrator console. Review and save the organization and site details before completing setup. You can return to the saved step later.
- A room that requires approval remains restricted until the server confirms membership. You can check the request or apply again. On licensed sites, authorized users can preview the impact of **Room access attributes** on members before saving changes.

## Rich text

In the [native editor](docs/rich-text.png), select text and choose a format, or choose a format before typing. The toolbar offers bold, italic, strikethrough, inline code, code blocks, bulleted and numbered lists, quotes and links. Scroll the toolbar horizontally in narrow windows. Use the link button to add an HTTP or HTTPS address to the selection.

Choose **Code block** and pick a language above the editor, or type ` ```sql ` on its own line and press Enter. Pasting a fenced snippet also works. NSH highlights code as you type. The language travels with drafts and sent messages. Choose **Plain text** to keep the code block without coloring it.

**Enter** sends and **Shift+Enter** adds a line or continues a list. Sending trims surrounding whitespace while preserving internal spaces and line breaks. Without an attachment, blank messages and empty formatting blocks disable Send and Enter has no effect. Drafts retain their formatting across room changes and failed requests.

The client sends Rocket.Chat markup and reads messages with the [official message parser](https://www.npmjs.com/package/@rocket.chat/message-parser). Unsupported markup appears as source text. In **Preferences**, choose separate browsers for message links and enterprise sign-in on Linux and macOS. Windows and unavailable browsers use the system default. Mail, SMS, map and XMPP links ask before opening another app. You can remember that choice for the current account and revoke it in Preferences.

Type `@` and the name of a custom sidebar group to preview the people in it. Selecting the group inserts editable mentions for its one-to-one chats. It skips channels, your account and broadcast aliases. Rocket.Chat team mentions still follow the workspace setting. If another window changes a room or thread draft while you edit it, compare both versions before choosing which one to keep.

Right-click in the composer for selection, clipboard, undo and link actions. On Linux, selecting an English word in an unencrypted room also offers local spelling suggestions when `hunspell` and an English dictionary are available.

## Typing, uploads and image previews

The composer shows who is typing, recording or uploading. Activity updates include the room, display name and activity type. Drafts and filenames stay local. Room and thread uploads show per-file progress and reach 100% once the workspace accepts the staged file.

Use **Recording and location** in the composer to enter latitude and longitude and confirm sharing. The app does not request your device location. On Linux, choose a microphone or camera, record up to three minutes of audio or one minute of video, then preview, retake, cancel or attach the recording. Send it with the usual Send button. Workspace tabs indicate active devices.

Linux recording requires FFmpeg with PulseAudio and V4L2 support, plus `pactl` for device selection and `paplay` for audio previews. **Preferences → Devices and connection tests** lets you test locally and inspect the current site’s HTTPS certificate with curl. Linux auto-away also listens for screen lock and suspend events via `gdbus` and preserves manual status choices.

Select **Inspect workspace certificate** to see the host, subject, issuer, validity dates and SHA-256 fingerprint. This requires a system curl build with `%{certs}` support (7.88 or newer). Each check verifies HTTPS against the system trust store and requests only the site root, without account credentials or redirects. A second check in the same panel flags a changed fingerprint. Cancel at any time, or switch workspaces or close the panel to stop the check. HTTP workspaces still support sign-in but have no TLS certificate to inspect.

Preview a selected image in the composer before sending. In the timeline, the client reserves space using the image dimensions and shows a [blurred preview while loading](docs/image-loading-en.png) when available. The [loaded image](docs/image-loaded-en.png) replaces it in place. Click the filename or its chevron to collapse or expand the image, or click a failed preview to retry. The client honors account and workspace preferences for automatic loading and collapsed media.

Previews support PNG, JPEG, GIF and WebP served directly by the workspace, up to 16 MiB per preview. The client prefers server-generated thumbnails and skips external images, redirects and encrypted messages. Click the thumbnail for a full-window preview with zoom and save controls. **Download** next to the filename works even when the thumbnail is collapsed. Audio and video attachments play natively with `AudioPlayer` and `<Video>`. On Linux, GTK playback for an unencrypted room uses a randomly named file in the app’s private `playback` directory. The client removes it when the preview closes or the app quits, and clears leftovers after a crash on the next start. Markdown and plain-text attachments open in a separate native window. Opening another document cancels the previous preview. Markdown supports both rendered and source views.

**Download** and **Save As** open the system save dialog. Choose a folder and confirm the filename. The Downloads Manager lets you copy the path, open files within your home folder, and show them in the file manager.

For files over 8 MiB, the client needs a known size and a system curl with response header support (7.84 or later). After an interruption, retry the original attachment with the same account and select the same destination. Resuming requires HTTP Range and an unchanged strong ETag or Last-Modified value. The client checks the response and file length before replacing the destination. Sign-out clears that account’s partial files.

### Encrypted attachments

Unlock the room and enable `E2E_Enable_Encrypt_Files` on the server to attach files in a room or thread. Each file is limited to 8 MiB or the workspace limit, whichever is lower. The client uses Rocket.Chat’s AES-CTR file format and encrypts filenames, descriptions and keys inside the room payload. It checks the plaintext length and SHA-256 before showing or saving a file. Encrypted images open on request.

**Save as** writes a decrypted copy to the location you choose. Poppler temporarily uses private files for PDF rendering. The viewer removes these after each page and checks for interrupted renders on startup. Locking the room closes the preview. Encrypted attachments stay out of download history. For regular downloads, the list shows only records belonging to the selected account and workspace. Signing out clears that account’s records and leaves saved files in place. Older records without an account identifier stay hidden.

## Export messages

For emailed archives, Rocket.Chat 9.1 accepts dates only. Its inclusive end boundary includes messages at exactly midnight UTC on the following day on a UTC server.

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
- **Preferences** includes search filtering, language, appearance, message density (comfortable/compact), extended sidebar preview, font scaling, platform-aligned unread indicators (Windows/Linux tray indicator, macOS Dock unread badge), desktop notifications, idle auto-away, Launch at Login, window placement reset, offline cache clearing, server account preference sync (`users.getPreferences` / `setPreferences`), plus quick access to **Downloads**, **Diagnostics & Logs** (sanitized logs, server compatibility, in-app updates) and the role-gated **Admin & Omnichannel Console** for users, rooms, permissions, data imports, email, moderation, contacts, conversations and canned replies. Audit and device management require the corresponding site licenses and permissions. **Sign out** in the avatar menu ends the current account session.

Install the first updater-enabled release from GitHub Releases. Packaged builds silently check for updates 15 seconds after startup and every 4 hours. Click the download icon at the bottom right of the sidebar to read the changelog. Select **Update** to download in the background. A ring shows progress and a checkmark appears once verification succeeds.

Hover over the checkmark to see the latest version and release notes. If a newer version is available, click the checkmark to download it. Click again after verification to save drafts, install and restart. If the downloaded version is still current, one click installs it and restarts the app.

NSH keeps the archive under `updates` in the app data directory. Checking for updates leaves it in place. Starting a different download removes the old archive, and a successful installation removes the new one. Interrupted downloads can resume if the server supports it. Cancelling deletes the partial file. You can check manually or switch channels under **Diagnostics & Logs → About & Updates**. Pre-releases and installations that NSH cannot replace use the release page for manual downloads.

## Language, appearance and tray

On first launch, the app uses **Simplified Chinese** for any Chinese system language, including Traditional Chinese, and **English** for all other languages. Choose **简体中文** or **English** at the top right of the sign-in screen or under **Preferences** in the avatar menu. The choice takes effect immediately and is saved on this device. Switching languages preserves drafts, sign-in fields and workspace content. Workspace messages, channel names and filenames stay in their original text.

Click your avatar and open **Preferences → Theme**. The monitor, sun and moon select **System**, **Light** and **Dark**. System is the default and follows desktop appearance changes. The sign-in screen shares this preference. Your choice is saved between launches.

The workspace tab bar doubles as the hidden native title bar (`titleBar.controls: "app"`). Linux, Windows and macOS share the same minimize, maximize/restore and close buttons at the top right while keeping native window shadows, rounded corners, edge resizing and Windows Snap Layouts. Drag an empty part of the bar to move the window, or double-click it for the desktop’s title bar action.

While composing a message, press **Ctrl+Tab** for the next workspace or **Ctrl+Shift+Tab** for the previous one. Each workspace keeps its own draft. Press **Ctrl+K** (**Command+K** on macOS) to find a conversation. With text in the search field, **Esc** clears the query first.

In the main view, press **Esc** or close the window to hide it. Connections and drafts stay active. When the account menu or settings dialog is open, **Esc** dismisses it first. Click the tray or menu bar icon once or choose **Show** from its menu to restore the window. Choose **Quit** from the menu to exit. Linux desktops need a StatusNotifierItem host to show the icon. On GNOME, enable AppIndicator support.

**KDE Wayland and NSH 0.11.1.** If you minimize the window, restore it and then hide it with **×**, the first tray click may leave the window minimized. Click again to bring it forward. To avoid this, hide the window with **Esc** or **×** from the start. NSH merged the [fix for #8647](https://github.com/longbridge/nsh/pull/8675) on December 28, 2026. The runtime bundled with Rocket Chat NSH v0.3.24 still has this issue.

Unread indicators and settings match each desktop’s conventions:

- **Windows and Linux**: The app does not draw numeric overlays onto the taskbar button; unread indicators live in the system tray. Open **Preferences → Tray unread indicator** to pick a style. The default is **Red dot**; changes take effect immediately and are saved on this device.

| Option  | Tray icon with unread messages (Windows / Linux)                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| Red dot | Shows a single red dot.                                                                                      |
| Number  | Shows the unread total across accounts, capped at 99. An alert without a count shows a dot.                  |
| Blink   | The app icon alternates with a transparent image until all messages are read. Its tray slot stays clickable. |
| Off     | Keeps the plain icon and hides unread information from the tooltip.                                          |

- **macOS**: The app uses the native **Dock icon unread badge** (toggle in **Preferences → Dock unread badge**, on by default). The top menu bar icon stays static with no badge overlay or blinking, serving as a quick show/presence/quit entry while keeping unread totals in its hover tooltip.

Changing these settings leaves room and workspace badges unchanged. A hidden window does not mark incoming messages as read.

Tray tooltips prioritize a lost connection over offline presence and can still show the unread count. Linux uses `gdbus` to detect a restarted StatusNotifierWatcher. With GJS, GdkPixbuf and an action-capable notification service, Linux notifications can show a small room avatar and open a native **Quick reply** dialog. The client verifies the original account, room, thread, message and posting rights again before sending. Other configurations keep standard NSH notifications. [GJS dependency](#linux-gjs-runtime-dependency)

The first notification shares the conversation list’s avatar request and waits up to 600 ms. Slow or unavailable image decoding leaves the text notification usable. Hidden previews and encrypted messages omit the avatar and quick reply button. Messages read while the avatar loads no longer trigger an alert.

## Workspace tools and meeting setup

- Installed apps can add actions to room and message menus and to the room or thread composer. The composer shows the draft before sharing it. NSH renders buttons, text fields and static choices. Unsupported required fields prevent submission. Encrypted rooms exclude these actions.
- **More → Workspace tools** lists external components. Review the destination before opening it in the system browser. In an assigned support room, the external customer tool can receive the agent and conversation IDs after confirmation. It receives no Rocket.Chat session token and may require its own login.
- Meeting records, scheduled `rocketchat://conference` links and incoming call alerts open the native **Meeting** flow. Native LiveKit and WebRTC audio/video, mute/camera/device switching, remote video/screen rendering and screen sharing run through `rc-native`, alongside internal workspace voice calls and enabled SIP calls (with multi-device `signedContractId` sync, incoming-call anti-interruption, DTMF tones, ICE restart on network change and offline hangup cleanup). [Native media notes (Chinese)](TODO.md#原生媒体扩展方案)
- Test devices and preview or share screens in **Preferences** or **Meeting setup**. Linux screen and window capture runs natively via `rc-native` (X11 `x11rb` and Wayland XDG ScreenCast portal) without GJS, releasing resources immediately when the source closes, sharing stops or the panel closes.
- **Preferences → Devices and connection tests** uses `rc-native` to inspect each workspace’s certificate subject, issuer, validity and SHA-256 fingerprint, pin site-scoped certificates, filter/remove trusted entries, mark revocations, and configure isolated per-workspace client certificates (mTLS PEM/PKCS#12) and HTTP/HTTPS proxy authentication.

The app starts `rc-native` on demand. After **60 seconds** without activity, the app asks the helper to confirm that all work has finished. An active call or screen share, an open enterprise WebSocket, or a pending request keeps it running. If the check times out or new activity arrives, the app keeps the helper running and checks again later. Once the helper confirms it is idle, it exits. The next request starts it again.

## PDF, calendar and phone links

- **Document preview** opens a PDF in a separate native window with page controls. Install Poppler’s `pdfinfo` and `pdftoppm` on the executable path. The viewer removes its temporary files after each render. Text and Markdown display up to 512 KiB. The preview size preference (`documentLimit`, 1–8 MiB, default 8) applies before rendering. You can still save the original file without Poppler or above the preview limit.
- Open **More → Calendar** in a room to browse dates and event details. **Connect Outlook** appears when the workspace or account advertises an Exchange Web Services (EWS) endpoint. Check the address before entering your Exchange credentials. Sync copies today’s events into that Rocket.Chat account and reconciles external IDs. A partial result stops deletions. Sync needs a curl build with NTLM support and uses the system certificate store for HTTPS. The interval (`calendarMinutes`) defaults to 60 minutes and accepts 1–60. Administrators can lock both numeric preferences. Remembering Exchange credentials requires the Linux keyring.
- Enable **Phone links** in **Preferences** to prefill a number manually, from a link, or from the clipboard on request. A global shortcut is optional. Enabling or disabling registers or unregisters `tel:` and `callto:` handlers per platform (Linux user desktop entries, Windows HKCU registry/capabilities, macOS LaunchServices diagnostics and default-app guidance) with built-in protocol diagnostics. Confirmed calls can dial via workspace SIP when enabled or hand off to your system SIP app.
- Open **Preferences → Call history** to filter incoming, outgoing and missed calls. Details include contact information when available. Enable phone links to prefill a number for the same workspace. You must confirm before the system SIP app opens.

## Data and compatibility

This client targets Rocket.Chat 9.1. The app stores the last room, window placement, drafts and pending sends for unencrypted conversations, and a small snapshot for each workspace in its private storage. Offline restarts open cached rooms read-only. Rocket.Chat passwords, E2EE private keys and encrypted message bodies stay out of this storage. The app supports encrypted text via WebCrypto (`rc.v2.aes-sha2` and `rc.v1.aes-sha2`). Encrypted messages, PNG images and PDF files were tested in both directions with Rocket.Chat Desktop 4.20.0 on Linux. [Test results (Chinese)](TODO.md#加密附件双端验证) · [Checklist](TODO.md)

The snapshot keeps up to 40 messages in each of the 10 most recently cached rooms. On Linux with `/usr/bin/sqlite3`, each account also has a private SQLite database of downloaded, unencrypted history for paging and search while offline. The database contains readable local data. Clearing the account cache or signing out removes it. The small snapshot remains available without SQLite.

**Diagnostics & Logs → Workspaces** checks the signed support schedule from your site and caches verified results. A reminder can be dismissed for 12 hours per site. If a site supplies its installation ID but lacks a valid schedule, you can explicitly confirm a one-time lookup at `releases.rocket.chat`. Only the hostname, installation ID and desktop source are sent.

On Linux with a session bus, the client uses Secret Service through `/usr/bin/secret-tool` for sign-in tokens. It migrates existing tokens after restoring the account. If the keyring is locked, unlock it and retry. A failed migration keeps the previous record. New sign-ins can be temporary if saving fails. Signing out or confirming an expired session removes the account and queues a retry if the keyring cannot clear its token. Windows, macOS and Linux without a session bus retain app-private storage for unprotected sessions. Accounts already in the keyring always require it.

The app deduplicates desktop alerts and stores their destinations per account so a notification can reopen the right conversation. It clears dismissed targets when messages are read, edited or deleted. The app saves your last reading position separately for each room and account. After a restart, it loads the surrounding history when needed. On reconnect it catches up added, edited and deleted messages across multiple pages and refreshes unread counts for background rooms.

On Linux, the stock NSH development host loads GTK 4 and WebKitGTK 6 libraries even for a native-only interface. Fedora provides them as `gtk4`, `webkitgtk6.0` and `javascriptcoregtk6.0`. A trimmed Linux runner built by NSH with GTK development packages can omit the web engine. App code lives in TS and TSX files.

### Desktop settings and distribution

Use `pnpm dev` to run with a separate data directory and a `.development` application ID. This leaves the installed app’s `rocketchat:` registration intact. Running `nsh run` directly from the repository root uses the product configuration.

Settings show where each preference comes from. The [policy included in the build](src/overridden-settings.json) takes precedence over `overridden-settings.json` in the NSH app data directory, then personal choices and defaults. A policy is a JSON object such as `{"appearance":"system","notificationsPreview":"off","trayMode":"dot","dockBadge":"on"}`. Only valid [desktop preference values](src/preferences.ts) are locked. Remove a policy and restart to restore personal choices. Two rotating snapshots preserve desktop preferences without storing tokens, drafts or messages. The app offers a retry when saving fails.

Administrators can set `{"isNotificationQuickReplyEnabled":false}` in either policy file and restart the app to disable **Quick reply** across all workspaces. The packaged value takes precedence. New notifications omit the button and the app ignores reply actions from earlier notifications. Clicking a notification still opens the conversation. If neither policy sets the key, quick reply is available where the system and room permissions allow it. The app keeps this setting out of personal preferences.

Add `"servers":[{"title":"Team","url":"https://chat.example.org/team"}]` to either policy to prefill the sign-in list. The packaged list applies to everyone using that build. The data-directory list applies to the current OS user. A packaged entry takes precedence for the same normalized URL. Neither policy signs users in automatically. Deploy company CA certificates through the operating system’s trust store and restart the app after changes. On managed Linux machines use the distribution’s system CA bundle. Windows and macOS administrators can deploy trusted roots at the machine or user level. Do not put certificates, private keys or passwords in the JSON file.

A distributor can include an HTTPS `errorReportUrl` in the packaged policy to enable **Diagnostics & Logs → Review error counts**. The dialog shows the destination and exact JSON before each send. Only the app version, platform and counts by category are included. There is no default endpoint or automatic upload. Render failures are captured by the app error boundary, and packaged desktop builds automatically ingest and sanitize uncaught exceptions, unhandled rejections and Rust panics from `process.logFile`.

**Administration → Customer service → Business hours** edits the default weekly schedule in its service time zone. The workspace also needs business hours enabled. Managers can save after a fresh settings check. The editor covers weekly hours only. With `view-logs` and an available `stdout.queue` route, **Server logs** offers a five-second refresh and displays the latest 100 entries. This route is absent on Rocket.Chat 9.1.

Before packaging, distributors can set `canUpdate` to `false` in [update settings](src/update.json) to disable updates. Store builds set `store` to an object with a `type` of `apple`, `microsoft`, `snap` or `flatpak` and the product’s actual listing `id`. For an enterprise feed, replace `updater.github` in [nsh.json](nsh.json) with an HTTPS `url` and `publicKey` and publish a signed manifest. Failed enterprise checks stay on that feed. The included release workflow targets the default GitHub channel.

Choose an asset on the [release page](https://github.com/ywenhao/rocket-chat-nsh/releases/latest). Older versions, including v0.3.22, ship archives only.

| Platform    | Install                                                                                       | Portable or manual alternative     |
| ----------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| Linux x64   | `.flatpak` or `.snap`                                                                         | `rocket-chat-nsh-linux-x64.tar.gz` |
| Windows x64 | `-setup.exe` for interactive setup, `.msi` for managed machines                               | `.zip`                             |
| macOS       | Open the `.dmg` for Apple silicon (`arm64`) or Intel (`x64`) and drag the app to Applications | Matching `.zip`                    |

[Installation and signing](docs/packaging.md) covers Linux runtimes, silent deployment, the MSI property `DISABLE_AUTO_UPDATES=1`, and package verification. The updater keeps using the original archives, including the versioned macOS `.tar.gz` files.

Starting with v0.3.23, [verify the OpenPGP signature](docs/packaging.md#signing) on `SHA256SUMS.txt` using `SHA256SUMS.txt.asc` and the [project public key](packaging/release-key.asc), then check the hash of your download. The primary key fingerprint is `CB647498E7BA619790F3C71E8C3A78FCAD06BEBE`. Windows Authenticode and Apple Developer ID are separate platform signatures.

Each `quality-*.json` report records the build environment, commit, archive checksums and test totals for one platform. The corresponding `quality-*.xml` lists individual test results. Both are optional for installation and updates.

Before publishing, the [release verifier](scripts/verify-release.ts) checks each target’s architecture, resources, app ID, version, commit, test results and update links. For macOS it also compares the runner and bytecode in the manual download and the updater archive. To repeat the check, download all assets for one release into a directory and run `node scripts/verify-release.ts <directory>` from the matching source revision. Developer signatures require separate verification.

To hide app actions, add `hideActions` to either policy file. Both lists apply. Each entry matches an action ID or an `appId/actionId` pair.

```json
{
  "hideActions": {
    "roomToolbox": ["example/admin"],
    "messageToolbox": ["example/vote"],
    "composerToolbox": ["example/insert"]
  }
}
```

## Version and release policy

A release request without a version number defaults to a patch release, for example `v0.3.7` → `v0.3.8`. Only an explicit request for a major release increments the major version. An explicit version number takes precedence.

Keep the versions in `package.json` and `nsh.json` in sync. Write commit messages in English and push the main branch and its `v*` tag together. GitHub Actions builds and publishes the packages.

## Develop and package

Use the development tools listed above. The packaged app includes the message parser and runs without Node.js or pnpm.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm build
```

| Command                                            | Purpose                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm run check`                                   | Run the same read-only quality checks as CI.                                                    |
| `pnpm typecheck`                                   | Generate NSH declarations, then use TSRS to check the app, tests, and Node scripts.             |
| `pnpm lint` / `pnpm lint:fix`                      | Run type-aware Oxlint with TSRS or apply safe fixes.                                            |
| `pnpm format:check` / `pnpm format`                | Check formatting with Oxfmt or format files in place.                                           |
| `pnpm icons:check` / `pnpm icons`                  | Verify or regenerate the PNGs referenced by [nsh.json](nsh.json).                               |
| `pnpm package:linux` then `pnpm package:sandboxes` | Build the portable Linux package, Flatpak and Snap on Ubuntu 24.04 x64.                         |
| `pnpm release`                                     | Bump `package.json` and `nsh.json` via `bumpp`, run checks, commit, create a `v*` tag and push. |

Run `pnpm typecheck` on a new checkout before using standalone linting or editor diagnostics. NSH generates its local type declarations under `.nsh/`. [EditorConfig](.editorconfig) and [Git attributes](.gitattributes) keep text files consistent across systems.

Keep the [English](locales/en.json) and [Simplified Chinese](locales/zh-CN.json) catalogs in sync. NSH generates typed translation keys and parameters. The test suite checks both catalogs for missing keys, empty translations and mismatched placeholders.

Edit [the SVG icon](assets/icon.svg) and run `pnpm icons`. Commit the source and both generated PNGs together. Linux and Windows share the full-size artwork. The macOS image has an 824 px mark centered on a transparent 1024 px canvas.

Run the matching packaging command on each desktop OS.

| Host    | Command                                          |
| ------- | ------------------------------------------------ |
| Linux   | `pnpm package:linux`                             |
| macOS   | `nsh package --target macos --sign - --out dist` |
| Windows | `nsh package --target windows --out dist`        |

The [Linux packaging script](scripts/package-linux.ts) keeps `io.github.ywenhao.rocketchatnsh.desktop`, `io.github.ywenhao.rocketchatnsh.png`, and `io.github.ywenhao.rocketchatnsh.metainfo.xml` aligned with the GTK/Wayland application ID so systemd app scopes, KDE System Monitor, AppStream metadata and NSH's per-user desktop entry resolve the same icon and display name.

Release builds for Linux x64 use Ubuntu 24.04. The `linuxRunner` section in `quality-linux-x64.json` records direct library dependencies and the highest glibc symbol version required. Local linking can raise that requirement. A test build linked on Fedora 45 required glibc 2.44 and could not start on Ubuntu 26.04 with glibc 2.43. The v0.3.9 GitHub release required glibc 2.39 and started on both systems and on Ubuntu 24.04.

On Linux, the app ensures the `io.github.ywenhao.rocketchatnsh` icon is installed under `$XDG_DATA_HOME/icons/hicolor/256x256/apps/` and runs `update-desktop-database` from `desktop-file-utils` if the user index is missing the NSH-generated `rocketchat://` entry. It preserves explicit default app choices. For local AppImage builds, keep the `.AppImage` extension and launch the file once after moving it to refresh its desktop entry.

[Desktop CI](.github/workflows/ci.yml) uses [native-shell/setup-nsh](https://github.com/native-shell/setup-nsh) to test and build all three desktop platforms. Run [Desktop Release](.github/workflows/release.yml) on a branch to test the installers without publishing. A version tag also generates [release notes](cliff.toml), checksums and GitHub build attestations. Windows Authenticode and Apple Developer ID signing and notarization require [configured certificates](docs/packaging.md#signing). Without them Windows builds are unsigned and macOS builds use ad hoc signatures.

Release assets include `latest.json`, with version-specific URLs and SHA-256 digests for the four desktop targets. NSH uses the Linux and Windows download archives and its signed macOS update archives. [NSH App Updates](https://nsh.dev/docs/app-updates/)

### Linux input method memory usage

On NSH 0.11.0 with GTK 4.24.2 and `fcitx5-gtk4 5.1.8` or `ibus-gtk4 1.5.35`, closing text fields could retain the widgets in memory across room switches or search toggles on X11 and on Wayland when forcing either GTK input method module.

**Fixed in NSH 0.11.1 ([NSH #7808](https://github.com/longbridge/nsh/pull/7808)):** Rocket Chat NSH now ships with NSH 0.11.1, which releases closed text widgets from Fcitx and IBus directly in the runner. In isolated 500-cycle `<Input>` + `<RichEditor>` tests on GTK 4.24.2 even with unpatched `ibus-gtk4 1.5.35` and `fcitx5-gtk4 5.1.8`, anonymous memory growth over the no-IM baseline dropped to `+16 KiB` / `-48 KiB` for IBus and `+152–212 KiB` for Fcitx5 across 400 post-warmup cycles (~99% reduction from `+31.7 MiB` on NSH 0.11.0).

If you prefer the compositor's native Wayland input method over a forced GTK IM module, you can still launch from the extracted `rocket-chat-nsh` directory with:

```sh
env -u GTK_IM_MODULE GDK_BACKEND=wayland ./RocketChatNSH
```

Check that typing and candidate selection work before saving the command in a launcher. Both [Fcitx #54](https://github.com/fcitx/fcitx5-gtk/pull/54) and [IBus #3014](https://github.com/ibus/ibus/pull/3014) have merged. Your distribution may ship these fixes separately. NSH 0.11.1 already releases closed text fields with the older modules listed above.

### Linux GJS runtime dependency

GJS is an optional Linux runtime dependency of Rocket Chat NSH. Routine development, headless tests, builds, and packaging run without it. The Linux archive uses the host's `/usr/bin/gjs` for the features below. Windows and macOS run without GJS. [GJS Guide](https://gjs.guide/about/) · [Process allowlist](nsh.json)

| Feature     | How it works on Linux with GJS                                                               | What to verify when upgrading NSH                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Room avatar | GdkPixbuf scales the image and the [bridge](src/desktopAlerts.ts) sends it as `image-data`.  | Check that the desktop shows `icon` on the first notification and that hidden previews and encrypted rooms omit it.                  |
| Quick reply | The button opens the native reply dialog for the original account, room, thread and message. | Check that `actions` buttons report the correct notification ID and `press.action`. Recheck posting rights and administrator policy. |
| Dismissal   | The bridge receives `NotificationClosed` and removes that notification’s destination.        | Check that [saved destinations](src/notifications.ts) are cleared on read, sign-out and cache eviction without a dismissal event.    |

The three notification features share a session D-Bus connection, GdkPixbuf, and a notification service that advertises action buttons. If the bridge is unavailable, the app uses standard NSH notifications and clicking still opens the target conversation. Linux screen preview and sharing now run through the standalone pure-Rust [`rc-native`](native/rc-native) helper with zero GJS dependency. [Notification fallback](src/notifications.ts) · [Screen capture](src/screen.ts)

NSH has merged [notification actions](https://github.com/longbridge/nsh/pull/7798) and [icons](https://github.com/longbridge/nsh/pull/7834) into `main`. The bundled NSH 0.11.1 runtime lacks both options. NSH [does not plan a cross-platform dismissal event](https://github.com/longbridge/nsh/issues/7720#issuecomment-8023868277). Calling `Notifications.close(id)` removes a notification at the app’s request.

When a [stable release](https://github.com/longbridge/nsh/releases) includes both options, check the declarations generated by `pnpm typecheck` in `.nsh/types/nsh/`. Verify the cases above on Linux without GJS and on Windows, including clicks and replies from older notifications across accounts. Keep the bridge until these checks pass. Remove `/usr/bin/gjs` from the [process allowlist](nsh.json) when the app stops calling it.

[NSH 0.11.1 notifications](https://github.com/longbridge/nsh/blob/v0.11.1/website/modules/nsh.md) · [NSH 0.11.1 desktop API](https://github.com/longbridge/nsh/blob/v0.11.1/website/modules/nsh-desktop.md)
