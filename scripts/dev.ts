import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../nsh.json" with { type: "json" };

// NSH chooses its storage and OS registration before loading JS. Its bundler
// also rejects assets outside the entry directory, including symlinks.
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = join(root, ".nsh", "development");
mkdirSync(dir, { recursive: true });
const name = config.name + " (development)";
const dev = {
  ...config,
  id: config.id + ".development",
  name,
  window: { ...config.window, title: name },
  schemes: [],
  updater: undefined,
};

writeFileSync(join(dir, "nsh.json"), JSON.stringify(dev, null, 2) + "\n");

const folders = ["src", "locales", "assets"] as const;

function mirror(path: string, cleanFolder = false) {
  const src = join(root, path);
  const dest = join(dir, path);

  try {
    if (cleanFolder) {
      rmSync(dest, { recursive: true, force: true });
    }

    if (existsSync(src)) {
      cpSync(src, dest, { recursive: true });
    } else {
      rmSync(dest, { recursive: true, force: true });
    }
  } catch (error) {
    console.warn(
      "Dev mirror skipped for",
      path,
      error instanceof Error ? error.message : String(error),
    );
  }
}

const watchers = folders.map((folder) => {
  mirror(folder, true);
  return watch(join(root, folder), { recursive: true }, (_, file) =>
    mirror(file ? join(folder, file) : folder, !file),
  );
});

mirror("App.tsx");
watchers.push(
  watch(root, (_, file) => {
    if (file === "App.tsx") {
      mirror(file);
    }
  }),
);

const child = spawn("nsh", ["run", dir, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => child.kill(sig));
}

const shutdown = (code: number) => {
  for (const watcher of watchers) {
    watcher.close();
  }

  process.exitCode = code;
};

child.once("error", (error) => {
  console.error("Failed to start nsh:", error.message);
  shutdown(1);
});

child.once("close", (code) => shutdown(code ?? 1));
