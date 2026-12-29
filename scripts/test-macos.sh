#!/usr/bin/env bash
set -euo pipefail
dmg=$1
arch=$2
work=$(mktemp -d)
mount="$work/volume"
cleanup() {
  if mount | grep -F " on $mount " > /dev/null; then
    hdiutil detach "$mount" -quiet || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
hdiutil verify "$dmg"
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount" -quiet
test "$(readlink "$mount/Applications")" = /Applications
app="$work/Rocket Chat NSH.app"
ditto "$mount/Rocket Chat NSH.app" "$app"
hdiutil detach "$mount" -quiet
codesign --verify --deep --strict "$app"
info="$app/Contents/Info.plist"
plutil -lint "$info"
for key in NSCameraUsageDescription NSMicrophoneUsageDescription NSScreenCaptureUsageDescription; do
  test -n "$(plutil -extract "$key" raw "$info")"
done
test "$(plutil -extract CFBundleIdentifier raw "$info")" = io.github.ywenhao.rocketchatnsh
test "$(plutil -extract CFBundleShortVersionString raw "$info")" = "$(node -p 'require("./nsh.json").version')"
main="$app/Contents/MacOS/RocketChatNSH"
helper="$app/Contents/Resources/nsh/assets/rc-native"
for binary in "$main" "$helper"; do
  test -x "$binary"
  test "$(lipo -archs "$binary")" = "$arch"
  if otool -L "$binary" | grep -E '^[[:space:]]+/(opt/homebrew|usr/local|Users)/'; then
    echo "Development-only dependency in $binary" >&2
    exit 1
  fi
done
if [[ $(uname -m) == "$arch" ]]; then
  swift scripts/test-macos.swift "$main"
else
  echo "Verified $arch image on $(uname -m). Launch requires a matching runner."
fi
