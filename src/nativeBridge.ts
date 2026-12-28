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
let customTransportOff: (() => void) | null = null;
let daemon: ChildProcess | null = null;
let daemonUnavailable = false;
let seq = 0;
const pending = new Map<string, PendingRequest>();
const sockets = new Set<string>();
const calls = new Map<string, "rtc-create" | "livekit-join">();
const NATIVE_IDLE_MS = 60_000;
let idleTimer: number | undefined;
let writeQueue: string[] = [];
let writeHead = 0;
let writeOffset = 0;
let writeTimer: number | undefined;
let listenerSnapshot: ((event: NativeEvent) => void)[] | null = null;

export function nativeHelperCommand() {
  return process.platform === "windows" ? "asset:/rc-native.exe" : "asset:/rc-native";
}

function broadcastEvent(ev: NativeEvent) {
  const list = (listenerSnapshot ??= Array.from(listeners));

  for (let i = 0; i < list.length; i++) {
    try {
      list[i](ev);
    } catch {
      /* Isolate event listener failures. */
    }
  }
}

export function setNativeBridgeTransport(transport: NativeTransport | null) {
  void stopNativeBridge();
  customTransportOff?.();
  customTransportOff = null;
  customTransport = transport;
  daemonUnavailable = false;

  if (transport) {
    customTransportOff = transport.onEvent((ev) => {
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
  listenerSnapshot = null;

  return () => {
    listeners.delete(listener);
    listenerSnapshot = null;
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

const WRITE_CHUNK_CHARS = 65536;

function cancelIdleShutdown() {
  if (idleTimer !== undefined) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
}

function isIdle() {
  return !pending.size && !sockets.size && !calls.size && writeHead >= writeQueue.length;
}

function scheduleIdleShutdown() {
  const child = daemon;
  if (!child || idleTimer !== undefined || !isIdle()) {
    return;
  }

  const timer = setTimeout(() => {
    if (daemon !== child || idleTimer !== timer) {
      return;
    }

    idleTimer = undefined;
    if (isIdle()) {
      void stopNativeBridge();
    }
  }, NATIVE_IDLE_MS);
  idleTimer = timer;
}

// A quiet connection can outlive its opening request. Register it before writing
// so a remote close arriving before the reply cannot be undone by a late ack.
function trackSession(cmd: string, params: Record<string, unknown>) {
  const { id, sessionId } = params;
  if (cmd === "ws-open" && typeof id === "string" && !sockets.has(id)) {
    sockets.add(id);
    return () => sockets.delete(id);
  }

  if (
    (cmd === "rtc-create" || cmd === "livekit-join") &&
    typeof sessionId === "string" &&
    !calls.has(sessionId)
  ) {
    calls.set(sessionId, cmd);
    return () => calls.delete(sessionId);
  }

  // The close request itself keeps the helper busy until it settles.
  if (cmd === "ws-close" && typeof id === "string") {
    sockets.delete(id);
  } else if (cmd === "rtc-close" && typeof sessionId === "string") {
    calls.delete(sessionId);
  }

  return undefined;
}

function resetDaemonState() {
  cancelIdleShutdown();
  sockets.clear();
  calls.clear();
  writeQueue = [];
  writeHead = 0;
  writeOffset = 0;

  if (writeTimer !== undefined) {
    clearTimeout(writeTimer);
    writeTimer = undefined;
  }
}

function flushWrites() {
  if (!daemon || writeHead >= writeQueue.length) {
    return;
  }

  while (writeHead < writeQueue.length) {
    const line = writeQueue[writeHead];

    try {
      if (line.length <= WRITE_CHUNK_CHARS && writeOffset === 0) {
        daemon.write(line);
        writeHead++;
      } else {
        while (writeOffset < line.length) {
          let end = Math.min(writeOffset + WRITE_CHUNK_CHARS, line.length);
          if (end < line.length) {
            const lastCode = line.charCodeAt(end - 1);
            if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
              end--;
            }
          }

          daemon.write(line.slice(writeOffset, end));
          writeOffset = end;
        }

        writeHead++;
        writeOffset = 0;
      }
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

      // Broken pipe: detach and recycle the helper immediately so pending requests
      // fail fast instead of hanging until timeout.
      const broken = daemon;
      daemon = null;
      resetDaemonState();
      rejectAllPending("Native helper write failed");
      if (broken) {
        try {
          broken.kill();
        } catch {
          /* Ignore kill failure on already-exited child. */
        }

        try {
          broken.dispose();
        } catch {
          /* Ignore double dispose. */
        }
      }

      broadcastEvent({ event: "native-exit", code: null });
      break;
    }
  }

  if (writeHead >= writeQueue.length) {
    writeQueue = [];
    writeHead = 0;
    writeOffset = 0;
    scheduleIdleShutdown();
  } else if (writeHead > 64 && writeHead * 2 >= writeQueue.length) {
    writeQueue = writeQueue.slice(writeHead);
    writeHead = 0;
  }
}

function sendLine(payload: object) {
  writeQueue.push(JSON.stringify(payload) + "\n");
  flushWrites();
}

function handleOutputLine(line: string) {
  if (!line || (line.length <= 32 && !line.trim())) {
    return;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  if (typeof parsed.event === "string") {
    if (parsed.event === "ws-close" && typeof parsed.id === "string") {
      sockets.delete(parsed.id);
      scheduleIdleShutdown();
    } else if (typeof parsed.sessionId === "string") {
      // A LiveKit room can reconnect its media peer without leaving the room.
      const kind = calls.get(parsed.sessionId);
      if (
        (kind === "rtc-create" && parsed.event === "rtc-closed") ||
        (kind === "livekit-join" &&
          parsed.event === "livekit-state" &&
          (parsed.state === "ended" || parsed.state === "disconnected"))
      ) {
        calls.delete(parsed.sessionId);
        scheduleIdleShutdown();
      }
    }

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
    scheduleIdleShutdown();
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
  child.on("stdout", (line) => {
    if (daemon === child) {
      handleOutputLine(line);
    }
  });
  child.on("exit", (result) => {
    const isCurrent = daemon === child;

    if (isCurrent) {
      daemon = null;
      resetDaemonState();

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

  // Late cleanup must not start another process just to close a dead session.
  if (!daemon && (cmd === "rtc-close" || cmd === "ws-close")) {
    return Promise.resolve({ closed: true } as T);
  }

  try {
    ensureDaemon();
  } catch (error) {
    return Promise.reject(error);
  }

  cancelIdleShutdown();
  const id = "req-" + ++seq;
  return new Promise<T>((resolve, reject) => {
    const undoOpen = trackSession(cmd, params);
    const entry: PendingRequest = {
      resolve: (v) => resolve(v as T),
      reject: (error) => {
        undoOpen?.();
        reject(error);
      },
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

        entry.reject(new Error("Native helper request timed out"));
        if (daemon) {
          sendLine({ cmd: "cancel", params: { id } });
        }
      }, timeoutMs);
    }

    if (signal) {
      const onAbort = () => {
        if (!cleanupEntry()) {
          return;
        }

        entry.reject(new Error("Cancelled"));
        if (daemon) {
          sendLine({ cmd: "cancel", params: { id } });
        }
      };

      entry.abort = onAbort;
      signal.addEventListener("abort", onAbort);
    }

    pending.set(id, entry);
    try {
      sendLine({ id, cmd, params });
    } catch (error) {
      cleanupEntry();
      entry.reject(error);
      scheduleIdleShutdown();
    }
  });
}

export function stopNativeBridge(): Promise<void> {
  resetDaemonState();

  customTransportOff?.();
  customTransportOff = null;

  if (customTransport) {
    customTransport.close();
  }

  const child = daemon;
  daemon = null;
  rejectAllPending("Native helper stopped");

  if (!child) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (forceKill: boolean) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(graceTimer);
      if (forceKill) {
        try {
          child.kill();
        } catch {
          /* Ignore kill failure on already-exited child. */
        }
      }

      try {
        child.dispose();
      } catch {
        /* Ignore double dispose. */
      }

      resolve();
    };

    const graceTimer = setTimeout(() => finish(true), 750);
    child.on("exit", () => finish(false));

    try {
      child.write(JSON.stringify({ cmd: "shutdown" }) + "\n");
      child.end();
    } catch {
      finish(true);
    }
  });
}
