import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../nsh.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const { id, name } = config;
const basename = "rocketchatnsh";
const out = join(root, "dist");
const dir = join(out, name);

execFileSync("nsh", ["package", "--target", "linux", "--out", out], { cwd: root, stdio: "inherit" });

// NSH uses the GTK application ID as the filename. Keep StartupWMClass and
// the AppStream component ID intact when changing the two file references.
function updateReference(extension: string, from: string, to: string) {
  const path = join(dir, id + extension);
  const source = readFileSync(path, "utf8");
  if (!source.includes(from)) throw new Error(`Missing ${from} in ${path}`);
  writeFileSync(path, source.replace(from, to));
}

updateReference(".desktop", `Icon=${id}\n`, `Icon=${basename}\n`);
updateReference(".metainfo.xml", `>${id}.desktop</launchable>`, `>${basename}.desktop</launchable>`);
for (const extension of [".desktop", ".png", ".metainfo.xml"]) {
  renameSync(join(dir, id + extension), join(dir, basename + extension));
}

// NSH created its archive before the renames.
execFileSync("tar", ["-czf", name + ".tar.gz", "--", name], { cwd: out, stdio: "inherit" });
