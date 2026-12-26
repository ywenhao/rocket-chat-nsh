import { stat, writeFile } from "fs/promises";
import { homedir, platform } from "os";
import { localeSettings } from "nsh";
import { FileDialog } from "nsh/desktop";
import { imageURL, safeFileName, type WireAttachment } from "./images";
import { RequestError, type Identity, type Message, type Room } from "./protocol";

export type ExportMethod = "email" | "file" | "download";

export type ExportFormat = "html" | "json" | "pdf";

export type RoomExport =
  | { rid: string; type: "file"; format: "html" | "json"; dateFrom?: string; dateTo?: string }
  | {
      rid: string;
      type: "email";
      messages: string[];
      toUsers: string[];
      toEmails: string[];
      subject: string;
    };
type ExportPermissions = { mail: string[]; pdf: string[] };

export function exportAccess(me: Identity, room: Room, permissions?: ExportPermissions) {
  const roles = me.roles ?? [];
  const allowed = !!(
    permissions &&
    room.exportable &&
    !room.encrypted &&
    permissions.mail.some((role) => roles.includes(role) || room.roles?.includes(role))
  );

  // Rocket.Chat checks mail-messages in the room and the PDF permission globally.
  return { allowed, pdf: allowed && !!permissions?.pdf.some((role) => roles.includes(role)) };
}

export function validDates(from: string, to: string) {
  const valid = (s: string) => {
    if (!s) {
      return true;
    }

    if (!/^\d{4}-\d\d-\d\d$/.test(s) || !Number.isFinite(Date.parse(s))) {
      return false;
    }

    return new Date(s).toISOString().slice(0, 10) === s;
  };

  return valid(from) && valid(to) && (!from || !to || from <= to);
}

export function emailAddresses(value: string) {
  if (!value.trim()) {
    return [];
  }

  const parts = value.split(/[,，]/).map((part) => part.trim());

  if (parts.some((address) => !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(address))) {
    return null;
  }

  return [...new Set(parts)];
}

export function selectable(message: Message, rid: string) {
  return (
    message.rid === rid &&
    !message.placeholder &&
    !message.decrypted &&
    !message.sealed &&
    !message.encryptedRaw &&
    message.systemType !== "e2e" &&
    !!message.id
  );
}

function iso(time: number | undefined) {
  return time && Number.isFinite(new Date(time).getTime())
    ? new Date(time).toISOString()
    : undefined;
}

// Project the fields used by the official JSON download. Never serialize the
// client, account settings, raw message payload, or authentication parameters.
function attachmentData(a: WireAttachment, base: string) {
  const file = (url?: string) => (url && imageURL(base, url) ? url : undefined);
  const { width, height } = a.image_dimensions ?? {};

  return {
    ts: typeof a.ts === "object" ? iso(a.ts?.$date) : a.ts,
    title: a.title,
    title_link: file(a.title_link),
    title_link_download: a.title_link_download,
    image_dimensions: width && height ? { width, height } : undefined,
    image_preview:
      a.image_preview && /^[A-Za-z0-9+/]+=*$/.test(a.image_preview)
        ? a.image_preview
        : undefined,
    image_url: file(a.image_url),
    image_type: a.image_type,
    image_size: a.image_size,
    type: a.type,
    description: a.description,
  };
}

export function exportJSON(
  room: Room,
  me: Identity,
  base: string,
  items: Message[],
  ids: ReadonlySet<string>,
) {
  const messages = items.filter(
    (m) => selectable(m, room.id) && (ids.has(m.id) || (m.tmid && ids.has(m.tmid))),
  );

  return JSON.stringify(
    {
      roomId: room.id,
      roomName: room.name,
      userExport: { id: me.id, username: me.profile.username, name: me.name, roles: me.roles },
      exportDate: new Date().toISOString(),
      messages: messages.map((m) => ({
        _id: m.id,
        ts: iso(m.time),
        u: {
          _id: m.uid,
          username: m.username,
          name: m.author || (m.uid === me.id ? me.name : undefined),
        },

        msg: m.text,
        _updatedAt: iso(m.updated),
        tlm: iso(m.tlm),
        replies: m.replies,
        tmid: m.tmid,
        attachments:
          m.attachments?.filter(Boolean).map((a) => attachmentData(a, base)) ??
          (m.attachment ? [{ type: "file", title: m.attachment }] : []),
      })),
    },

    null,
    2,
  );
}

export const maxDownloadBytes = 8 * 1024 * 1024;

async function saveDialogDirectory() {
  const home = homedir();
  const locations = ["Downloads"];

  if (platform() === "linux") {
    if (/^zh/i.test(localeSettings().languages[0] ?? "")) {
      locations.unshift("下载");
    } else {
      locations.push("下载");
    }
  }

  for (const name of locations) {
    const path = home + "/" + name;
    if ((await stat(path).catch(() => null))?.isDirectory()) {
      return path;
    }
  }

  return undefined;
}

const pendingSavePaths = new Set<string>();

async function saveWithPicker(
  name: string,
  signal: AbortSignal,
  prepare: (path: string) => Promise<string | Uint8Array | number>,
) {
  signal.throwIfAborted();
  const directory = await saveDialogDirectory();
  signal.throwIfAborted();
  const path = await FileDialog.saveFile({ fileName: safeFileName(name), directory }).catch(
    () => {
      throw new RequestError(0, "error.saveDialog");
    },
  );

  signal.throwIfAborted();

  if (!path) {
    return null;
  }

  const key = platform() === "windows" ? path.toLowerCase() : path;

  if (pendingSavePaths.has(key)) {
    throw new RequestError(0, "error.exportSave");
  }

  pendingSavePaths.add(key);

  try {
    const data = await prepare(path);
    if (typeof data === "number") {
      return { path, size: data };
    }

    signal.throwIfAborted();
    await writeFile(path, data).catch(() => {
      throw new RequestError(0, "error.exportSave");
    });

    return { path, size: typeof data === "string" ? Buffer.byteLength(data) : data.byteLength };
  } finally {
    pendingSavePaths.delete(key);
  }
}

export async function saveDownload(
  format: "json" | "pdf",
  data: string | Uint8Array,
  signal: AbortSignal,
  authorize: () => Promise<void>,
) {
  if (
    (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength) > maxDownloadBytes
  ) {
    throw new RequestError(0, "error.exportSize");
  }

  const stamp = new Date().toISOString().replace(/:/g, "-");
  const file =
    "exportedMessages-" + stamp + "-" + crypto.randomUUID().slice(0, 8) + "." + format;
  const saved = await saveWithPicker(file, signal, async () => {
    await authorize();
    return data;
  });

  return saved?.path ?? null;
}

export function saveAttachment(
  name: string,
  load: (path: string) => Promise<Uint8Array | number>,
  signal: AbortSignal,
) {
  return saveWithPicker(name, signal, async (path) => {
    const data = await load(path);
    if (typeof data === "number") {
      return data;
    }

    if (data.byteLength > maxDownloadBytes) {
      throw new RequestError(0, "error.downloadSize");
    }

    return data;
  });
}

export interface ExportPart {
  from: number;
  to: number;
  path: string;
}

export async function writeExportParts(
  records: Message[],
  save: (part: Message[]) => Promise<string | null>,
  report: (result: ExportPart) => void,
  signal: AbortSignal,
) {
  async function write(from: number, to: number): Promise<boolean> {
    signal.throwIfAborted();
    let path: string | null = "";
    try {
      path = await save(records.slice(from, to));
    } catch (error) {
      if (!(error instanceof RequestError) || error.key !== "error.exportSize") {
        throw error;
      }

      if (to - from > 1) {
        const middle = from + Math.floor((to - from) / 2);

        return (await write(from, middle)) && (await write(middle, to));
      }
    }

    if (path === null) {
      return false;
    }

    signal.throwIfAborted();
    report({ from: from + 1, to, path });
    return true;
  }

  if (records.length) {
    await write(0, records.length);
  }
}
