import { readFileSync, writeFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import config from "../nsh.json" with { type: "json" };

const root = new URL("../", import.meta.url);
const source = readFileSync(new URL("assets/icon.svg", root), "utf8");
const check = process.argv.includes("--check");
const size = 1024;

// NSH converts the desktop PNGs to the native container for each target.
function render(artwork: number) {
  const inset = (size - artwork) / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <g transform="translate(${inset} ${inset}) scale(${artwork / size})">${source}</g>
  </svg>`;
  return new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
}

const icons = new Map<string, number>();

for (const platform of ["linux", "windows", "macos"] as const) {
  const path = config.icon[platform];
  const artwork = platform === "macos" ? 824 : size;

  if (!path?.endsWith(".png") || (icons.has(path) && icons.get(path) !== artwork)) {
    throw new Error("Invalid icon mapping for " + platform);
  }

  icons.set(path, artwork);
}

for (const [path, artwork] of icons) {
  const target = new URL(path, root);
  const png = render(artwork);

  if (check) {
    if (!readFileSync(target).equals(png)) {
      throw new Error(path + " is out of date. Run pnpm icons.");
    }
  } else {
    writeFileSync(target, png);
  }

  console.log(check ? "Verified" : "Generated", path);
}
