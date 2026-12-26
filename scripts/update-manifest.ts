import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import config from "../nsh.json" with { type: "json" };

const assets = resolve(process.argv[2] ?? "release-assets");
const tag = process.env.GITHUB_REF_NAME ?? `v${config.version}`;

if (
  tag !== "v" + config.version ||
  !("github" in config.updater) ||
  config.updater.github !== "ywenhao/rocket-chat-nsh" ||
  "publicKey" in config.updater
) {
  throw new Error("The public release workflow requires the project GitHub feed");
}

const baseUrl = `https://github.com/${config.updater.github}/releases/download/${encodeURIComponent(tag)}`;
const prefix = config.name.replace(/[^a-z0-9]/gi, "-");
const publishedPrefix = prefix.toLowerCase() + "-" + config.version;
const archives = [
  {
    platform: "linux-x86_64",
    extension: "tar.gz",
    published: "rocket-chat-nsh-linux-x64.tar.gz",
  },

  {
    platform: "windows-x86_64",
    extension: "zip",
    published: "rocket-chat-nsh-windows-x64.zip",
  },

  {
    platform: "macos-aarch64",
    extension: "tar.gz",
    published: `${publishedPrefix}-macos-aarch64.tar.gz`,
  },

  {
    platform: "macos-x86_64",
    extension: "tar.gz",
    published: `${publishedPrefix}-macos-x86_64.tar.gz`,
  },
];

const temporary = mkdtempSync(join(assets, ".manifest-"));

try {
  // NSH infers the platform from its own archive naming convention. Keep
  // the display-name prefix only in temporary aliases for the CLI.
  const inputs = archives.map(({ platform, extension, published }) => {
    const alias = join(temporary, `${prefix}-${config.version}-${platform}.${extension}`);
    linkSync(join(assets, published), alias);
    return alias;
  });

  const notesPath = join(temporary, "release-notes.md");
  const notes = process.env.RELEASE_NOTES;

  if (notes) {
    writeFileSync(notesPath, notes);
  }

  execFileSync(
    "nsh",
    [
      "update-manifest",
      ...inputs,
      "--base-url",
      baseUrl,
      "--out",
      temporary,
      ...(notes ? ["--notes", notesPath] : []),
    ],

    { stdio: "inherit" },
  );

  const manifest = JSON.parse(readFileSync(join(temporary, "latest.json"), "utf8")) as {
    version: string;
    id: string;
    platforms: Record<string, { url: string; sha256: string; size: number }>;
  };

  if (
    manifest.version !== config.version ||
    manifest.id !== config.id ||
    Object.keys(manifest.platforms).length !== archives.length
  ) {
    throw new Error("Update manifest identity or platform count does not match the release");
  }

  for (const { platform, published } of archives) {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(join(assets, published))) {
      size += chunk.length;
      hash.update(chunk);
    }

    const item = manifest.platforms[platform];
    if (!size || item?.size !== size || item.sha256 !== hash.digest("hex")) {
      throw new Error("Invalid NSH update metadata for " + published);
    }

    item.url = `${baseUrl}/${encodeURIComponent(published)}`;
  }

  writeFileSync(join(assets, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
