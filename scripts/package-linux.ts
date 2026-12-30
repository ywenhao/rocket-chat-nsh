import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../nsh.json" with { type: "json" };
import { withDesktopComment } from "../src/linuxDesktop.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { id, name, version } = config;
const slug = "rocket-chat-nsh";
const out = join(root, "dist");
const staged = join(out, name);
const dir = join(out, slug);

rmSync(staged, { recursive: true, force: true });
rmSync(dir, { recursive: true, force: true });
rmSync(join(out, name + ".tar.gz"), { force: true });
rmSync(join(out, slug + ".tar.gz"), { force: true });

execFileSync("nsh", ["package", "--target", "linux", "--out", out], {
  cwd: root,
  stdio: "inherit",
});

// Keep `<app_id>.desktop`, `<app_id>.png` and `<app_id>.metainfo.xml` aligned
// with the GTK/Wayland application ID so systemd app scopes, KDE System Monitor,
// AppStream metadata and NSH's per-user desktop entry resolve the same app ID.
for (const extension of [".desktop", ".png", ".metainfo.xml"]) {
  if (!statSync(join(staged, id + extension)).size) {
    throw new Error(`Empty ${id + extension}`);
  }
}

const desktop = join(staged, id + ".desktop");
writeFileSync(desktop, withDesktopComment(readFileSync(desktop, "utf8")));

const metainfo = readFileSync(join(staged, id + ".metainfo.xml"), "utf8");
if (!metainfo.includes(`>${id}.desktop</launchable>`)) {
  throw new Error(`Missing launchable ${id}.desktop in ${id}.metainfo.xml`);
}

// Rename the extracted folder to a space-free slug so desktop Exec/Icon paths need no quoting.
renameSync(staged, dir);

// Build and stage the standalone Rust native helper (`asset:/rc-native`) inside `nsh/assets/`.
execFileSync(
  "node",
  [join(root, "scripts", "build-native.ts"), "--stage", join(dir, "nsh", "assets")],
  {
    cwd: root,
    stdio: "inherit",
  },
);

if (!statSync(join(dir, "nsh", "assets", "rc-native")).size) {
  throw new Error("Missing staged native helper nsh/assets/rc-native");
}

rmSync(join(out, name + ".tar.gz"), { force: true });
const arch =
  process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch;
const updateArchive = `${name.replace(/[^a-z0-9]/gi, "-")}-${version}-linux-${arch}.tar.gz`;
rmSync(join(out, updateArchive), { force: true });

// NSH created its archive before the rename and native helper staging.
execFileSync("tar", ["-czf", slug + ".tar.gz", "--", slug], { cwd: out, stdio: "inherit" });
