import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { matchesArchitecture } from "./installer-artifacts.ts";

// build.rs reads the command manifest outside the crate. Neither the desktop
// version nor the TSX bundle is an input to the standalone Rust executable.
const inputs = [
  "native/rc-native",
  "src/nativeCommands.json",
  "scripts/build-native.ts",
  "scripts/installer-artifacts.ts",
  "scripts/native-cache.ts",
  "scripts/package-linux.ts",
  ".github/workflows/release.yml",
  "rust-toolchain*",
  "native/rust-toolchain*",
  ".cargo/config*",
  "native/.cargo/config*",
];

export function cachedHelperMatches(path: string, target: string) {
  const platforms: Record<string, string> = {
    "x86_64-unknown-linux-gnu": "linux-x86_64",
    "x86_64-pc-windows-msvc": "windows-x86_64",
    "aarch64-apple-darwin": "macos-aarch64",
    "x86_64-apple-darwin": "macos-x86_64",
  };

  try {
    return (
      lstatSync(path).isFile() && matchesArchitecture(readFileSync(path), platforms[target])
    );
  } catch {
    return false;
  }
}

export function nativeCacheName(
  files: string[],
  rustc: string,
  cargo: string,
  env: NodeJS.ProcessEnv,
) {
  const flags = Object.keys(env)
    .filter((key) =>
      /^(ImageOS|ImageVersion|SDKROOT|MACOSX_DEPLOYMENT_TARGET|RUSTFLAGS|RUSTC|RUSTC_WRAPPER|CARGO_ENCODED_RUSTFLAGS|CARGO_(BUILD|TARGET|PROFILE)_.*|CC|CFLAGS|CXX|CXXFLAGS|LDFLAGS)$/.test(
        key,
      ),
    )
    .sort()
    .map((key) => [key, env[key]]);
  const hash = createHash("sha256").update(JSON.stringify([rustc, cargo, flags]));

  for (const path of files) {
    hash
      .update(path)
      .update("\0")
      .update(createHash("sha256").update(readFileSync(path)).digest());
  }

  return `rc-native-${process.platform}-${process.arch}-${hash.digest("hex")}`;
}

interface Run {
  id: number;
  head_sha: string;
  head_branch: string;
  event: string;
  path: string;
  conclusion: string;
  head_repository: { id: number } | null;
}

interface Artifact {
  id: number;
  name: string;
  digest: string;
  expired: boolean;
  workflow_run: {
    id: number;
    head_sha: string;
    repository_id: number;
    head_repository_id: number;
  };
}

export function trustedArtifact(
  name: string,
  repoId: number,
  artifacts: Artifact[],
  runs: Run[],
) {
  return artifacts.find(
    (item) =>
      item.name === name &&
      Number.isSafeInteger(item.id) &&
      Number.isSafeInteger(item.workflow_run?.id) &&
      !item.expired &&
      /^sha256:[0-9a-f]{64}$/.test(item.digest) &&
      item.workflow_run?.repository_id === repoId &&
      item.workflow_run.head_repository_id === repoId &&
      runs.some(
        (run) =>
          run.id === item.workflow_run.id &&
          run.head_sha === item.workflow_run.head_sha &&
          run.head_repository?.id === repoId &&
          run.path === ".github/workflows/release.yml" &&
          run.event === "push" &&
          run.conclusion === "success" &&
          /^v\d+\./.test(run.head_branch),
      ),
  );
}

function api(path: string) {
  return JSON.parse(
    execFileSync("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}

function lookup() {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...inputs],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const tool = (command: string, flag: string) =>
    execFileSync(command, [flag], { cwd: "native/rc-native", encoding: "utf8" });
  const name = nativeCacheName(files, tool("rustc", "-Vv"), tool("cargo", "-V"), process.env);
  const output = process.env.GITHUB_OUTPUT;
  if (!output) {
    throw new Error("GITHUB_OUTPUT is required for native cache lookup");
  }
  appendFileSync(output, `name=${name}\n`);

  try {
    const { artifacts } = api(`artifacts?name=${name}&per_page=20`);
    if (!artifacts.length) {
      console.log(`No previous build for ${name}. Building from source.`);
      return;
    }

    const { workflow_runs } = api(
      "workflows/release.yml/runs?event=push&status=success&per_page=100",
    );
    const hit = trustedArtifact(
      name,
      Number(process.env.GITHUB_REPOSITORY_ID),
      artifacts,
      workflow_runs,
    );
    if (!hit) {
      console.log("No trusted release matched the requested artifact. Building from source.");
      return;
    }

    appendFileSync(output, `run=${hit.workflow_run.id}\nartifact=${hit.id}\n`);
    console.log(`Found ${name} in release run ${hit.workflow_run.id}`);
  } catch {
    console.warn("Native build lookup unavailable. Building from source.");
  }
}

if (import.meta.main) {
  lookup();
}
