import { mkdir, readFile, readdir, unlink, writeFile } from "fs/promises";
import process from "process";
import { logEvent } from "./logger";
import { webLink } from "./richText";
import { RequestError } from "./protocol";

const directory = process.dataDir
  ? (process.cacheDir ?? process.dataDir) + "/document-preview"
  : "";
let cleaning: Promise<void> | undefined;
const active = new Set<Promise<unknown>>();

export async function flushPreviews() {
  await Promise.allSettled(active);
}

// Poppler can keep its file handles open briefly after cancellation on Windows.
async function removePreview(path: string) {
  for (const delay of [0, 40, 160, 400]) {
    if (delay) {
      await new Promise<void>((done) => setTimeout(done, delay));
    }

    try {
      await unlink(path);
      return;
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") {
        return;
      }
    }
  }

  logEvent("error", "files", "Could not remove temporary document preview");
}

export function cleanPreviews() {
  if (!directory) {
    return;
  }

  cleaning ??= readdir(directory)
    .then(async (names) => {
      const stale = names.filter((name) => /^preview-[0-9a-f-]{36}\.(?:pdf|png)$/.test(name));
      if (stale.length) {
        await Promise.all(stale.map((name) => removePreview(directory + "/" + name)));
      }
    })
    .catch(() => {});
  return cleaning;
}

export function pdfLinks(raw: string) {
  const links = new Map<number, string[]>();

  for (const line of raw.split("\n")) {
    const result = /^\s*(\d+)\s+\S+\s+(https?:\/\/\S+)\s*$/i.exec(line);

    if (
      !result ||
      !webLink(result[2]) ||
      /\.pdf(?:$|[?#])/i.test(result[2]) ||
      result[2].length > 2048
    ) {
      continue;
    }

    const page = Number(result[1]);
    const list = links.get(page) ?? [];
    if (list.length < 12 && !list.includes(result[2])) {
      list.push(result[2]);
    }

    links.set(page, list);
  }

  return links;
}

export interface PdfPage {
  page: number;
  pages: number;
  src: string;
  links: string[];
}

class PdfToolError extends Error {}

function command(name: "pdfinfo" | "pdftoppm", args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    let proc: ReturnType<typeof process.spawn>;
    try {
      proc = process.spawn(name, args, { timeoutMs: 15000 });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      reject(
        code === "ENOENT" || code === "ERR_ACCESS_DENIED"
          ? new PdfToolError()
          : new Error("PDF"),
      );

      return;
    }

    const stop = () => proc.kill();
    signal.addEventListener("abort", stop);
    let text = "";
    proc.on("stdout", (chunk) => {
      if (text.length < 128000) {
        text += chunk;
      }
    });

    proc.on("exit", (result) => {
      signal.removeEventListener("abort", stop);
      proc.dispose();
      if (result.errorCode === "ENOENT" || result.errorCode === "ERR_ACCESS_DENIED") {
        reject(new PdfToolError());
      } else if (result.code !== 0 || result.errorCode || signal.aborted) {
        reject(new Error("PDF"));
      } else {
        resolve(text);
      }
    });
  });
}

export interface PdfSession {
  renderPage(page: number, signal: AbortSignal): Promise<PdfPage>;
  dispose(): Promise<void>;
}

function assertPdfBytes(bytes: Uint8Array) {
  if (!directory) {
    throw new RequestError(0, "error.pdfTools");
  }

  if (
    bytes.length < 5 ||
    bytes[0] !== 0x25 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x44 ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 0x2d
  ) {
    throw new RequestError(0, "error.pdfInvalid");
  }
}

async function renderStagedPage(
  input: string,
  page: number,
  signal: AbortSignal,
  knownPages?: number,
): Promise<PdfPage> {
  const outPrefix = directory + "/preview-" + crypto.randomUUID();
  const output = outPrefix + ".png";

  try {
    signal.throwIfAborted();
    const pages =
      knownPages ??
      Number((await command("pdfinfo", [input], signal)).match(/^Pages:\s*(\d+)/m)?.[1]);

    if (
      !Number.isSafeInteger(pages) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > pages
    ) {
      throw new Error();
    }

    const single = ["-f", String(page), "-l", String(page)];
    const [, urls] = await Promise.all([
      command(
        "pdftoppm",
        [...single, "-scale-to", "1536", "-singlefile", "-png", input, outPrefix],
        signal,
      ),

      command("pdfinfo", [...single, "-url", input], signal).catch(() => ""),
    ]);

    const png = await readFile(output);
    if (png.length < 24 || png[0] !== 137 || png[1] !== 80 || png[2] !== 78 || png[3] !== 71) {
      throw new Error();
    }

    signal.throwIfAborted();
    const pngBuf = Buffer.isBuffer(png)
      ? png
      : Buffer.from(png.buffer, png.byteOffset, png.byteLength);

    return {
      page,
      pages,
      src: "data:image/png;base64," + pngBuf.toString("base64"),
      links: pdfLinks(urls).get(page) ?? [],
    };
  } catch (e) {
    throw new RequestError(
      0,
      e instanceof PdfToolError ? "error.pdfTools" : "error.pdfInvalid",
    );
  } finally {
    await removePreview(output);
  }
}

export function createPdfSession(bytes: Uint8Array): PdfSession {
  let stagedInput = "";
  let staging: Promise<string> | undefined;
  let knownPages: number | undefined;
  let disposed = false;
  let cleaningUp: Promise<void> | undefined;

  async function ensureStaged(signal: AbortSignal): Promise<string> {
    assertPdfBytes(bytes);
    signal.throwIfAborted();

    if (disposed) {
      throw new Error("Disposed");
    }

    if (stagedInput) {
      return stagedInput;
    }

    staging ??= (async () => {
      await cleanPreviews();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const input = directory + "/preview-" + crypto.randomUUID() + ".pdf";
      await writeFile(input, bytes);

      if (disposed) {
        await removePreview(input);
        throw new Error("Disposed");
      }

      stagedInput = input;
      return input;
    })();

    try {
      return await staging;
    } catch (e) {
      staging = undefined;
      throw e;
    }
  }

  return {
    renderPage(page: number, signal: AbortSignal) {
      const task = (async () => {
        const input = await ensureStaged(signal);
        const rendered = await renderStagedPage(input, page, signal, knownPages);
        knownPages = rendered.pages;
        return rendered;
      })();

      active.add(task);
      return task.finally(() => active.delete(task));
    },

    dispose() {
      disposed = true;
      cleaningUp ??= (async () => {
        try {
          if (staging) {
            await staging.catch(() => {});
          }
        } finally {
          if (stagedInput) {
            const target = stagedInput;
            stagedInput = "";
            await removePreview(target);
          }
        }
      })();

      active.add(cleaningUp);
      return cleaningUp.finally(() => active.delete(cleaningUp!));
    },
  };
}

// The native tools only receive random local filenames. Each render removes
// its own input and output even when a document or page gets replaced.
async function render(
  bytes: Uint8Array,
  page: number,
  signal: AbortSignal,
  knownPages?: number,
): Promise<PdfPage> {
  assertPdfBytes(bytes);
  await cleanPreviews();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const input = directory + "/preview-" + crypto.randomUUID() + ".pdf";

  try {
    signal.throwIfAborted();
    await writeFile(input, bytes);
    return await renderStagedPage(input, page, signal, knownPages);
  } catch (e) {
    if (e instanceof RequestError) {
      throw e;
    }

    throw new RequestError(
      0,
      e instanceof PdfToolError ? "error.pdfTools" : "error.pdfInvalid",
    );
  } finally {
    await removePreview(input);
  }
}

export function renderPdf(
  bytes: Uint8Array,
  page: number,
  signal: AbortSignal,
  knownPages?: number,
) {
  const task = render(bytes, page, signal, knownPages);
  active.add(task);
  return task.finally(() => active.delete(task));
}
