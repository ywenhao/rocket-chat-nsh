export const desktopComment =
  "Comment=Unofficial OSX, Windows, and Linux Desktop Clients for Rocket.Chat Nsh";

// NSH 0.11.1 omits Comment from both the package and the per-user launcher.
export function withDesktopComment(entry: string) {
  return /^Comment=/m.test(entry)
    ? entry.replace(/^Comment=.*$/m, desktopComment)
    : entry.replace(/^\[Desktop Entry\](\r?\n)/, `$&${desktopComment}$1`);
}
