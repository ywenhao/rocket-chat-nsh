import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../nsh.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const { id, name } = config;
const basename = "rocketchatnsh";
const slug = "rocket-chat-nsh";
const out = join(root, "dist");
const staged = join(out, name);
const dir = join(out, slug);

rmSync(staged, { recursive: true, force: true });
rmSync(dir, { recursive: true, force: true });
rmSync(join(out, name + ".tar.gz"), { force: true });
rmSync(join(out, slug + ".tar.gz"), { force: true });

execFileSync("nsh", ["package", "--target", "linux", "--out", out], { cwd: root, stdio: "inherit" });

// NSH uses the GTK application ID as the filename. Keep StartupWMClass and
// the AppStream component ID intact when changing the two file references.
function updateReference(extension: string, from: string, to: string) {
  const path = join(staged, id + extension);
  const source = readFileSync(path, "utf8");
  if (!source.includes(from)) throw new Error(`Missing ${from} in ${path}`);
  writeFileSync(path, source.replace(from, to));
}

updateReference(".desktop", `Icon=${id}\n`, `Icon=${basename}\n`);
updateReference(".metainfo.xml", `>${id}.desktop</launchable>`, `>${basename}.desktop</launchable>`);
for (const extension of [".desktop", ".metainfo.xml"]) {
  renameSync(join(staged, id + extension), join(staged, basename + extension));
}
// NSH's Linux runner reads `<exe_dir>/<app_id>.png` when generating the XDG
// desktop entry used by Wayland/KDE taskbars and URL schemes; keep both the
// app-id icon and the shorter `rocketchatnsh.png` alias.
copyFileSync(join(staged, id + ".png"), join(staged, basename + ".png"));

// Rename the extracted folder to a space-free slug so desktop Exec/Icon paths need no quoting.
renameSync(staged, dir);
rmSync(join(out, name + ".tar.gz"), { force: true });

// NSH created its archive before the renames.
execFileSync("tar", ["-czf", slug + ".tar.gz", "--", slug], { cwd: out, stdio: "inherit" });
