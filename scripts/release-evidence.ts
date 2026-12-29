import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { release, type } from "node:os";
import { join, basename, dirname } from "node:path";
import config from "../nsh.json" with { type: "json" };
import { installers } from "./installer-artifacts.ts";

// Keep evidence outside dist so neither the app nor the updater packages it.
const [label, archive, junit] = process.argv.slice(2);
if (!/^(linux|windows|macos)-(x64|arm64)$/.test(label) || !archive || !junit) {
  throw new Error("Expected a target label, release archive and NSH JUnit report");
}

const xml = readFileSync(junit, "utf8");
const suite = xml.match(/<testsuites\b[^>]*>/)?.[0] ?? "";

function count(field: string) {
  const value = suite.match(new RegExp(" " + field + '="([0-9]+)"'))?.[1];

  if (value === undefined) {
    throw new Error("Missing NSH test count for " + field);
  }

  return Number(value);
}

const tests = count("tests");
const skipped = count("skipped");

if (
  tests <= skipped ||
  count("failures") ||
  count("errors") ||
  !xml.includes("</testsuites>") ||
  xml.match(/<testcase\b/g)?.length !== tests
) {
  throw new Error("Missing, failed or incomplete headless tests");
}

const files = [archive, ...installers(label).map((name) => join(dirname(archive), name))];

if (label.startsWith("macos-")) {
  const arch = label.endsWith("arm64") ? "aarch64" : "x86_64";
  const matches = readdirSync(dirname(archive)).filter((f) =>
    f.endsWith("-" + config.version + "-macos-" + arch + ".tar.gz"),
  );

  if (matches.length !== 1) {
    throw new Error("Expected one matching macOS updater archive");
  }

  files.push(join(dirname(archive), matches[0]));
}

async function digest(path: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }

  if (!bytes) {
    throw new Error("Empty artifact " + path);
  }

  return { file: basename(path), bytes, sha256: hash.digest("hex") };
}

const env = process.env;

function linuxRunner() {
  const path = join(dirname(archive), "rocket-chat-nsh", "RocketChatNSH");
  const elf = execFileSync("readelf", ["--wide", "--dynamic", "--version-info", path], {
    encoding: "utf8",
    env: { ...env, LC_ALL: "C" },
  });

  const libraries = Array.from(elf.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g), (match) => match[1]);
  const versions = Array.from(elf.matchAll(/Name: GLIBC_([\d.]+)/g), (match) => match[1]);
  const glibc = versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);

  if (!glibc || !libraries.length) {
    throw new Error("Missing Linux runtime requirements");
  }

  return { glibc, libraries };
}

const evidence = {
  createdAt: new Date().toISOString(),
  version: config.version,
  build: config.build,
  appId: config.id,
  target: label,
  linuxRunner: label === "linux-x64" ? linuxRunner() : undefined,
  system: {
    os: type(),
    release: release(),
    architecture: process.arch,
    runner: env.ImageOS,
    runnerVersion: env.ImageVersion,
  },

  tools: {
    nsh: execFileSync("nsh", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
  },

  commit:
    env.GITHUB_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  workflow: env.GITHUB_RUN_ID
    ? {
        url:
          env.GITHUB_SERVER_URL +
          "/" +
          env.GITHUB_REPOSITORY +
          "/actions/runs/" +
          env.GITHUB_RUN_ID,
        attempt: env.GITHUB_RUN_ATTEMPT,
      }
    : null,
  archives: await Promise.all(files.map(digest)),
  headless: {
    command: "nsh test --release",
    report: await digest(junit),
    tests,
    passed: tests - skipped,
    skipped,
    failures: 0,
    errors: 0,
    inputs: {
      kind: "mocked Rocket.Chat routes",
      version: "9.1.0",
      locales: ["zh-CN", "en"],
      roles: ["user", "moderator", "admin", "livechat-agent"],
    },
  },

  liveWorkspace: { status: "not run", serverVersion: null, role: null },
  installation: {
    status: env.INSTALLER_TEST_RESULT ?? "not run",
    hostArchitecture: process.arch,
  },
};

writeFileSync("quality-" + label + ".json", JSON.stringify(evidence, null, 2) + "\n");
