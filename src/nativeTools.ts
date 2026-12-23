import process from "process";
import config from "../nsh.json";

// Sensitive arguments go through stdin. No shell or user-defined executable.
export async function runPrivate(
  command: "/usr/bin/secret-tool" | "/usr/bin/curl" | "curl.exe",
  args: string[],
  input: string,
  signal?: AbortSignal,
  timeoutMs = 15000,
) {
  if (signal?.aborted) throw new Error("Cancelled");
  const child = process.spawn(command, args, { stdin: "pipe", timeoutMs });
  const abort = () => child.kill();
  signal?.addEventListener("abort", abort);
  let output = "",
    tooLarge = false;
  try {
    const result = await new Promise<{ code?: number | null; errorCode?: string | null }>(
      (resolve, reject) => {
        child.on("stdout", (chunk) => {
          if (tooLarge) return;
          if (output.length + chunk.length > 4 * 1024 * 1024) {
            tooLarge = true;
            child.kill();
            return;
          }
          output += chunk;
        });
        child.on("exit", resolve);
        try {
          child.write(input);
          child.end();
        } catch {
          child.kill();
          reject(new Error("Cannot write input"));
        }
      },
    );
    if (tooLarge || signal?.aborted) throw new Error("Cancelled");
    if (result.errorCode) throw new Error("Native command stopped");
    return { code: result.code, output };
  } finally {
    signal?.removeEventListener("abort", abort);
    child.dispose();
  }
}

export const hasSecretService = () =>
  process.platform === "linux" && !!process.dataDir && !!process.env.DBUS_SESSION_BUS_ADDRESS;
export type SecretKind = "session" | "exchange";
async function attributes(kind: SecretKind, key: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return ["application", config.id, "kind", kind, "account", Buffer.from(digest).toString("hex")];
}
export const vault = {
  async read(kind: SecretKind, key: string) {
    if (!hasSecretService()) throw new Error("System keyring unavailable");
    const result = await process.run("/usr/bin/secret-tool", ["lookup", ...(await attributes(kind, key))], {
      timeoutMs: 15000,
    });
    if (result.code !== 0 || !result.stdout) throw new Error("Cannot unlock system keyring");
    return result.stdout.replace(/\n$/, "");
  },
  async write(kind: SecretKind, key: string, value: string) {
    if (!hasSecretService()) throw new Error("System keyring unavailable");
    const result = await runPrivate(
      "/usr/bin/secret-tool",
      ["store", "--label=" + config.name + " · " + kind, ...(await attributes(kind, key))],
      value,
    );
    if (result.code !== 0) throw new Error("Cannot save to system keyring");
  },
  async remove(kind: SecretKind, key: string) {
    if (!hasSecretService()) throw new Error("System keyring unavailable");
    const result = await process.run("/usr/bin/secret-tool", ["clear", ...(await attributes(kind, key))], {
      timeoutMs: 15000,
    });
    if (result.code !== 0 && (result.code !== 1 || result.stderr.trim()))
      throw new Error("Cannot clear system keyring");
  },
};
