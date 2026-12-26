import process, { type ChildProcess } from "process";

export type NativeEvent = {
  event: string;
  [key: string]: unknown;
};

export interface NativeTransport {
  request<T = unknown>(
    cmd: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T>;

  onEvent(listener: (event: NativeEvent) => void): () => void;

  close(): void;
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer?: number;
  abort?: () => void;
  signal?: AbortSignal;
};

const listeners = new Set<(event: NativeEvent) => void>();
let customTransport: NativeTransport | null = null;
let daemon: ChildProcess | null = null;
let daemonUnavailable = false;
let seq = 0;
const pending = new Map<string, PendingRequest>();
let writeQueue: string[] = [];
let writeTimer: number | undefined;

export function nativeHelperCommand() {
  return process.platform === "windows" ? "asset:/rc-native.exe" : "asset:/rc-native";
}

function broadcastEvent(ev: NativeEvent) {
  for (const listener of Array.from(listeners)) {
    try {
      listener(ev);
    } catch {
      /* Isolate event listener failures. */
    }
  }
}

export function setNativeBridgeTransport(transport: NativeTransport | null) {
  stopNativeBridge();
  customTransport = transport;
  daemonUnavailable = false;

  if (transport) {
    transport.onEvent((ev) => {
      broadcastEvent(ev);
    });
  }
}

export function isNativeHelperAvailable() {
  if (customTransport) {
    return true;
  }

  return !daemonUnavailable && ["linux", "macos", "windows"].includes(process.platform);
}

export function onNativeEvent(listener: (event: NativeEvent) => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function rejectAllPending(message: string) {
  for (const [id, entry] of pending) {
    pending.delete(id);
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
    }

    if (entry.abort && entry.signal) {
      entry.signal.removeEventListener("abort", entry.abort);
    }

    entry.reject(new Error(message));
  }
}

function flushWrites() {
  if (!daemon || !writeQueue.length) {
    return;
  }

  while (writeQueue.length) {
    const line = writeQueue[0];

    try {
      daemon.write(line);
      writeQueue.shift();
    } catch (error) {
      const code = (error as { code?: string })?.code;

      if (code === "ERR_NSH_QUOTA_EXCEEDED") {
        if (writeTimer === undefined) {
          writeTimer = setTimeout(() => {
            writeTimer = undefined;
            flushWrites();
          }, 8);
        }

        return;
      }

      break;
    }
  }
}

function sendLine(payload: object) {
  writeQueue.push(JSON.stringify(payload) + "\n");
  flushWrites();
}

function handleOutputLine(line: string) {
  const trimmed = line.trim();

  if (!trimmed) {
    return;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  if (typeof parsed.event === "string") {
    broadcastEvent(parsed as NativeEvent);
    return;
  }

  if (typeof parsed.id === "string") {
    const entry = pending.get(parsed.id);
    if (!entry) {
      return;
    }

    pending.delete(parsed.id);
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
    }

    if (entry.abort && entry.signal) {
      entry.signal.removeEventListener("abort", entry.abort);
    }

    if (parsed.ok === true) {
      entry.resolve(parsed.result);
    } else {
      entry.reject(
        new Error(typeof parsed.error === "string" ? parsed.error : "Native helper error"),
      );
    }
  }
}

function isUnavailableError(error: unknown) {
  const code = (error as { code?: string })?.code;
  const msg = error instanceof Error ? error.message : typeof error === "string" ? error : "";

  return (
    code === "ENOENT" ||
    code === "ERR_ACCESS_DENIED" ||
    code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" ||
    msg.includes("resolves no asset paths") ||
    msg.includes("asset:/")
  );
}

function ensureDaemon(): ChildProcess {
  if (daemon) {
    return daemon;
  }

  if (daemonUnavailable) {
    throw new Error("Native helper unavailable");
  }

  const cmd = nativeHelperCommand();
  let child: ChildProcess;

  try {
    child = process.spawn(cmd, ["--daemon"], {
      stdin: "pipe",
      lines: true,
    });
  } catch (error) {
    if (isUnavailableError(error)) {
      daemonUnavailable = true;
    }

    throw error;
  }

  daemon = child;
  child.on("stdout", handleOutputLine);
  child.on("exit", (result) => {
    const isCurrent = daemon === child;

    if (isCurrent) {
      daemon = null;
      writeQueue = [];

      if (writeTimer !== undefined) {
        clearTimeout(writeTimer);
        writeTimer = undefined;
      }

      if (result.errorCode === "ENOENT") {
        daemonUnavailable = true;
      }

      rejectAllPending("Native helper exited");
      broadcastEvent({ event: "native-exit", code: result.code ?? null });
    }

    child.dispose();
  });

  return child;
}

export function nativeRequest<T = unknown>(
  cmd: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
  timeoutMs = 30000,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Cancelled"));
  }

  if (customTransport) {
    return customTransport.request<T>(cmd, params, signal, timeoutMs);
  }

  try {
    ensureDaemon();
  } catch (error) {
    return Promise.reject(error);
  }

  const id = "req-" + ++seq;
  return new Promise<T>((resolve, reject) => {
    const entry: PendingRequest = {
      resolve: (v) => resolve(v as T),
      reject,
      signal,
    };

    const cleanupEntry = () => {
      if (!pending.delete(id)) {
        return false;
      }

      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
      }

      if (entry.abort && signal) {
        signal.removeEventListener("abort", entry.abort);
      }

      return true;
    };

    if (timeoutMs > 0) {
      entry.timer = setTimeout(() => {
        if (!cleanupEntry()) {
          return;
        }

        if (daemon) {
          sendLine({ cmd: "cancel", params: { id } });
        }

        reject(new Error("Native helper request timed out"));
      }, timeoutMs);
    }

    if (signal) {
      const onAbort = () => {
        if (!cleanupEntry()) {
          return;
        }

        if (daemon) {
          sendLine({ cmd: "cancel", params: { id } });
        }

        reject(new Error("Cancelled"));
      };

      entry.abort = onAbort;
      signal.addEventListener("abort", onAbort);
    }

    pending.set(id, entry);
    sendLine({ id, cmd, params });
  });
}

export function stopNativeBridge() {
  if (writeTimer !== undefined) {
    clearTimeout(writeTimer);
    writeTimer = undefined;
  }

  writeQueue = [];

  if (customTransport) {
    customTransport.close();
  }

  const child = daemon;
  daemon = null;

  if (child) {
    try {
      child.write(JSON.stringify({ cmd: "shutdown" }) + "\n");
      child.end();
    } catch {
      /* Ignore shutdown write failures. */
    }

    child.kill();
    child.dispose();
  }

  rejectAllPending("Native helper stopped");
}
