#!/usr/bin/env bash
# Reuse the finished portable package including rc-native, not NSH's unstaged runner.
set -euo pipefail
umask 022
project=$(cd "$(dirname "$0")/.." && pwd)
app=$(realpath "${1:-$project/dist/rocket-chat-nsh}")
out=${2:-"$project/dist"}
mkdir -p "$out"
out=$(realpath "$out")
id=io.github.ywenhao.rocketchatnsh
slug=rocket-chat-nsh
version=$(node -p 'require(process.argv[1]).version' "$app/nsh/app.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $(uname -m) == x86_64 ]]
[[ -x $app/RocketChatNSH && -x $app/nsh/assets/rc-native && -s $app/nsh/bundle.nshc ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Both formats resolve the nsh/ bundle relative to the executable.
stage() {
  mkdir -p "$1/bin"
  cp -R "$app/nsh" "$app/RocketChatNSH" "$1/bin/"
  chmod -R u=rwX,go=rX "$1/bin"
}

flat="$work/flatpak"
stage "$flat/files"
cat > "$flat/metadata" <<EOF
[Application]
name=$id
runtime=org.gnome.Platform/x86_64/50
sdk=org.gnome.Sdk/x86_64/50
command=RocketChatNSH
EOF
share="$flat/files/share"
install -Dm644 "$app/$id.desktop" "$share/applications/$id.desktop"
install -Dm644 "$app/$id.png" "$share/icons/hicolor/256x256/apps/$id.png"
install -Dm644 "$app/$id.metainfo.xml" "$share/metainfo/$id.metainfo.xml"
flatpak build-finish --share=network --share=ipc --socket=wayland --socket=fallback-x11 \
  --socket=pulseaudio --device=dri --talk-name=org.kde.StatusNotifierWatcher \
  --talk-name=org.freedesktop.Notifications --talk-name=org.freedesktop.secrets \
  --filesystem=xdg-download "$flat"
flatpak build-export "$work/repo" "$flat" stable
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  "$work/repo" "$out/$slug-linux-x64.flatpak" "$id" stable

snapdir="$work/snap"
stage "$snapdir"
install -Dm755 "$project/packaging/linux/snap-launch" "$snapdir/bin/launch"
install -Dm644 "$app/$id.png" "$snapdir/meta/gui/icon.png"
sed -e "s/^Exec=.*/Exec=$slug %u/" -e "s|^Icon=.*|Icon=\${SNAP}/meta/gui/icon.png|" \
  "$app/$id.desktop" > "$snapdir/meta/gui/$slug.desktop"
sed "s/@VERSION@/$version/" "$project/packaging/linux/snap.yaml" > "$snapdir/meta/snap.yaml"
mkdir -p "$snapdir/gnome-platform" "$snapdir/gpu-2404"
snap pack --check-skeleton "$snapdir"
snap pack --filename="$slug-linux-x64.snap" "$snapdir" "$out"
