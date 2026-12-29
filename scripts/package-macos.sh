#!/usr/bin/env bash
# Sign after the helper and privacy descriptions have been staged.
set -euo pipefail
case $1 in
  arm64) label=arm64; platform=aarch64 ;;
  x86_64) label=x64; platform=x86_64 ;;
  *) exit 2 ;;
esac
out="$PWD/dist"
app="$out/Rocket Chat NSH.app"
helper="$app/Contents/Resources/nsh/assets/rc-native"
info="$app/Contents/Info.plist"
prefix="$out/rocket-chat-nsh-macos-$label"
version=$(node -p 'require("./nsh.json").version')
archive="$out/rocket-chat-nsh-$version-macos-$platform.tar.gz"
# Discard the updater archive that NSH created before staging rc-native.
rm -f "$out/Rocket-Chat-NSH-$version-macos-$platform.tar.gz" "$archive"
entitlements=packaging/macos/entitlements.plist
work=$(mktemp -d)
keychain="$work/release.keychain-db"
cleanup() {
  if [[ -f $keychain ]]; then security delete-keychain "$keychain" || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

test -s "$app/Contents/Resources/AppIcon.icns"
plutil -replace NSMicrophoneUsageDescription -string 'Use the microphone for calls and voice messages.' "$info"
plutil -replace NSCameraUsageDescription -string 'Use the camera when you enable video in a call.' "$info"
plutil -replace NSScreenCaptureUsageDescription -string 'Share the screen or window you select in a meeting.' "$info"
plutil -lint "$info" "$entitlements"

notarize() {
  xcrun notarytool submit "$1" --key "$work/apple.p8" --key-id "$APPLE_KEY_ID" \
    --issuer "$APPLE_ISSUER_ID" --wait --timeout 15m --output-format json > "$work/notary.json"
  test "$(plutil -extract status raw "$work/notary.json")" = Accepted
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}

if [[ -n ${MACOS_P12_BASE64:-}${MACOS_P12_PASSWORD:-}${APPLE_KEY_BASE64:-}${APPLE_KEY_ID:-}${APPLE_ISSUER_ID:-} ]]; then
  : "${MACOS_P12_BASE64:?}" "${MACOS_P12_PASSWORD:?}" "${APPLE_KEY_BASE64:?}" "${APPLE_KEY_ID:?}" "${APPLE_ISSUER_ID:?}"
  (
    umask 077
    printf %s "$MACOS_P12_BASE64" | base64 -D > "$work/identity.p12"
    printf %s "$APPLE_KEY_BASE64" | base64 -D > "$work/apple.p8"
  )
  password=$(openssl rand -hex 24)
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 3600 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security import "$work/identity.p12" -k "$keychain" -P "$MACOS_P12_PASSWORD" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
  rm "$work/identity.p12"
  unset password MACOS_P12_BASE64 MACOS_P12_PASSWORD APPLE_KEY_BASE64
  identity=$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application:/{print $2}')
  [[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]]
  sign=(--force --keychain "$keychain" --timestamp --sign "$identity")
  codesign "${sign[@]}" --options runtime --entitlements "$entitlements" "$helper"
  codesign "${sign[@]}" --options runtime --entitlements "$entitlements" "$app"
  ditto -c -k --keepParent "$app" "$work/submit.zip"
  notarize "$work/submit.zip" "$app"
  spctl --assess --type execute --verbose "$app"
elif [[ ${REQUIRE_SIGNING:-false} == true ]]; then
  echo 'Developer ID and notarization credentials required' >&2
  exit 1
else
  echo 'Building ad hoc macOS artifacts without Developer ID or notarization'
  codesign --force --sign - "$helper"
  codesign --force --sign - "$app"
fi
codesign --verify --deep --strict "$app"
mkdir "$work/image"
ditto "$app" "$work/image/Rocket Chat NSH.app"
ln -s /Applications "$work/image/Applications"
hdiutil create -ov -volname "Rocket Chat NSH" -srcfolder "$work/image" -format UDZO "$prefix.dmg"
if [[ -n ${identity:-} ]]; then
  codesign "${sign[@]}" "$prefix.dmg"
  notarize "$prefix.dmg" "$prefix.dmg"
  codesign --verify --strict "$prefix.dmg"
fi
ditto -c -k --norsrc --noextattr --keepParent "$app" "$prefix.zip"
COPYFILE_DISABLE=1 tar -czf "$archive" -C dist "Rocket Chat NSH.app"
