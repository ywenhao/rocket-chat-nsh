import { localStamp } from "./language";
import { OffscreenCanvas } from "nsh";
import { t } from "nsh/i18n";
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  StandardFonts,
  drawObject,
  pushGraphicsState,
  popGraphicsState,
  scale,
  type PDFPage,
  type PDFImage,
} from "pdf-lib";
import { deflateSync, inflateSync } from "zlib";
import { RequestError, type Client, type Message, type Identity } from "./protocol";
import { maxDownloadBytes } from "./export";

const width = 595;
const height = 842;
const margin = 36;
const bottom = height - margin - 22;

function printableImage(data: string) {
  if (data.startsWith("data:image/jpeg;base64,")) {
    return true;
  }

  if (!data.startsWith("data:image/png;base64,")) {
    return false;
  }

  // PNGs expand to RGBA in the encoder. Avoid expanding a full-size camera
  // image just to print a thumbnail. Read the dimensions from IHDR first.
  const header = Buffer.from(data.slice(22, 54), "base64");

  if (header.length < 24 || header.toString("ascii", 12, 16) !== "IHDR") {
    return false;
  }

  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return view.getUint32(16) * view.getUint32(20) <= 4 * 1024 * 1024;
}

// NSH renders an opaque page, normally a non-interlaced RGB(A) PNG. PDF's
// PNG predictor accepts those filtered rows directly. Keep compression in
// native zlib instead of decoding and filtering millions of pixels in JS.
async function drawPage(doc: PDFDocument, page: PDFPage, png: Buffer) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const w = view.getUint32(16);
  const h = view.getUint32(20);

  if (png[24] !== 8 || ![2, 6].includes(png[25]) || png[28] !== 0) {
    const image = await doc.embedPng(png);
    page.drawImage(image, { x: 0, y: 0, width, height });
    await image.embed();
    return;
  }

  const chunks: Uint8Array[] = [];

  for (let i = 8; i + 12 <= png.length;) {
    const size = view.getUint32(i);
    if (png.toString("ascii", i + 4, i + 8) === "IDAT") {
      chunks.push(png.subarray(i + 8, i + 8 + size));
    }

    i += size + 12;
  }

  let data = Buffer.concat(chunks);

  if (png[25] === 6) {
    // Filtering acts on each channel independently. Drop just alpha, keeping
    // each row's leading predictor byte and the three filtered color bytes.
    const rows = inflateSync(data);
    if (rows.length !== (4 * w + 1) * h) {
      throw new Error("Unexpected canvas size");
    }

    let source = 0;
    let dest = 0;

    for (let y = 0; y < h; y++) {
      rows[dest++] = rows[source++];

      for (let x = 0; x < w; x++) {
        rows[dest++] = rows[source++];
        rows[dest++] = rows[source++];
        rows[dest++] = rows[source++];
        source++;
      }
    }

    data = deflateSync(rows.subarray(0, dest));
  }

  const ref = doc.context.register(
    doc.context.stream(data, {
      Type: "XObject",
      Subtype: "Image",
      Width: w,
      Height: h,
      ColorSpace: "DeviceRGB",
      BitsPerComponent: 8,
      Filter: "FlateDecode",
      DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: w },
    }),
  );

  const key = page.node.newXObject("Page", ref);
  page.pushOperators(
    pushGraphicsState(),
    scale(width, height),
    drawObject(key),
    popGraphicsState(),
  );
}

export async function exportPDF(
  name: string,
  messages: Message[],
  client: Client,
  signal: AbortSignal,
  me: Identity,
) {
  const doc = await PDFDocument.create();
  doc.setTitle(name);
  doc.setCreator("Rocket Chat NSH");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let bytes = 0;
  let y = 0;
  let canvas!: OffscreenCanvas;
  let pictures: { image: PDFImage; x: number; y: number; width: number; height: number }[] = [];
  let lines: { value: string; x: number; y: number; size: number; width: number }[] = [];

  function startPage() {
    canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#c51c47";
    ctx.font = "bold 15px sans-serif";
    ctx.fillText(name, margin, 38, width - 2 * margin);
    ctx.fillStyle = "#ccd2db";
    ctx.fillRect(margin, 50, width - 2 * margin, 1);
    ctx.font = "10px sans-serif";
    ctx.fillStyle = "#677286";
    ctx.fillText("Rocket Chat NSH     /     " + (doc.getPageCount() + 1), margin, height - 25);
    y = 64;
    lines = [];
    pictures = [];
  }

  async function finishPage() {
    signal.throwIfAborted();
    // Native font fallback covers Chinese and emoji without shipping fonts or
    // fetching them from the workspace. ActualText preserves each original line.
    const png = await canvas.convertToBlob({ type: "image/png", scale: 2 });
    bytes += png.size;
    if (bytes > maxDownloadBytes) {
      throw new RequestError(0, "error.exportSize");
    }

    const page = doc.addPage([width, height]);
    await drawPage(doc, page, Buffer.from(await png.arrayBuffer()));
    for (const { image, ...bounds } of pictures) {
      page.drawImage(image, bounds);
    }

    for (const line of lines) {
      const text = PDFHexString.fromText(line.value);
      page.pushOperators(
        PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
          PDFName.of("Span"),
          "<< /ActualText " + text.toString() + " >>",
        ]),
      );

      const length = Math.max(1, Math.round(line.width / (line.size * 0.5)));
      page.drawText("x".repeat(length), {
        font,
        x: line.x,
        y: height - line.y,
        size: line.size,
        opacity: 0,
      });

      page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent));
    }
  }

  async function fit(space: number) {
    signal.throwIfAborted();
    if (y + space <= bottom) {
      return;
    }

    await finishPage();
    startPage();
  }

  async function paragraph(text: string, x: number, header = false) {
    const size = header ? 12 : 11;

    for (const block of text.split(/\r?\n/)) {
      const chars = Array.from(block);
      if (!chars.length) {
        y += 15;
      }

      for (let start = 0; start < chars.length;) {
        await fit(17);
        const ctx = canvas.getContext("2d");
        ctx.font = (header ? "bold " : "") + size + "px sans-serif";
        ctx.fillStyle = header ? "#263046" : "#394253";
        // Binary search by code point so a long unbroken URL also wraps.
        let lo = 1;
        let hi = Math.min(chars.length - start, 256);

        while (lo < hi) {
          const n = Math.ceil((lo + hi) / 2);

          if (
            ctx.measureText(chars.slice(start, start + n).join("")).width >
            width - margin - x
          ) {
            hi = n - 1;
          } else {
            lo = n;
          }
        }

        let value = chars.slice(start, start + lo).join("");
        if (start + lo < chars.length && value.lastIndexOf(" ") > lo * 0.6) {
          value = value.slice(0, value.lastIndexOf(" ") + 1);
        }

        start += Array.from(value).length;
        lines.push({ value, x, y: y + size, size, width: ctx.measureText(value).width });
        ctx.fillText(value, x, y + size);
        y += 17;
      }
    }
  }

  startPage();

  for (const message of messages) {
    await fit(38);
    const x = margin + (message.tmid ? 18 : 0);
    const author =
      message.username ||
      message.author ||
      (message.uid === me.id ? me.name : message.uid) ||
      t("message.systemAuthor");
    const replies = message.tcount
      ? "   ·   " + t("export.replies", { count: message.tcount })
      : "";
    await paragraph(author + "     " + localStamp(message.time) + replies, x, true);
    if (message.text) {
      await paragraph(message.text, x);
    }

    for (const image of message.images ?? []) {
      try {
        const src = await client.image(image.url, signal);
        // Embed attachments directly. Offscreen canvases can finish rendering
        // before the native image loader has painted a remote attachment.
        const data = printableImage(src) ? src : image.preview;
        if (!data || !printableImage(data)) {
          throw new Error("No printable image");
        }

        const imageBytes = Math.floor(data.length * 0.75);
        if (bytes + imageBytes > maxDownloadBytes) {
          throw new RequestError(0, "error.exportSize");
        }

        const picture = data.startsWith("data:image/png;")
          ? await doc.embedPng(data)
          : await doc.embedJpg(data);
        bytes += imageBytes;
        const bounds = picture.scaleToFit(image.width, image.height);
        await fit(bounds.height + 8);
        pictures.push({ image: picture, x, y: height - y - 3 - bounds.height, ...bounds });
        y += bounds.height + 8;
      } catch (error) {
        if (
          signal.aborted ||
          (error instanceof RequestError && error.key === "error.exportSize")
        ) {
          throw error;
        }

        await paragraph(t("export.noPreview"), x);
      }
    }

    for (const a of message.attachments ?? []) {
      if (a?.description) {
        await paragraph(a.description, x);
      }

      if (a?.title) {
        await paragraph(a.title, x);
      }
    }

    if (!message.attachments?.length && message.attachment) {
      await paragraph(message.attachment, x);
    }

    y += 11;
  }

  await finishPage();
  signal.throwIfAborted();
  return doc.save();
}
