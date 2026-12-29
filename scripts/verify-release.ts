// Runs on the Linux publisher after all four build jobs have uploaded their artifacts.
// Read members to stdout so verification never installs or executes the packaged app.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import config from "../nsh.json" with { type: "json" };
import { checkInstaller, installers } from "./installer-artifacts.ts";

const root = resolve(process.argv[2] ?? "release-assets");
const tag = "v" + config.version;
const repository = config.updater.github;
const prefix = "rocket-chat-nsh-";
const channel = JSON.parse(readFileSync(join(root, "latest.json"), "utf8"));
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const checksums = new Map<string, string>();

for (const line of readFileSync(join(root, "SHA256SUMS.txt"), "utf8")
  .trimEnd()
  .split(/\r?\n/)) {
  const row = /^([a-f0-9]{64})  ([\w.-]+)$/.exec(line);

  if (!row || checksums.has(row[2])) {
    throw new Error("Invalid or duplicate checksum");
  }

  checksums.set(row[2], row[1]);
}

type Artifact = { file: string; sha256: string; bytes: number };

function checkFile(name: string, record?: Artifact) {
  const content = readFileSync(join(root, name));
  const hash = digest(content);

  if (!content.length || checksums.get(name) !== hash) {
    throw new Error("Checksum mismatch for " + name);
  }

  if (
    record &&
    (record.file !== name || record.sha256 !== hash || record.bytes !== content.length)
  ) {
    throw new Error("Build evidence mismatch for " + name);
  }

  checksums.delete(name);
  return content;
}

function inspect(name: string, platform: string) {
  const file = join(root, name);
  const zip = name.endsWith(".zip");
  const mac = platform.startsWith("macos");
  const win = platform.startsWith("windows");
  const expectedRoot = mac
    ? config.name + ".app/"
    : win
      ? config.name + "/"
      : "rocket-chat-nsh/";
  const rootName = expectedRoot.slice(0, -1);
  const list = execFileSync(zip ? "unzip" : "tar", [zip ? "-Z1" : "-tzf", file], {
    encoding: "utf8",
  })
    .trimEnd()
    .split(/\r?\n/);
  const entries = new Set(list);

  if (
    !list.length ||
    entries.size !== list.length ||
    list.some(
      (path) =>
        !path ||
        path.startsWith("/") ||
        path.includes("\\") ||
        path.includes("\0") ||
        /^[A-Za-z]:/.test(path) ||
        path.split("/").includes("..") ||
        (path !== rootName && !path.startsWith(expectedRoot)),
    )
  ) {
    throw new Error("Unexpected archive paths in " + name);
  }

  const details = execFileSync(zip ? "unzip" : "tar", [zip ? "-Z" : "-tvzf", file], {
    encoding: "utf8",
  })
    .trimEnd()
    .split(/\r?\n/);
  const memberLines = zip ? details.slice(2, -1) : details;

  if (memberLines.length !== list.length || memberLines.some((line) => !/^[-d]/.test(line))) {
    throw new Error("Unexpected archive member types in " + name);
  }

  function read(path: string) {
    if (!entries.has(path)) {
      throw new Error(name + " lacks " + path);
    }

    const args = zip
      ? ["-p", file, path.replace(/([\\*?[\]])/g, "\\$1")]
      : ["-xOzf", file, "--no-wildcards", "--", path];
    const value = execFileSync(zip ? "unzip" : "tar", args, {
      maxBuffer: 192 * 1024 * 1024,
    });

    if (!value.length) {
      throw new Error(name + " has an empty " + path);
    }

    return value;
  }

  const base = mac
    ? config.name + ".app/Contents/"
    : win
      ? config.name + "/"
      : "rocket-chat-nsh/";
  const assets = base + (mac ? "Resources/nsh/" : "nsh/");
  const executable = read(
    base + (mac ? "MacOS/RocketChatNSH" : win ? config.name + ".exe" : "RocketChatNSH"),
  );

  const checkArch = (binary: Buffer) =>
    mac
      ? binary.readUInt32LE(0) === 0xfeedfacf &&
        binary.readUInt32LE(4) === (platform.endsWith("aarch64") ? 0x100000c : 0x1000007)
      : win
        ? binary.toString("ascii", 0, 2) === "MZ" &&
          binary.subarray(binary.readUInt32LE(60)).toString("hex", 0, 6) === "504500006486"
        : binary.toString("hex", 0, 6) === "7f454c460201" && binary.readUInt16LE(18) === 62;
  if (!checkArch(executable)) {
    throw new Error("Runner architecture mismatch for " + name);
  }

  const helper = read(assets + "assets/" + (win ? "rc-native.exe" : "rc-native"));

  if (!checkArch(helper)) {
    throw new Error("Native helper architecture mismatch for " + name);
  }

  if (mac) {
    read(base + "Info.plist");
    read(base + "Resources/AppIcon.icns");
  } else if (win) {
    read(assets + "icon.ico");
  } else {
    read(base + config.id + ".png");

    if (
      !read(base + config.id + ".metainfo.xml")
        .toString()
        .includes(`>${config.id}.desktop</launchable>`)
    ) {
      throw new Error("Mismatched AppStream desktop launchable");
    }

    const desktop = read(base + config.id + ".desktop").toString();

    if (
      !desktop.includes("x-scheme-handler/rocketchat;") ||
      !desktop.includes("Icon=" + config.id) ||
      !desktop.includes("StartupWMClass=" + config.id)
    ) {
      throw new Error("Missing Rocket.Chat desktop metadata");
    }
  }

  const app = JSON.parse(read(assets + "app.json").toString());
  const updater = JSON.parse(read(assets + "assets/nsh-updater.json").toString());
  const capabilities = JSON.parse(read(assets + "capabilities.json").toString());

  for (const item of [app, updater]) {
    if (item.id !== config.id || item.name !== config.name || item.version !== config.version) {
      throw new Error("Wrong application identity or version in " + name);
    }
  }

  if (
    updater.build !== config.build ||
    updater.github !== repository ||
    updater.url ||
    updater.publicKey ||
    !capabilities.notifications ||
    !capabilities.network
  ) {
    throw new Error("Wrong updater or capabilities in " + name);
  }

  read(assets + "assets/assets/icon.png");
  return [digest(executable), digest(helper), digest(read(assets + "bundle.nshc"))].join("/");
}

checkFile("latest.json");

if (
  channel.id !== config.id ||
  channel.version !== config.version ||
  Object.keys(channel.platforms).length !== 4
) {
  throw new Error("Unexpected update manifest identity, version or targets");
}

let revision = process.env.GITHUB_SHA;

for (const [label, platform] of Object.entries({
  "linux-x64": "linux-x86_64",
  "windows-x64": "windows-x86_64",
  "macos-arm64": "macos-aarch64",
  "macos-x64": "macos-x86_64",
})) {
  const report = JSON.parse(checkFile("quality-" + label + ".json").toString());
  revision ??= report.commit;

  if (
    !revision ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    report.commit !== revision ||
    report.target !== label ||
    report.version !== config.version ||
    report.build !== config.build ||
    report.appId !== config.id
  ) {
    throw new Error("Inconsistent build metadata for " + label);
  }

  const results = report.headless;

  if (
    !results?.report ||
    results.errors !== 0 ||
    results.failures !== 0 ||
    !Number.isInteger(results.passed) ||
    results.passed <= 0 ||
    !Number.isInteger(results.skipped) ||
    results.skipped < 0 ||
    results.tests !== results.passed + results.skipped
  ) {
    throw new Error("Invalid test results for " + label);
  }

  const xml = checkFile("quality-" + label + ".xml", results.report).toString();
  const suite = xml.match(/<testsuites\b[^>]*>/)?.[0];

  for (const key of ["tests", "skipped", "errors", "failures"]) {
    if (!suite?.includes(" " + key + '="' + results[key] + '"')) {
      throw new Error("Test report mismatch for " + label);
    }
  }

  const primary = prefix + label + (label.startsWith("linux") ? ".tar.gz" : ".zip");
  const update = label.startsWith("macos")
    ? prefix + config.version + "-" + platform + ".tar.gz"
    : primary;
  let identity: string | undefined;

  for (const name of new Set([primary, update])) {
    const record = report.archives.find((row: Artifact) => row.file === name);
    if (!record) {
      throw new Error("Missing build evidence for " + name);
    }

    checkFile(name, record);
    const contents = inspect(name, platform);
    if (identity && contents !== identity) {
      throw new Error("Installer and updater differ for " + platform);
    }

    identity = contents;

    if (name === update) {
      const entry = channel.platforms[platform];

      if (
        entry?.sha256 !== record.sha256 ||
        entry.size !== record.bytes ||
        entry.url !==
          "https://github.com/" +
            repository +
            "/releases/download/" +
            encodeURIComponent(tag) +
            "/" +
            encodeURIComponent(name)
      ) {
        throw new Error("Update manifest mismatch for " + platform);
      }
    }
  }

  for (const name of installers(label)) {
    const record = report.archives.find((row: Artifact) => row.file === name);
    if (!record) {
      throw new Error("Missing installer evidence for " + name);
    }
    checkInstaller(name, checkFile(name, record));
  }

  console.log("Verified", label, tag);
}

if (checksums.size) {
  throw new Error("Unexpected release artifacts: " + [...checksums.keys()].join(", "));
}
