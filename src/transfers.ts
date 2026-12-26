import { lstat, readFile, rename, unlink, mkdir, rmdir } from "fs/promises";
import process from "process";
import { Storage } from "nsh";
import { nativeHttpDownload } from "./certificates";
import { runPrivate } from "./nativeTools";
import { RequestError } from "./protocol";

const textEncoder = new TextEncoder();

// NSH pulls the next slice as the network stack consumes the request.
// Reserve 100% for acceptance of the staged file by the workspace.
export function uploadStream(file: File, progress: (percent: number) => void) {
  const boundary = "nsh-" + crypto.randomUUID();
  const name = file.name.replace(/"/g, "%22").replace(/[\r\n]/g, "");
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
  const prefix = textEncoder.encode(
    "--" +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="' +
      name +
      '"\r\nContent-Type: ' +
      mime +
      "\r\n\r\n",
  );
  const chunkSize = file.size > 4 * 1024 * 1024 ? 262144 : 65536;

  let offset = 0;
  let last = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      progress(0);
      controller.enqueue(prefix);
    },

    async pull(controller) {
      if (offset === file.size) {
        controller.enqueue(textEncoder.encode("\r\n--" + boundary + "--\r\n"));
        controller.close();
        return;
      }

      const data = await file.slice(offset, offset + chunkSize).bytes();
      if (!data.length) {
        throw new Error("Empty upload chunk");
      }

      controller.enqueue(data);
      offset += data.length;
      const percent = Math.min(99, Math.floor((100 * offset) / file.size));

      if (percent > last) {
        last = percent;
        progress(percent);
      }
    },
  });

  return { body, type: "multipart/form-data; boundary=" + boundary };
}

export type Progress = (received: number, total?: number) => void;
const prefix = "transfer:v1:";
const active = new Map<Promise<unknown>, string>();

export async function flushTransfers() {
  await Promise.allSettled(active.keys());
}

export function fileValidator(headers: Headers) {
  const etag = headers.get("etag");

  if (etag && /^"[^"\r\n]+"$/.test(etag)) {
    return etag;
  }

  const modified = headers.get("last-modified");
  return modified && Number.isFinite(Date.parse(modified)) ? modified : "";
}

type Pending = { dir: string; size: number; validator: string };

async function readPending(key: string) {
  const text = await Storage.getItem(key);

  if (!text) {
    return;
  }

  let item: Pending | null;
  try {
    item = JSON.parse(text);
  } catch {
    return;
  }

  if (
    !item ||
    typeof item.dir !== "string" ||
    !/[\\/]\.rc-part-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(item.dir) ||
    !Number.isSafeInteger(item.size) ||
    typeof item.validator !== "string"
  ) {
    return;
  }

  return item;
}

async function discard(key: string, dir: string) {
  const parent = await lstat(dir).catch(() => null);

  if (parent?.isDirectory() && !parent.isSymbolicLink()) {
    await unlink(dir + "/data").catch(() => {});
    await unlink(dir + "/headers").catch(() => {});
    await rmdir(dir).catch(() => {});
  }

  await Storage.removeItem(key);
}

async function hash(input: string) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", textEncoder.encode(input))).toString(
    "hex",
  );
}

export async function clearPartials(account?: string) {
  // Account disposal aborts its requests first. Let curl close its files
  // before clearing their records, without waiting on other workspaces.
  await Promise.allSettled(
    [...active]
      .filter(([, key]) => account === undefined || key === account)
      .map(([job]) => job),
  );

  const start = account === undefined ? prefix : prefix + (await hash(account)) + ":";

  for (const key of await Storage.keys()) {
    if (!key.startsWith(start)) {
      continue;
    }

    const record = await readPending(key);
    if (record) {
      await discard(key, record.dir);
    } else {
      await Storage.removeItem(key);
    }
  }
}

interface Transfer {
  account: string;
  source: string;
  target: string;
  headers: Record<string, string>;
  destination: string;
  size: number;
  validator: string;
  signal: AbortSignal;
  progress: Progress;
}

interface NativeTransfer extends Transfer {
  workspaceKey: string;
}

export function largeDownload(input: Transfer) {
  const job = streamToFile(input);
  active.set(job, input.account);
  return job.finally(() => active.delete(job));
}

export function largeNativeDownload(input: NativeTransfer) {
  const job = streamToFileNative(input);
  active.set(job, input.account);
  return job.finally(() => active.delete(job));
}

function parseDumpedHeaders(raw: string): Record<string, string> {
  const blocks = raw.split(/\r?\n\r?\n/).filter((b) => b.trim());
  const last = blocks[blocks.length - 1] ?? "";
  const headers: Record<string, string> = {};

  for (const line of last.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) {
      continue;
    }

    const name = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (name) {
      headers[name] = val;
    }
  }

  return headers;
}

async function streamToFileNative(input: NativeTransfer) {
  const {
    account,
    source,
    target,
    headers,
    destination,
    size,
    validator,
    signal,
    progress,
    workspaceKey,
  } = input;
  const separator =
    process.platform === "windows"
      ? Math.max(destination.lastIndexOf("/"), destination.lastIndexOf("\\"))
      : destination.lastIndexOf("/");
  const parent = destination.slice(0, separator + 1);

  if (!process.dataDir || !parent) {
    throw new RequestError(0, "error.downloadSize");
  }

  const knownSize = Number.isSafeInteger(size) && size > 0 ? size : 0;
  const key =
    prefix + (await hash(account)) + ":" + (await hash(JSON.stringify([source, destination])));
  const saved = await readPending(key);
  let offset = 0;

  if (knownSize > 0 && saved && saved.dir === parent + ".rc-part-" + saved.dir.slice(-36)) {
    const info = await lstat(saved.dir + "/data").catch(() => null);

    if (
      validator &&
      saved.validator === validator &&
      saved.size === knownSize &&
      info?.isFile() &&
      !info.isSymbolicLink() &&
      info.size < knownSize &&
      (await lstat(saved.dir)).isDirectory()
    ) {
      offset = info.size;
    }

    if (!offset) {
      await discard(key, saved.dir);
    }
  }

  signal.throwIfAborted();
  const dir = offset && saved ? saved.dir : parent + ".rc-part-" + crypto.randomUUID();
  const file = dir + "/data";

  if (!offset) {
    await mkdir(dir, { mode: 0o700 });
  }

  let retain = false;

  try {
    if (knownSize > 0) {
      await Storage.setItem(key, JSON.stringify({ dir, size: knownSize, validator }));
    }

    const reqHeaders: Record<string, string> = { ...headers };
    if (offset) {
      reqHeaders["Range"] = `bytes=${offset}-`;
      reqHeaders["If-Range"] = validator;
    } else if (validator) {
      reqHeaders[validator.startsWith('"') ? "If-Match" : "If-Unmodified-Since"] = validator;
    }

    progress(offset, knownSize || undefined);
    const res = await nativeHttpDownload(target, file, {
      headers: reqHeaders,
      offset,
      maxBytes: knownSize > 0 ? knownSize : 0,
      signal,
      timeoutMs: 3600000,
      workspaceKey,
      onProgress: (received, total) => progress(received, total ?? (knownSize || undefined)),
    }).catch(() => {
      retain = !!validator && knownSize > 0;
      throw new RequestError(0, "error.network");
    });

    const range = (res.headers["content-range"] ?? "").trim().toLowerCase();
    const etag = res.headers["etag"] ?? "";
    const modified = res.headers["last-modified"] ?? "";
    const complete = offset
      ? res.status === 206 && range === `bytes ${offset}-${knownSize - 1}/${knownSize}`
      : res.status === 200;

    if (
      !complete ||
      (validator && (validator.startsWith('"') ? etag : modified) !== validator)
    ) {
      retain = !!offset && (res.status === 0 || res.status >= 500);
      throw new RequestError(0, offset && !retain ? "error.rangeRejected" : "error.network");
    }

    const actual = await lstat(file).catch(() => null);

    if (!actual?.isFile() || (knownSize > 0 && actual.size !== knownSize)) {
      retain =
        !!validator &&
        knownSize > 0 &&
        !!actual?.isFile() &&
        actual.size > 0 &&
        actual.size < knownSize;
      throw new RequestError(0, "error.network");
    }

    signal.throwIfAborted();
    await rename(file, destination);
    progress(actual.size, actual.size);
    return actual.size;
  } finally {
    if (retain) {
      const info = await lstat(file).catch(() => null);
      if (
        !info?.isFile() ||
        info.isSymbolicLink() ||
        info.size <= 0 ||
        info.size >= knownSize
      ) {
        retain = false;
      }
    }

    if (!retain) {
      await discard(key, dir).catch(() => {});
    }
  }
}

async function streamToFile(input: Transfer) {
  const { account, source, target, headers, destination, size, validator, signal, progress } =
    input;
  const separator =
    process.platform === "windows"
      ? Math.max(destination.lastIndexOf("/"), destination.lastIndexOf("\\"))
      : destination.lastIndexOf("/");
  const parent = destination.slice(0, separator + 1);

  if (!process.dataDir || !parent || !Number.isSafeInteger(size) || size <= 0) {
    throw new RequestError(0, "error.downloadSize");
  }

  const key =
    prefix + (await hash(account)) + ":" + (await hash(JSON.stringify([source, destination])));
  const saved = await readPending(key);
  let offset = 0;

  if (saved && saved.dir === parent + ".rc-part-" + saved.dir.slice(-36)) {
    const info = await lstat(saved.dir + "/data").catch(() => null);

    if (
      validator &&
      saved.validator === validator &&
      saved.size === size &&
      info?.isFile() &&
      !info.isSymbolicLink() &&
      info.size < size &&
      (await lstat(saved.dir)).isDirectory()
    ) {
      offset = info.size;
    }

    if (!offset) {
      await discard(key, saved.dir);
    }
  }

  signal.throwIfAborted();
  const dir = offset && saved ? saved.dir : parent + ".rc-part-" + crypto.randomUUID();
  const file = dir + "/data";
  const headerFile = dir + "/headers";

  if (!offset) {
    await mkdir(dir, { mode: 0o700 });
  }

  let retain = false;
  let timer: number | undefined;

  try {
    await Storage.setItem(key, JSON.stringify({ dir, size, validator }));
    if (offset) {
      headers["If-Range"] = validator;
    } else if (validator) {
      headers[validator.startsWith('"') ? "If-Match" : "If-Unmodified-Since"] = validator;
    }

    const config =
      [
        "url = " + JSON.stringify(target),
        "output = " + JSON.stringify(file),
        ...Object.entries(headers).map(([k, v]) => {
          if (/[\r\n\0]/.test(v)) {
            throw new RequestError(0, "error.forbidden");
          }

          return "header = " + JSON.stringify(k + ": " + v);
        }),
      ].join("\n") + "\n";
    progress(offset, size);
    let statInFlight = false;
    let lastReported = offset;
    timer = setInterval(() => {
      if (statInFlight || signal.aborted) {
        return;
      }

      statInFlight = true;
      void lstat(file)
        .then((info) => {
          if (!signal.aborted && info.size < size && info.size !== lastReported) {
            lastReported = info.size;
            progress(info.size, size);
          }
        })
        .catch(() => {})
        .finally(() => {
          statInFlight = false;
        });
    }, 180);

    const args = [
      "-q",
      "--silent",
      "--fail",
      "--globoff",
      "--proto",
      "=https,http",
      "--connect-timeout",
      "15",
      "--speed-time",
      "45",
      "--speed-limit",
      "1",
      "--max-filesize",
      String(size),
      "--dump-header",
      headerFile,
      "--write-out",
      "%{http_code}",
      "--config",
      "-",
    ];

    if (offset) {
      args.push("--continue-at", String(offset));
    }

    const result = await runPrivate(
      process.platform === "windows" ? "curl.exe" : "/usr/bin/curl",
      args,
      config,
      signal,
      3600000,
    ).catch((e) => {
      const code = (e as { code?: string }).code;
      retain = !!validator && code !== "ENOENT";
      throw new RequestError(0, code === "ENOENT" ? "error.transferTool" : "error.network");
    });

    const status = result.output.trim();
    const dumped = parseDumpedHeaders(await readFile(headerFile, "utf8").catch(() => ""));
    const range = (dumped["content-range"] ?? "").trim().toLowerCase();
    const etag = dumped["etag"] ?? "";
    const modified = dumped["last-modified"] ?? "";
    const complete = offset
      ? status === "206" && range === "bytes " + offset + "-" + (size - 1) + "/" + size
      : status === "200";
    if (
      !complete ||
      (validator && (validator.startsWith('"') ? etag : modified) !== validator)
    ) {
      retain = !!offset && (status === "000" || Number(status) >= 500);
      throw new RequestError(0, offset && !retain ? "error.rangeRejected" : "error.network");
    }

    const actual = await lstat(file).catch(() => null);

    if (result.code !== 0 || !actual?.isFile() || actual.size !== size) {
      retain = !!validator && !!actual?.isFile() && actual.size > 0 && actual.size < size;
      throw new RequestError(0, "error.network");
    }

    signal.throwIfAborted();
    await rename(file, destination);
    progress(size, size);
    return size;
  } finally {
    clearInterval(timer);

    if (retain) {
      const info = await lstat(file).catch(() => null);
      if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size >= size) {
        retain = false;
      }
    }

    if (!retain) {
      await discard(key, dir).catch(() => {});
    }
  }
}
