# Desktop installers · 桌面安装包

[English README](../README.md) · [中文 README](../README.zh-CN.md) · [Desktop Release](../.github/workflows/release.yml)

## Linux x64

Build on Ubuntu 24.04 to match the core24 C library. Both packages reuse the finished portable directory, including `nsh/assets/rc-native`. The packaging tools are `flatpak`, `snapd` and `squashfs-tools`. The two commands below run from the project root.

在 Ubuntu 24.04 x64 构建，确保与 core24 的系统库兼容。先生成包含 `rc-native` 的便携目录，再用 `flatpak`、`snapd` 和 `squashfs-tools` 打包。

```sh
pnpm package:linux
pnpm package:sandboxes
```

Flatpak uses GNOME Platform 50. With the Flathub remote configured, run the following commands from the download directory. Installing a newer bundle updates the same application.

Flatpak 使用 GNOME Platform 50。配置 Flathub 软件源后，在下载目录运行以下命令。安装新版本的同名包即可升级。

```sh
flatpak install --user flathub org.gnome.Platform//50
flatpak install --user --bundle ./rocket-chat-nsh-linux-x64.flatpak
flatpak run io.github.ywenhao.rocketchatnsh
```

The Snap uses strict confinement and the core24, GNOME and Mesa content snaps. A local Snap lacks a Snap Store assertion. Verify the release file before using `--dangerous`. This option accepts a local file and keeps strict confinement. Use the same command to upgrade. Desktop policy can restrict microphone, camera and keyring access.

Snap 使用严格沙箱和下方三个运行时。本地文件没有 Snap 商店的签发记录，先核对下载文件，再使用 `--dangerous` 安装。该选项允许安装本地包，严格沙箱仍然生效。升级时重复安装命令。系统可能需要另行授权麦克风、摄像头和密钥环。

```sh
sudo snap install core24
sudo snap install gnome-46-2404
sudo snap install mesa-2404
sudo snap install --dangerous ./rocket-chat-nsh-linux-x64.snap
rocket-chat-nsh
```

To remove the application, use the matching command. 卸载时按安装方式选择一条命令。

```sh
flatpak uninstall --user io.github.ywenhao.rocketchatnsh
sudo snap remove rocket-chat-nsh
```

## Windows x64

Exit the client from the tray before upgrading. The setup EXE offers a custom directory, installs for the current user by default and supports all users with elevation. It creates desktop and Start menu shortcuts. Ordinary uninstall leaves the account data intact.

升级前从托盘退出。EXE 可选目录，默认按用户安装，提权后支持全机安装。安装后生成桌面和开始菜单快捷方式。普通卸载保留用户数据。

```powershell
.\rocket-chat-nsh-windows-x64-setup.exe /S /CurrentUser
```

Use the MSI for managed installations. Set `DISABLE_AUTO_UPDATES=1` to disable the client's updater for the machine. The installer records the policy in HKLM and sets `ROCKET_CHAT_NSH_DISABLE_UPDATES=1` for new processes. Omit the property on upgrade to retain it, or pass `0` to clear it. Restart the client in a new session to pick up the environment change.

企业部署选用 MSI。设置 `DISABLE_AUTO_UPDATES=1` 后，安装器在 HKLM 记录策略，并为新进程设置机器级环境变量 `ROCKET_CHAT_NSH_DISABLE_UPDATES=1`。升级时省略该参数沿用旧策略，传入 `0` 可解除。重新登录后启动客户端以获取新的环境变量。

```powershell
msiexec.exe /i rocket-chat-nsh-windows-x64.msi /qn /norestart DISABLE_AUTO_UPDATES=1
msiexec.exe /x rocket-chat-nsh-windows-x64.msi /qn /norestart
```

## macOS

Select the DMG matching the processor, open it and drag Rocket Chat NSH to Applications. The two images contain separate native runners and helpers. The app includes usage descriptions for microphone, camera and screen sharing. Grant access when using a feature. An ad hoc signature does not establish a publisher identity.

选择对应芯片的 DMG，打开后将应用拖入「应用程序」。两个镜像分别包含对应架构的主程序和辅助进程。应用提供麦克风、摄像头和屏幕共享的用途说明，按使用需求授权。临时签名无法证明发布者身份。

## Signing

### Verify a download · 验证下载文件

Starting with v0.3.23, download `SHA256SUMS.txt` and `SHA256SUMS.txt.asc` alongside the installer. The project signs the list of SHA-256 hashes for the installers, archives, update manifest and test reports. Check the [release public key](../packaging/release-key.asc) against the primary fingerprint below using a trusted copy of the source.

从 v0.3.23 起，请将安装包、`SHA256SUMS.txt` 和 `SHA256SUMS.txt.asc` 下载到同一目录。项目签名覆盖安装包、压缩包、更新清单和测试报告的 SHA-256 摘要。请从可信的源码副本核对[发布公钥](../packaging/release-key.asc)的主密钥指纹。

```text
CB64 7498 E7BA 6197 90F3  C71E 8C3A 78FC AD06 BEBE
```

From the matching source revision, run these commands with Bash, GnuPG and GNU coreutils. Replace the directory with your download location. The script checks the signature against the project's public key and the expected signing subkey. Only install a file if its exact name appears with `OK` in the checksum results.

在对应版本的源码根目录中，使用 Bash、GnuPG 和 GNU coreutils 执行以下命令，将路径替换为下载目录。脚本使用源码中的公钥验签，并检查签名子密钥的指纹。校验结果中要看到所选文件的完整名称和 `OK`，再安装。

```sh
downloads="/path/to/downloads"
bash scripts/release-signature.sh verify "$downloads" &&
  (cd "$downloads" && sha256sum --check --ignore-missing SHA256SUMS.txt)
```

### Build provenance · 构建来源

The release workflow uses GitHub's short-lived identity to attest files listed in `SHA256SUMS.txt` on version tags. Verify a downloaded asset by substituting its actual filename. Platform signing and Apple notarization require separate identities.

发布流程在版本标签上使用 GitHub 短期身份为 `SHA256SUMS.txt` 中列出的文件生成构建证明。可将以下文件名换成实际下载的附件。系统代码签名和 Apple 公证需要单独的身份。

```sh
gh attestation verify rocket-chat-nsh-linux-x64.flatpak --repo ywenhao/rocket-chat-nsh
```

### Release configuration · 发布配置

The tag workflow requires `RELEASE_SIGNING_SUBKEY`, an ASCII-armored OpenPGP signing subkey exported with `gpg --armor --export-secret-subkeys`. Keep the certification key offline. Only the signing step receives the secret. A missing or unexpected key, an available primary private key or a failed signature check blocks publication.

标签发布必须配置 `RELEASE_SIGNING_SUBKEY`，内容为用 `gpg --armor --export-secret-subkeys` 导出的 ASCII 格式 OpenPGP 签名子密钥。主私钥离线保管。只有签名步骤读取该密钥。密钥缺失、指纹不符、包含可用主私钥或验签失败都会阻止发布。

For platform code signing, configure the following GitHub Actions secrets in the release repository. Base64 is transport encoding only. Keep certificate backups encrypted and store their passphrases separately. The workflow uses temporary files on the hosted runners.

下表列出操作系统代码签名所需的 GitHub Actions Secrets。Base64 只用于传输。证书备份应加密，口令单独保管。流水线只在托管运行器的临时目录处理证书。

| Secret                                                | Purpose / 用途                                                                                            |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `WINDOWS_PFX_BASE64`, `WINDOWS_PFX_PASSWORD`          | Authenticode code signing certificate with private key and password / 代码签名证书与口令                  |
| `MACOS_P12_BASE64`, `MACOS_P12_PASSWORD`              | Developer ID Application identity and password / 应用签名证书与口令                                       |
| `APPLE_KEY_BASE64`, `APPLE_KEY_ID`, `APPLE_ISSUER_ID` | App Store Connect API key (.p8), key ID and issuer for notarization / 公证所需的密钥、密钥 ID 和签发者 ID |

With neither set of credentials, Windows builds are unsigned and macOS uses ad hoc signatures. Partial credentials fail the corresponding build. Set the Actions variable `REQUIRE_SIGNING=true` to block tag releases unless both platforms sign successfully. Dry runs on branches use no signing secrets.

未配置凭据时，Windows 包无签名，macOS 使用临时签名。仅配置某个平台的部分凭据会阻止该平台构建。将 Actions 变量 `REQUIRE_SIGNING` 设为 `true` 后，正式发版需要两个平台都签名成功。分支演练不使用签名凭据。

## Rust build cache · Rust 构建缓存

Desktop CI saves compiled Cargo dependencies on successful pushes to `main`. Pull requests and the Linux release checks can restore them. Cargo still builds and tests the current workspace.

普通 CI 在 `main` 推送检查成功后缓存编译好的 Cargo 依赖，拉取请求和发布前的 Linux 检查可读取缓存。每次仍会编译并测试当前工作区代码。

GitHub isolates [dependency caches by tag](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache). To share builds between releases, Desktop Release keeps the unsigned `rc-native` executables as internal Actions artifacts for 30 days. The [lookup script](../scripts/native-cache.ts) accepts exact matches from successful tag releases in this repository. It includes the native source, Cargo lockfile, command manifest, build scripts, toolchain, build flags and runner image in the key. Changing only TSX or the desktop version can reuse the binaries.

GitHub 对不同版本标签的依赖缓存做了隔离。发布流程将签名前的 `rc-native` 作为 Actions 构建产物保留 30 天，供后续版本使用，不会添加到发布页。[查找脚本](../scripts/native-cache.ts)只接受本仓库成功发布的标签构建，要求原生源码、Cargo 锁文件、命令清单、构建脚本、工具链、编译参数和运行器镜像一致。只改 TSX 或桌面版本号时可复用。

The first release builds from source. Later runs verify the artifact digest and executable architecture before reuse. Missing, expired or invalid artifacts fall back to Cargo. Check the packaging log for `Reusing verified native helper`. The app, installers, signatures and test reports are generated for every release.

首次发布会从源码构建，后续命中后先验证产物摘要和程序架构。缓存缺失、过期或无效时会回退到 Cargo 编译。可在打包日志中搜索 `Reusing verified native helper` 确认复用。每次发布均重新生成应用、安装包、签名和测试报告。

## Verification · 验收

Run **Desktop Release** manually on a branch to generate test artifacts without publishing. Linux and Windows tests install a package built from the pinned v0.3.21 release, upgrade it and uninstall it. Run these checks only in disposable environments. macOS checks both DMGs and launches the matching image on each architecture during a manual run. The four updater targets continue using their own original archive formats.

在分支上手动运行 **Desktop Release** 可生成测试产物，不发布版本。Linux 和 Windows 从已核对摘要的 v0.3.21 便携包制作基线安装包，验证安装、升级和卸载。仅在临时测试环境运行这些检查。macOS 校验两种架构的 DMG，手动演练时分别在相应架构的机器上启动。四个自动更新目标继续沿用原来的归档格式。

For a faster Windows check, select `windows_installers_only` in **Desktop CI**. It rebuilds both installer types using two pinned Windows x64 ZIPs and runs the same upgrade and uninstall checks. The full workflow builds the app from the current source.

需要单独复测 Windows 安装器时，在 **Desktop CI** 勾选 `windows_installers_only`。它从两个固定版本的 Windows x64 ZIP 生成安装包，运行同一套升级和卸载检查。完整发布演练会从当前源码构建应用。
