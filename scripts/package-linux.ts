import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../nsh.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const { id, name, version } = config;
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

// NSH uses the GTK application ID as the filename. Keep StartupWMClass,
// the AppStream component ID, and `<app_id>.png` intact (NSH's Linux runner
// reads `<exe_dir>/<app_id>.png` when registering the XDG desktop entry used
// by Wayland/KDE taskbars) while using the shorter `rocketchatnsh` basename
// for the `.desktop` and `.metainfo.xml` files.
function updateReference(extension: string, from: string, to: string) {
  const path = join(staged, id + extension);
  const source = readFileSync(path, "utf8");
  if (!source.includes(from)) throw new Error(`Missing ${from} in ${path}`);
  writeFileSync(path, source.replace(from, to));
}

updateReference(".metainfo.xml", `>${id}.desktop</launchable>`, `>${basename}.desktop</launchable>`);
for (const extension of [".desktop", ".metainfo.xml"]) {
  renameSync(join(staged, id + extension), join(staged, basename + extension));
}

// Rename the extracted folder to a space-free slug so desktop Exec/Icon paths need no quoting.
renameSync(staged, dir);
rmSync(join(out, name + ".tar.gz"), { force: true });
const arch = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch;
const updateArchive = `${name.replace(/[^a-z0-9]/gi, "-")}-${version}-linux-${arch}.tar.gz`;
rmSync(join(out, updateArchive), { force: true });

// NSH created its archive before the renames.
execFileSync("tar", ["-czf", slug + ".tar.gz", "--", slug], { cwd: out, stdio: "inherit" });
