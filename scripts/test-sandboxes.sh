#!/usr/bin/env bash
# Run only with a fresh test account in a disposable VM or GitHub-hosted job.
set -euo pipefail
id=io.github.ywenhao.rocketchatnsh
slug=rocket-chat-nsh
mode=$1

if [[ $mode == launch ]]; then
  shift
  export GDK_BACKEND=x11 GSK_RENDERER=cairo GTK_A11Y=none
  "$@" &
  child=$!
  trap 'kill "$child" 2>/dev/null || true; wait "$child" || true' EXIT
  for _ in {1..45}; do
    kill -0 "$child"
    if xwininfo -root -tree | grep -F '"Rocket Chat NSH": ("io.github.ywenhao.rocketchatnsh"' > /dev/null; then
      sleep 2
      kill -0 "$child"
      echo "Main window is visible"
      exit 0
    fi
    sleep 1
  done
  echo "No Rocket Chat NSH window" >&2
  exit 1
fi

previous=$(realpath "$2")
current=$(realpath "$3")
version=$4
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $version != 0.3.21 ]]
script=$(realpath "$0")
if [[ $mode == flatpak ]]; then
  if flatpak info --user "$id" >/dev/null 2>&1; then
    echo "Existing Flatpak installation. Use a clean test account." >&2
    exit 1
  fi
  export XDG_DATA_DIRS="${FLATPAK_USER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/flatpak}/exports/share:/usr/share"
  desktop=$id.desktop
  marker="$HOME/.var/app/$id/data/$id/install-test"
  launch=(dbus-run-session -- bash "$script" launch flatpak run --user "$id")
elif [[ $mode == snap ]]; then
  if snap list "$slug" >/dev/null 2>&1; then
    echo "Existing Snap installation. Use a disposable VM." >&2
    exit 1
  fi
  export XDG_DATA_DIRS=/var/lib/snapd/desktop:/usr/share
  desktop="${slug}_$slug.desktop"
  marker="$HOME/snap/$slug/current/.local/share/$id/install-test"
  launch=(bash "$script" launch "/snap/bin/$slug")
else
  exit 2
fi

install_and_run() {
  local file=$1 expected=$2 files
  if [[ $mode == flatpak ]]; then
    flatpak install --user --bundle --noninteractive --no-related -y "$file"
    files=$(flatpak info --user --show-location "$id")/files
  else
    sudo snap install --dangerous "$file"
    files="/snap/$slug/current"
  fi
  grep -F "\"version\":\"$expected\"" "$files/bin/nsh/app.json"
  test -x "$files/bin/nsh/assets/rc-native"
  gio mime x-scheme-handler/rocketchat | grep -F "$desktop"
  xvfb-run -a -s '-screen 0 1440x900x24' "${launch[@]}"
  test -d "$(dirname "$marker")"
}

install_and_run "$previous" 0.3.21
echo retained > "$marker"
install_and_run "$current" "$version"
grep -qx retained "$marker"
rm "$marker"
if [[ $mode == flatpak ]]; then
  flatpak uninstall --user --noninteractive -y "$id"
  if flatpak info --user "$id" >/dev/null 2>&1; then exit 1; fi
else
  sudo snap remove --purge "$slug"
  if snap list "$slug" >/dev/null 2>&1; then exit 1; fi
fi
if gio mime x-scheme-handler/rocketchat | grep -F "$desktop"; then
  echo "Protocol handler survived uninstall" >&2
  exit 1
fi
echo "$mode install, launch, upgrade, protocol and removal checks passed"
