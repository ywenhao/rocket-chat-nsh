import process from "process";
import config from "../nsh.json";

const textEncoder = new TextEncoder();

// Sensitive arguments go through stdin. No shell or user-defined executable.
export async function runPrivate(
  command:
    | "/usr/bin/sqlite3"
    | "/usr/bin/hunspell"
    | "/usr/bin/secret-tool"
    | "/usr/bin/curl"
    | "curl.exe",
  args: string[],
  input: string,
  signal?: AbortSignal,
  timeoutMs = 15000,
) {
  if (signal?.aborted) {
    throw new Error("Cancelled");
  }

  const child = process.spawn(command, args, { stdin: "pipe", timeoutMs });
  let retry: number | undefined;
  const abort = () => {
    clearTimeout(retry);
    retry = undefined;
    child.kill();
  };

  signal?.addEventListener("abort", abort);
  const chunks: string[] = [];
  let outputLen = 0;
  let tooLarge = false;

  try {
    const result = await new Promise<{ code?: number | null; errorCode?: string | null }>(
      (resolve, reject) => {
        child.on("stdout", (chunk) => {
          if (tooLarge) {
            return;
          }

          if (outputLen + chunk.length > 4 * 1024 * 1024) {
            tooLarge = true;
            clearTimeout(retry);
            retry = undefined;
            child.kill();
            return;
          }

          chunks.push(chunk);
          outputLen += chunk.length;
        });
        // NSH limits queued stdin to 1 MiB. The offline SQL stream is ASCII
        // (including hex-encoded text) and can span several MiB on reconnect.
        let offset = 0;
        child.on("exit", (result) => {
          clearTimeout(retry);
          retry = undefined;
          resolve(result);
        });

        const write = () => {
          if (tooLarge || signal?.aborted) {
            return;
          }

          try {
            if (command === "/usr/bin/sqlite3") {
              while (offset < input.length) {
                const chunk = input.slice(offset, offset + 65536);
                child.write(chunk);
                offset += chunk.length;
              }
            } else {
              child.write(input);
            }

            child.end();
          } catch (e) {
            const code = (e as { code?: string }).code;

            if (command === "/usr/bin/sqlite3" && code === "ERR_NSH_QUOTA_EXCEEDED") {
              retry = setTimeout(write, 8);
              return;
            }

            if (code === "EPIPE") {
              return;
            }

            clearTimeout(retry);
            retry = undefined;
            child.kill();
            reject(new Error("Cannot write input"));
          }
        };

        write();
      },
    );

    if (tooLarge || signal?.aborted) {
      throw new Error("Cancelled");
    }

    if (result.errorCode) {
      throw Object.assign(new Error("Native command stopped"), { code: result.errorCode });
    }

    const output = chunks.length === 1 ? chunks[0] : chunks.join("");
    return { code: result.code, output };
  } finally {
    clearTimeout(retry);
    retry = undefined;
    signal?.removeEventListener("abort", abort);
    child.dispose();
  }
}

export const hasSecretService = () =>
  process.platform === "linux" && !!process.dataDir && !!process.env.DBUS_SESSION_BUS_ADDRESS;
export type SecretKind = "session" | "exchange";

async function attributes(kind: SecretKind, key: string) {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(key));
  return [
    "application",
    config.id,
    "kind",
    kind,
    "account",
    Buffer.from(digest).toString("hex"),
  ];
}

export const vault = {
  async read(kind: SecretKind, key: string) {
    if (!hasSecretService()) {
      throw new Error("System keyring unavailable");
    }

    const result = await process.run(
      "/usr/bin/secret-tool",
      ["lookup", ...(await attributes(kind, key))],
      {
        timeoutMs: 15000,
      },
    );

    if (result.code !== 0 || !result.stdout) {
      throw new Error("Cannot unlock system keyring");
    }

    return result.stdout.replace(/\n$/, "");
  },

  async write(kind: SecretKind, key: string, value: string) {
    if (!hasSecretService()) {
      throw new Error("System keyring unavailable");
    }

    const result = await runPrivate(
      "/usr/bin/secret-tool",
      ["store", "--label=" + config.name + " · " + kind, ...(await attributes(kind, key))],
      value,
    );

    if (result.code !== 0) {
      throw new Error("Cannot save to system keyring");
    }
  },

  async remove(kind: SecretKind, key: string) {
    if (!hasSecretService()) {
      throw new Error("System keyring unavailable");
    }

    const attrs = await attributes(kind, key);
    const result = await process.run("/usr/bin/secret-tool", ["clear", ...attrs], {
      timeoutMs: 15000,
    });

    if (result.code !== 0 && (result.code !== 1 || result.stderr.trim())) {
      throw new Error("Cannot clear system keyring");
    }

    const remaining = await process.run("/usr/bin/secret-tool", ["search", "--all", ...attrs], {
      timeoutMs: 15000,
    });

    if (
      (remaining.code === 0 &&
        (remaining.stdout.trim() !== "" || remaining.stderr.trim() !== "")) ||
      (remaining.code !== 0 && (remaining.code !== 1 || remaining.stderr.trim() !== ""))
    ) {
      throw new Error("Cannot clear system keyring");
    }
  },
};
