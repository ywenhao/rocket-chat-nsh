import { mkdir, readFile, readdir, stat, unlink } from "fs/promises";
import process, { type ChildProcess } from "process";
import { signal, Storage } from "nsh";
import { runPrivate } from "./nativeTools";

export const supportsCapture = process.platform === "linux";

export type Source = "microphone" | "camera" | "screen";

export class MediaUse {
  private readonly owners = signal(
    new Map<symbol, { sources: readonly Source[]; meeting?: string }>(),
  );

  active() {
    const sources = new Set([...this.owners().values()].flatMap((item) => item.sources));

    return (["microphone", "camera", "screen"] as const).filter((k) => sources.has(k));
  }

  details() {
    return [...this.owners().values()];
  }

  begin(sources: readonly Source[], meeting?: string) {
    const key = Symbol();
    this.owners.update((old) => new Map(old).set(key, { sources, meeting }));

    return () =>
      this.owners.update((old) => {
        const next = new Map(old);
        next.delete(key);
        return next;
      });
  }
}

export type Devices = { microphone: string; speaker: string; camera: string };
export const defaults: Devices = { microphone: "", speaker: "", camera: "" };
export const selected = signal<Devices>({ ...defaults });
const key = "capture-devices:v1";

export function validDevice(kind: keyof Devices, id: unknown): id is string {
  return (
    typeof id === "string" &&
    (!id ||
      (kind === "camera"
        ? /^video\d{1,3}$/.test(id)
        : /^[a-zA-Z0-9_.:@+~-]{1,240}$/.test(id) &&
          !id.startsWith("-") &&
          !id.endsWith(".monitor")))
  );
}

export async function restoreDevices() {
  try {
    const stored = JSON.parse((await Storage.getItem(key)) ?? "null");
    const next = { ...defaults };

    for (const kind of Object.keys(next) as (keyof Devices)[]) {
      if (validDevice(kind, stored?.[kind])) {
        next[kind] = stored[kind];
      }
    }

    selected.set(next);
  } catch {
    /* Device enumeration is optional. */
  }
}

export async function chooseDevice(kind: keyof Devices, id: string) {
  if (!validDevice(kind, id)) {
    return;
  }

  const next = { ...selected(), [kind]: id };
  selected.set(next);
  await Storage.setItem(key, JSON.stringify(next));
}

const DEVICE_LIST_TTL_MS = 3000;
let cachedDevices: {
  at: number;
  value: {
    microphone: string[];
    speaker: string[];
    camera: string[];
  };
} | null = null;
let listingDevices: Promise<{
  microphone: string[];
  speaker: string[];
  camera: string[];
}> | null = null;

export function listDevices(forceRefresh = false) {
  if (!supportsCapture) {
    return Promise.resolve({ microphone: [], speaker: [], camera: [] });
  }

  if (!forceRefresh && cachedDevices && Date.now() - cachedDevices.at < DEVICE_LIST_TTL_MS) {
    return Promise.resolve(cachedDevices.value);
  }

  if (listingDevices) {
    return listingDevices;
  }

  const audio = async (kind: "sources" | "sinks") => {
    const result = await process.run("/usr/bin/pactl", ["list", "short", kind], {
      timeoutMs: 3000,
    });

    if (result.code !== 0) {
      return [];
    }

    return result.stdout
      .split("\n")
      .map((line) => line.split("\t")[1])
      .filter((id) => !!id && validDevice("microphone", id));
  };

  const video = process
    .run("/usr/bin/ffmpeg", ["-hide_banner", "-sources", "v4l2"], { timeoutMs: 3000 })
    .then((r) => [
      ...new Set(
        (r.stdout + r.stderr).match(/\/dev\/video\d{1,3}\b/g)?.map((p) => p.slice(5)) ?? [],
      ),
    ])
    .catch(() => [] as string[]);

  const job = Promise.all([
    audio("sources").catch(() => []),
    audio("sinks").catch(() => []),
    video,
  ]).then(([microphone, speaker, camera]) => {
    const value = {
      microphone,
      speaker,
      camera: camera.filter((id) => validDevice("camera", id)),
    };
    cachedDevices = { at: Date.now(), value };
    return value;
  });

  const run = job.finally(() => {
    if (listingDevices === run) {
      listingDevices = null;
    }
  });
  listingDevices = run;
  return run;
}

const directory = process.dataDir ? (process.cacheDir ?? process.dataDir) + "/capture" : "";
const sessions = new Set<Recorder>();
let clearing: Promise<void> | undefined;

export function clearCaptures() {
  if (!directory) {
    return;
  }

  clearing ??= readdir(directory)
    .then(async (files) => {
      const targets = files.filter((f) => /^take-[\da-f-]{36}\.(wav|webm)$/.test(f));
      if (targets.length) {
        await Promise.all(targets.map((f) => unlink(directory + "/" + f).catch(() => {})));
      }
    })
    .catch(() => {});
  return clearing;
}

export async function stopCaptures() {
  await Promise.allSettled([...sessions].map((s) => s.close()));
}

export type CaptureKind = "audio" | "video";

export function captureOptions(kind: CaptureKind, selection: Devices, path: string) {
  if (
    !validDevice("camera", selection.camera) ||
    !validDevice("microphone", selection.microphone)
  ) {
    throw new Error("Device");
  }

  const args = ["-hide_banner", "-loglevel", "error", "-nostats", "-n"];

  if (kind === "video") {
    args.push(
      "-thread_queue_size",
      "256",
      "-f",
      "v4l2",
      "-i",
      "/dev/" + (selection.camera || "video0"),
    );
  }

  args.push(
    "-thread_queue_size",
    "256",
    "-f",
    "pulse",
    "-i",
    selection.microphone || "default",
  );

  if (kind === "video") {
    args.push(
      "-vf",
      "scale=640:-2",
      "-r",
      "20",
      "-c:v",
      "libvpx",
      "-deadline",
      "realtime",
      "-b:v",
      "650k",
      "-c:a",
      "libopus",
      "-b:a",
      "48k",
      "-t",
      "60",
    );
  } else {
    args.push("-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-t", "180");
  }

  args.push("-fs", "7864320", path);
  return args;
}

export class Recorder {
  readonly path: string;
  private child?: ChildProcess;
  private player?: ChildProcess;
  private stopTimer?: number;
  private closed = false;
  private task?: Promise<void>;

  constructor(readonly kind: CaptureKind) {
    this.path =
      directory + "/take-" + crypto.randomUUID() + (kind === "audio" ? ".wav" : ".webm");
    sessions.add(this);
  }

  start(announce: () => void) {
    if (this.closed || this.task) {
      throw new Error("Recording stopped");
    }

    this.task = this.record(announce);
    return this.task;
  }

  private async record(announce: () => void) {
    if (!directory || !supportsCapture) {
      throw new Error("Recording unavailable");
    }

    await clearCaptures();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (this.closed) {
      return;
    }

    const child = process.spawn(
      "/usr/bin/ffmpeg",
      captureOptions(this.kind, selected(), this.path),
      {
        stdin: "pipe",
        timeoutMs: this.kind === "audio" ? 190000 : 70000,
      },
    );

    this.child = child;

    try {
      const status = new Promise<boolean>((resolve) =>
        child.on("exit", (e) => resolve(e.code === 0 && !e.errorCode)),
      );

      announce();
      const ok = await status;
      if (this.closed) {
        return;
      }

      if (!ok || (await stat(this.path)).size < 100) {
        throw new Error("No recording");
      }
    } finally {
      clearTimeout(this.stopTimer);
      this.stopTimer = undefined;
      this.child = undefined;
      child.dispose();
    }
  }

  stop() {
    const child = this.child;
    if (!child) {
      return;
    }

    try {
      child.write("q\n");
      child.end();
      clearTimeout(this.stopTimer);
      this.stopTimer = setTimeout(() => {
        if (this.child === child) {
          child.kill();
        }
      }, 3000);
    } catch {
      child.kill();
    }
  }

  play() {
    if (this.closed) {
      return Promise.reject(new Error("Recording stopped"));
    }

    const sink = selected().speaker;
    return new Promise<void>((resolve, reject) => {
      if (this.closed) {
        reject(new Error("Recording stopped"));
        return;
      }

      this.player?.kill();
      const proc = process.spawn(
        "/usr/bin/paplay",
        [...(sink ? ["--device=" + sink] : []), this.path],
        {
          timeoutMs: 190000,
        },
      );

      this.player = proc;
      proc.on("exit", (result) => {
        if (this.player === proc) {
          this.player = undefined;
        }

        proc.dispose();
        if (result.code === 0 || this.closed) {
          resolve();
        } else {
          reject(new Error("Playback failed"));
        }
      });
    });
  }

  async file() {
    const data = await readFile(this.path);
    if (this.closed || data.length < 100) {
      throw new Error("No recording");
    }

    return new File(
      [data],
      this.kind + "-" + Date.now() + (this.kind === "audio" ? ".wav" : ".webm"),
      {
        type: this.kind === "audio" ? "audio/wav" : "video/webm",
      },
    );
  }

  async close() {
    this.closed = true;
    clearTimeout(this.stopTimer);
    this.stopTimer = undefined;
    this.child?.kill();
    this.player?.kill();
    await this.task?.catch(() => {});
    await unlink(this.path).catch(() => {});
    sessions.delete(this);
  }
}

export function coordinates(latitude: string, longitude: string): [number, number] | null {
  const parts = [longitude.trim(), latitude.trim()];

  if (parts.some((s) => !/^[-+]?\d{1,3}(\.\d{1,10})?$/.test(s))) {
    return null;
  }

  const [lon, lat] = parts.map(Number);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

export type CertificateInfo = {
  host: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validUntil: string;
  fingerprint: string;
};

// curl's OpenSSL backend reports dates like "Jan  8 13:00:00 2027 GMT".
// QuickJS does not consistently parse this format across platforms.
function certificateDate(raw: string) {
  const match = /^([A-Z][a-z]{2})\s+(\d{1,2}) (\d\d:\d\d:\d\d) (\d{4}) GMT$/.exec(raw);

  if (!match) {
    return raw;
  }

  const month =
    "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(match[1]) + 1;
  return month
    ? match[4] +
        "-" +
        String(month).padStart(2, "0") +
        "-" +
        match[2].padStart(2, "0") +
        " " +
        match[3] +
        " UTC"
    : raw;
}

export async function certificateDetails(
  host: string,
  output: string,
): Promise<CertificateInfo> {
  // The first certificate is the peer's. Never mix it with a later issuer in the chain.
  const pem = /-----BEGIN CERTIFICATE-----([a-zA-Z0-9+/=\s]+)-----END CERTIFICATE-----/.exec(
    output,
  );

  if (!pem || pem.index !== output.indexOf("-----BEGIN CERTIFICATE-----")) {
    throw new Error("Certificate unavailable");
  }

  const lines = output.slice(0, pem.index).split("\n");

  function field(key: string) {
    const value = lines
      .find((l) => l.toLowerCase().startsWith(key + ":"))
      ?.slice(key.length + 1)
      .trim();
    return value?.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 1024) || "—";
  }

  const clean = pem[1].replace(/\s/g, "");

  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error("Empty certificate");
  }

  const bytes = Buffer.from(clean, "base64");

  if (!bytes.length) {
    throw new Error("Empty certificate");
  }

  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return {
    host,
    subject: field("subject"),
    issuer: field("issuer"),
    validFrom: certificateDate(field("start date")),
    validUntil: certificateDate(field("expire date")),
    fingerprint: Buffer.from(digest).toString("hex").toUpperCase().match(/../g)!.join(":"),
  };
}

export async function certificate(base: string, signal: AbortSignal) {
  const site = new URL(base);

  if (site.protocol !== "https:") {
    return;
  }

  if (site.username || site.password) {
    throw new Error("Invalid site");
  }

  // Ask the system verifier on every check. Do not follow redirects, load a
  // user curlrc or send the workspace path, cookies or account credentials.
  const response = await runPrivate(
    process.platform === "windows" ? "curl.exe" : "/usr/bin/curl",
    [
      "-q",
      "--silent",
      "--head",
      "--proto",
      "=https",
      "--max-time",
      "10",
      "--output",
      process.platform === "windows" ? "NUL" : "/dev/null",
      "--write-out",
      "%{ssl_verify_result}\\n%{certs}",
      "--config",
      "-",
    ],

    "url = " + JSON.stringify(site.origin + "/") + "\n",
    signal,
  );

  if (response.code === 60 || response.code === 77 || response.code === 91) {
    throw new Error("Untrusted certificate");
  }

  if (response.code !== 0) {
    throw new Error("Connection failed");
  }

  if (!/^0\r?\n/.test(response.output)) {
    throw new Error("Unverified certificate");
  }

  return certificateDetails(site.host, response.output);
}
