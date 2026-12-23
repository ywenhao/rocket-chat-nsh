import { execFileSync } from "node:child_process";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import config from "../nsh.json" with { type: "json" };

const assets = resolve(process.argv[2] ?? "release-assets");
const tag = process.env.GITHUB_REF_NAME ?? `v${config.version}`;
if (
  !("github" in config.updater) ||
  config.updater.github !== "ywenhao/rocket-chat-nsh" ||
  "publicKey" in config.updater
)
  throw new Error("The public release workflow requires the project GitHub feed");
const baseUrl = `https://github.com/${config.updater.github}/releases/download/${encodeURIComponent(tag)}`;
const prefix = config.name.replace(/[^a-z0-9]/gi, "-") + "-" + config.version;
const archives = [
  { platform: "linux-x86_64", extension: "tar.gz", published: "rocket-chat-nsh-linux-x64.tar.gz" },
  { platform: "windows-x86_64", extension: "zip", published: "rocket-chat-nsh-windows-x64.zip" },
  { platform: "macos-aarch64", extension: "tar.gz", published: `${prefix}-macos-aarch64.tar.gz` },
  { platform: "macos-x86_64", extension: "tar.gz", published: `${prefix}-macos-x86_64.tar.gz` },
];
const temporary = mkdtempSync(join(assets, ".manifest-"));
try {
  // The NSH CLI infers each platform from its archive name. Keep the existing
  // Linux and Windows download names by giving the CLI temporary aliases.
  const inputs = archives.map(({ platform, extension, published }) => {
    const alias = join(temporary, `${prefix}-${platform}.${extension}`);
    linkSync(join(assets, published), alias);
    return alias;
  });
  const notesPath = join(temporary, "release-notes.md");
  const notes = process.env.RELEASE_NOTES;
  if (notes) writeFileSync(notesPath, notes);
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
    platforms: Record<string, { url: string }>;
  };
  for (const { platform, published } of archives) {
    manifest.platforms[platform].url = `${baseUrl}/${encodeURIComponent(published)}`;
  }
  writeFileSync(join(assets, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
