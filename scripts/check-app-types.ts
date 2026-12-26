import { spawnSync } from "node:child_process";

// NSH launches the checker directly, so Windows needs the pnpm shim's extension.
const compiler = process.platform === "win32" ? "tsrs.cmd" : "tsrs";
const check = spawnSync("nsh", ["check", "--tsc", compiler], { stdio: "inherit" });
if (check.error) {
  throw check.error;
}

process.exitCode = check.status ?? 1;
