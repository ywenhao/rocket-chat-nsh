export const maxAttachmentBytes = 16 * 1024 * 1024;

export interface WireFile {
  _id?: string;
  name?: string;
  type?: string;
}

export interface WireAttachment {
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
}

export interface AttachmentImage {
  title: string;
  url: string;
  width: number;
  height: number;
  preview?: string;
  alt?: string;
  description?: string;
  collapsed?: boolean;
}

export function imageType(value?: string | null) {
  const type = typeof value === "string" ? value.split(";")[0].trim().toLowerCase() : "";
  return /^image\/(png|jpeg|gif|webp)$/.test(type) ? type : "";
}

function previewData(value: unknown) {
  // Rocket.Chat normally supplies a blurred, 32-pixel JPEG without a data URL prefix.
  if (typeof value !== "string" || value.length > 65536 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
  const type = value.startsWith("/9j/") ? "jpeg" : value.startsWith("iVBORw0KGgo") ? "png" : "";
  return type ? "data:image/" + type + ";base64," + value : undefined;
}

function imageSize(size?: WireAttachment["image_dimensions"]) {
  const w = size?.width,
    h = size?.height;
  if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
    return { width: 360, height: 360 };
  }
  const scale = Math.min(1, 360 / w, 360 / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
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
      )
        continue;
      images.push({
        title: item.title || file?.name || "",
        url: item.image_url,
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
      ...imageSize(),
    });
  }
  return images.length ? images : undefined;
}

// Rebuild only the workspace's file route. Never forward credentials to a URL
// chosen by message text, another tenant, or an attachment's download link.
export function imageURL(base: string, source: string) {
  if (!source || source !== source.trim() || source.startsWith("//") || /[\\?#\r\n\t]/.test(source)) return;
  try {
    const workspace = new URL(base);
    const prefix = workspace.pathname.replace(/\/+$/, "");
    const path = source.startsWith("/file-upload/") ? prefix + source : source;
    const url = new URL(path, base + "/");
    if (
      url.origin !== workspace.origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(prefix + "/file-upload/")
    )
      return;
    const parts = url.pathname.slice(prefix.length + "/file-upload/".length).split("/");
    if (parts.length !== 2 || !/^[\w-]+$/.test(parts[0])) return;
    const name = decodeURIComponent(parts[1]);
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) return;
    return base + "/file-upload/" + parts[0] + "/" + encodeURIComponent(name);
  } catch {
    return;
  }
}

export async function readImage(response: Response) {
  const type = imageType(response.headers.get("content-type"));
  if (
    !response.ok ||
    !type ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxAttachmentBytes
  ) {
    await response.body?.cancel();
    throw new Error("Invalid image response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxAttachmentBytes) {
      await reader.cancel();
      throw new Error("Image too large");
    }
    chunks.push(value);
  }
  if (!size) throw new Error("Empty image");
  return "data:" + type + ";base64," + Buffer.concat(chunks, size).toString("base64");
}
