import { readFile, writeFile, rename, unlink, mkdir } from "fs/promises";

const io = { readFile, writeFile, rename, unlink, mkdir };
const recoverable = new Set(["UNKNOWN", "EPERM", "EBUSY", "EACCES", "EXDEV"]);

function code(error: unknown) {
  return (error as { code?: string })?.code ?? "";
}

// Always target the other slot. Even a short write on a volume without atomic
// rename leaves the last committed preferences intact. No session data here.
export function preferenceFiles(directory: string, fs = io) {
  let generation = 0;
  let direct = false;
  const base = directory + "/desktop-preferences-";
  const file = (n: number) => base + (n % 2) + ".json";

  async function remove(path: string) {
    try {
      await fs.unlink(path);
    } catch (e) {
      if (code(e) !== "ENOENT") {
        throw e;
      }
    }
  }

  async function read(path: string) {
    try {
      return JSON.parse(await fs.readFile(path, "utf8")) as unknown;
    } catch (e) {
      if (code(e) === "ENOENT") {
        return null;
      }

      throw e;
    }
  }

  return {
    async policy() {
      return read(directory + "/overridden-settings.json");
    },

    async restore() {
      let data: unknown;
      let damaged = false;
      const slots = await Promise.all(
        ([0, 1] as const).map((slot) =>
          read(file(slot)).then(
            (value) => ({ slot, ok: true as const, value }),
            () => ({ slot, ok: false as const, value: null }),
          ),
        ),
      );

      for (const item of slots) {
        if (!item.ok) {
          damaged = true;
          continue;
        }

        const value = item.value as {
          revision: number;
          preferences: unknown;
        } | null;

        if (!value) {
          continue;
        }

        if (
          !Number.isSafeInteger(value.revision) ||
          value.revision < 1 ||
          value.revision % 2 !== item.slot ||
          !value.preferences ||
          typeof value.preferences !== "object" ||
          Array.isArray(value.preferences)
        ) {
          damaged = true;
          continue;
        }

        if (value.revision > generation) {
          generation = value.revision;
          data = value.preferences;
        }
      }

      return { data, damaged };
    },

    async save(preferences: Record<string, string>) {
      const revision = generation + 1;
      const path = file(revision);
      const temp = base + "pending";
      const content = JSON.stringify({ revision, preferences });
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });

      if (!direct) {
        await fs.writeFile(temp, content);
        try {
          await fs.rename(temp, path);
        } catch (e) {
          await remove(temp).catch(() => {});
          if (!recoverable.has(code(e))) {
            throw e;
          }

          await fs.writeFile(path, content);
          direct = true;
        }
      } else {
        await fs.writeFile(path, content);
      }

      generation = revision;
    },

    async clear() {
      for (const path of [file(0), file(1), base + "pending"]) {
        await remove(path);
      }
    },
  };
}
