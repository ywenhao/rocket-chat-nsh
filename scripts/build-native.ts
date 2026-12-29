import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cachedHelperMatches } from "./native-cache.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const crateDir = join(root, "native", "rc-native");

function parseArgs(argv: string[]) {
  let target = "";
  let stageDir = "";
  let skipBuild = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      target = argv[++i];
    } else if (arg === "--stage" && argv[i + 1]) {
      stageDir = argv[++i];
    } else if (arg === "--skip-build") {
      skipBuild = true;
    }
  }

  return { target, stageDir, skipBuild };
}

const { target, stageDir, skipBuild } = parseArgs(process.argv.slice(2));
const isWindowsTarget = target ? target.includes("windows") : process.platform === "win32";
const binName = isWindowsTarget ? "rc-native.exe" : "rc-native";
const relativePath = join(target, "release", binName);
const cache = process.env.RC_NATIVE_CACHE_DIR;
const candidate = cache && join(cache, relativePath);
const host =
  process.platform === "linux" && process.arch === "x64" ? "x86_64-unknown-linux-gnu" : "";
const cached = !skipBuild && candidate && cachedHelperMatches(candidate, target || host);
const builtPath = cached ? candidate : join(crateDir, "target", relativePath);

// The workflow exposes the extracted directory only after verifying its digest.
// Each architecture can fall back independently if a cache entry is incomplete.
if (cached) {
  console.log(`Reusing verified native helper ${relativePath}`);
} else if (!skipBuild) {
  const args = ["build", "--release", "--locked"];

  if (target) {
    args.push("--target", target);
  }

  execFileSync("cargo", args, {
    cwd: crateDir,
    stdio: "inherit",
  });
}

const info = statSync(builtPath);
if (!info.size) {
  throw new Error(`Empty native helper binary at ${builtPath}`);
}

if (stageDir) {
  const destDir = resolve(stageDir);
  mkdirSync(destDir, { recursive: true });
  const destPath = join(destDir, binName);
  copyFileSync(builtPath, destPath);

  if (!isWindowsTarget) {
    chmodSync(destPath, 0o755);
  }

  console.log(`Staged ${binName} (${info.size} bytes) -> ${destPath}`);
} else {
  console.log(`Built ${binName} (${info.size} bytes) -> ${builtPath}`);
}
