export const desktopComment =
  "Comment=Unofficial OSX, Windows, and Linux Desktop Clients for Rocket.Chat Nsh";

// NSH 0.12 still omits Comment from newly generated launchers.
export function withDesktopComment(entry: string) {
  return /^Comment=/m.test(entry)
    ? entry.replace(/^Comment=.*$/m, desktopComment)
    : entry.replace(/^\[Desktop Entry\](\r?\n)/, `$&${desktopComment}$1`);
}
