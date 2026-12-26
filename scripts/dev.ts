import { spawn, spawnSync } from "node:child_process";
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
const mirrorTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stageNativeBinary() {
  const stageNative = spawnSync(
    process.execPath,
    [join(root, "scripts", "build-native.ts"), "--stage", join(dir, "assets")],
    { cwd: root, stdio: "inherit" },
  );

  if (stageNative.status !== 0) {
    console.warn(
      "Dev native helper staging skipped (rc-native will be unavailable until Rust/cargo is built).",
    );
  }
}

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

    if (path === "assets" && cleanFolder) {
      stageNativeBinary();
    }
  } catch (error) {
    console.warn(
      "Dev mirror skipped for",
      path,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function scheduleMirror(path: string, cleanFolder = false) {
  const prev = mirrorTimers.get(path);
  if (prev) {
    clearTimeout(prev);
  }

  mirrorTimers.set(
    path,
    setTimeout(() => {
      mirrorTimers.delete(path);
      mirror(path, cleanFolder);
    }, 40),
  );
}

const watchers = folders.map((folder) => {
  mirror(folder, true);
  return watch(join(root, folder), { recursive: true }, (_, file) =>
    scheduleMirror(file ? join(folder, file) : folder, !file),
  );
});

mirror("App.tsx");
watchers.push(
  watch(root, (_, file) => {
    if (file === "App.tsx") {
      scheduleMirror(file);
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
  for (const timer of mirrorTimers.values()) {
    clearTimeout(timer);
  }

  mirrorTimers.clear();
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
