import { localNumber } from "./language";

export const maxAttachmentBytes = 16 * 1024 * 1024;

export function allowedUploadType(type: string, allow = "", block = "") {
  const mime = type.toLowerCase().split(";")[0].trim();
  const family = mime.split("/")[0] + "/*";
  const matches = (list: string) =>
    list
      .toLowerCase()
      .split(",")
      .some((item) => {
        const rule = item.trim();
        return rule === "*" || rule === "*/*" || (!!mime && (rule === mime || rule === family));
      });
  return !matches(block) && (!allow.trim() || matches(allow));
}

export interface WireFile {
  _id?: string;
  name?: string;
  type?: string;
  size?: number;
}

export interface WireAttachment {
  actions?: {
    type?: string;
    text?: string;
    url?: string;
    msg?: string;
    msgId?: string;
    msg_in_chat_window?: boolean;
    msg_processing_type?: string;
  }[];
  type?: string;
  ts?: string | number | { $date: number };
  title?: string;
  title_link?: string;
  title_link_download?: boolean;
  image_url?: string;
  image_size?: number;
  image_type?: string;
  image_preview?: string;
  image_dimensions?: { width?: number; height?: number };
  image_alt?: string;
  description?: string;
  collapsed?: boolean;
  author_name?: string;
  author_link?: string;
  author_icon?: string;
  message_link?: string;
  text?: string;
  color?: string;
  thumb_url?: string;
  fields?: { title?: string; value?: string; short?: boolean }[];
}

export interface AttachmentImage {
  title: string;
  url: string;
  downloadUrl?: string | null;
  size?: number;
  width: number;
  height: number;
  preview?: string;
  alt?: string;
  description?: string;
  collapsed?: boolean;
}

export interface AttachmentFile {
  title: string;
  url: string;
  size?: number;
  type?: string;
  description?: string;
}

export function imageType(value?: string | null) {
  const type = typeof value === "string" ? value.split(";")[0].trim().toLowerCase() : "";
  return /^image\/(png|jpeg|gif|webp)$/.test(type) ? type : "";
}

function previewData(value: unknown) {
  // Rocket.Chat normally supplies a blurred, 32-pixel JPEG without a data URL prefix.
  if (
    typeof value !== "string" ||
    value.length > 65536 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    return;
  }

  const type = value.startsWith("/9j/") ? "jpeg" : value.startsWith("iVBORw0KGgo") ? "png" : "";
  return type ? "data:image/" + type + ";base64," + value : undefined;
}

function imageSize(size?: WireAttachment["image_dimensions"]) {
  const w = size?.width;
  const h = size?.height;

  if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
    return { width: 360, height: 360 };
  }

  const scale = Math.min(1, 360 / w, 360 / h);

  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export function messageImages(file?: WireFile, attachments?: WireAttachment[]) {
  const images: AttachmentImage[] = [];

  if (Array.isArray(attachments)) {
    for (const item of attachments) {
      if (
        typeof item?.image_url !== "string" ||
        !item.image_url.includes("/file-upload/") ||
        (item.type && item.type !== "file") ||
        (item.image_type && !imageType(item.image_type))
      ) {
        continue;
      }

      const title = item.title || file?.name || "";
      images.push({
        title,
        url: item.image_url,
        downloadUrl:
          item.title_link_download === false
            ? null
            : typeof item.title_link === "string"
              ? item.title_link
              : undefined,
        size: item.image_size ?? (file?.name === title ? file?.size : undefined),
        ...imageSize(item.image_dimensions),
        preview: previewData(item.image_preview),
        alt: item.image_alt,
        description: item.description,
        collapsed: item.collapsed,
      });
    }
  }

  if (!attachments?.length && imageType(file?.type) && file?._id && file.name) {
    images.push({
      title: file.name,
      url: "/file-upload/" + encodeURIComponent(file._id) + "/" + encodeURIComponent(file.name),
      size: file.size,
      ...imageSize(),
    });
  }

  return images.length ? images : undefined;
}

export function messageFiles(file?: WireFile, attachments?: WireAttachment[]) {
  const files: AttachmentFile[] = [];
  const seen = new Set<string>();

  if (Array.isArray(attachments)) {
    for (const item of attachments) {
      if (item?.image_url && (!item.image_type || imageType(item.image_type))) {
        continue;
      }

      const link = typeof item?.title_link === "string" ? item.title_link : "";
      if (!link.includes("/file-upload/")) {
        continue;
      }

      if (seen.has(link)) {
        continue;
      }

      seen.add(link);
      files.push({
        title: item.title || file?.name || "",
        url: link,
        size: file?.size,
        type: file?.type,
        description: item.description,
      });
    }
  }

  if (!files.length && !imageType(file?.type) && file?._id && file.name) {
    const hasImageAttachment =
      Array.isArray(attachments) && attachments.some((item) => !!item?.image_url);
    if (!hasImageAttachment) {
      files.push({
        title: file.name,
        url:
          "/file-upload/" + encodeURIComponent(file._id) + "/" + encodeURIComponent(file.name),
        size: file.size,
        type: file.type,
      });
    }
  }

  return files.length ? files : undefined;
}

const windowsReservedName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isControlOrBidi(cp: number) {
  return (
    cp <= 0x1f ||
    cp === 0x7f ||
    cp === 0x061c ||
    cp === 0x200e ||
    cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  );
}

export function validUploadName(name: string) {
  return (
    !!name &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name) &&
    !Array.from(name).some((ch) => isControlOrBidi(ch.codePointAt(0)!))
  );
}

export function safeFileName(raw: string) {
  const leaf =
    raw
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? "";
  let out = "";

  for (const ch of leaf) {
    const cp = ch.codePointAt(0) ?? 0;
    out += isControlOrBidi(cp) || '<>:"/\\|?*'.includes(ch) ? "_" : ch;
  }

  let cleaned = out
    .replace(/_+/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();
  if (!cleaned) {
    return "attachment";
  }

  const dot = cleaned.lastIndexOf(".");
  const hasExt = dot > 0 && cleaned.length - dot <= 16;
  let stem = hasExt ? cleaned.slice(0, dot) : cleaned;
  const ext = hasExt ? cleaned.slice(dot) : "";

  if (stem.length + ext.length > 120) {
    stem = stem.slice(0, Math.max(1, 120 - ext.length)).replace(/[. ]+$/, "") || "attachment";
  }

  if (windowsReservedName.test(stem.split(".")[0].trimEnd())) {
    stem = "_" + stem;
  }

  if (stem.length + ext.length > 120) {
    stem = stem.slice(0, Math.max(1, 120 - ext.length)).replace(/[. ]+$/, "") || "attachment";
  }

  cleaned = stem + ext;
  return cleaned || "attachment";
}

export function formatBytes(bytes?: number) {
  if (!bytes || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }

  if (bytes < 1024) {
    return localNumber(bytes) + " B";
  }

  if (bytes < 1024 * 1024) {
    return localNumber(bytes / 1024, 1) + " KB";
  }

  return localNumber(bytes / (1024 * 1024), 1) + " MB";
}

const workspaceUrlCache = new Map<string, { origin: string; prefix: string } | null>();

function parsedBaseUrl(base: string) {
  let cached = workspaceUrlCache.get(base);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const workspace = new URL(base);
    cached = { origin: workspace.origin, prefix: workspace.pathname.replace(/\/+$/, "") };
  } catch {
    cached = null;
  }

  if (workspaceUrlCache.size >= 32) {
    const oldest = workspaceUrlCache.keys().next().value;
    if (oldest !== undefined) {
      workspaceUrlCache.delete(oldest);
    }
  }

  workspaceUrlCache.set(base, cached);
  return cached;
}

// Rebuild only the workspace's file route. Never forward credentials to a URL
// chosen by message text, another tenant, or an attachment's download link.
export function imageURL(base: string, source: string) {
  if (
    !source ||
    source !== source.trim() ||
    source.startsWith("//") ||
    /[\\?#\r\n\t]/.test(source)
  ) {
    return;
  }

  const workspace = parsedBaseUrl(base);
  if (!workspace) {
    return;
  }

  try {
    const prefix = workspace.prefix;
    const path = source.startsWith("/file-upload/") ? prefix + source : source;
    const url = new URL(path, base + "/");

    if (
      url.origin !== workspace.origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(prefix + "/file-upload/")
    ) {
      return;
    }

    const parts = url.pathname.slice(prefix.length + "/file-upload/".length).split("/");
    if (parts.length !== 2 || !/^[\w-]+$/.test(parts[0])) {
      return;
    }

    const name = decodeURIComponent(parts[1]);
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
      return;
    }

    return base + "/file-upload/" + parts[0] + "/" + encodeURIComponent(name);
  } catch {
    return;
  }
}

export async function readImage(response: Response, maxBytes = maxAttachmentBytes) {
  const type = imageType(response.headers.get("content-type"));

  if (
    !response.ok ||
    !type ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxBytes
  ) {
    await response.body?.cancel();
    throw new Error("Invalid image response");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    size += value.byteLength;

    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("Image too large");
    }

    chunks.push(value);
  }

  if (!size) {
    throw new Error("Empty image");
  }

  const buf =
    chunks.length === 1
      ? Buffer.from(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength)
      : Buffer.concat(chunks, size);
  chunks.length = 0;

  return "data:" + type + ";base64," + buf.toString("base64");
}

export async function readBinary(
  response: Response,
  maxBytes: number,
  progress?: (received: number, total?: number) => void,
) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Download failed");
  }

  const length = Number(response.headers.get("content-length"));

  if (length > maxBytes) {
    await response.body.cancel();
    throw new Error("TOO_LARGE");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    size += value.byteLength;

    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("TOO_LARGE");
    }

    chunks.push(value);
    progress?.(size, Number.isSafeInteger(length) && length > 0 ? length : undefined);
  }

  if (length > 0 && !response.headers.get("content-encoding") && size !== length) {
    throw new Error("Truncated download");
  }

  if (chunks.length === 1) {
    return chunks[0];
  }

  const buf = Buffer.concat(chunks, size);
  chunks.length = 0;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}
