import { provisionedServers } from "./preferences";
import { Storage } from "nsh";
import { workspaceURL } from "./protocol";

export interface WorkspaceAddress {
  policy?: "installed" | "managed";
  title: string;
  url: string;
}

const addressKey = "workspaceAddresses:v1";

// Only read address records. Authentication data from another client must never be imported.
export function parseWorkspaceAddresses(raw: string): WorkspaceAddress[] {
  if (raw.length > 1024 * 1024) {
    return [];
  }

  let data: unknown;

  try {
    data = JSON.parse(raw);

    if (data && typeof data === "object" && !Array.isArray(data)) {
      const source = data as Record<string, unknown>;
      if (Array.isArray(source.servers)) {
        data = source.servers;
      } else if (source["rocket.chat.hosts"]) {
        data = source["rocket.chat.hosts"];
      } else if (
        source["rocket.chat"] &&
        typeof source["rocket.chat"] === "object" &&
        "hosts" in source["rocket.chat"]
      ) {
        data = source["rocket.chat"].hosts;
      }
    }

    if (typeof data === "string" && data.trim().startsWith("[")) {
      data = JSON.parse(data);
    }
  } catch {
    return [];
  }

  const entries = new Map<string, WorkspaceAddress>();
  const add = (value: unknown, title?: unknown) => {
    if (
      typeof value !== "string" ||
      !/^https?:\/\//i.test(value) ||
      value.length > 2048 ||
      entries.size >= 100
    ) {
      return;
    }

    try {
      const url = workspaceURL(value);
      const name =
        typeof title === "string" && !/[\u202a-\u202e\u2066-\u2069]/u.test(title)
          ? title.trim().slice(0, 90)
          : "";
      entries.set(url, { title: name || new URL(url).host, url });
    } catch {
      /* Invalid or credential-bearing address. */
    }
  };

  if (typeof data === "string") {
    add(data);
  } else if (Array.isArray(data)) {
    for (const entry of data) {
      if (entry && typeof entry === "object") {
        add(entry.url, entry.title);
      } else {
        add(entry);
      }
    }
  } else if (data && typeof data === "object") {
    for (const [title, address] of Object.entries(data)) {
      add(address, title);
    }
  }

  return [...entries.values()];
}

export function combineWorkspaceAddresses(
  personal: WorkspaceAddress[],
  sources = provisionedServers(),
) {
  const list = new Map<string, WorkspaceAddress>();

  for (const [i, source] of sources.entries()) {
    if (!Array.isArray(source)) {
      continue;
    }

    for (const entry of parseWorkspaceAddresses(JSON.stringify(source))) {
      if (!list.has(entry.url)) {
        list.set(entry.url, { ...entry, policy: i === 0 ? "installed" : "managed" });
      }
    }
  }

  for (const item of personal) {
    if (!list.has(item.url)) {
      list.set(item.url, item);
    }
  }

  return [...list.values()];
}

export async function workspaceAddresses() {
  const saved = parseWorkspaceAddresses(
    (await Storage.getItem(addressKey).catch(() => null)) || "[]",
  );

  return combineWorkspaceAddresses(saved);
}

export function saveWorkspaceAddresses(entries: WorkspaceAddress[]) {
  const personal = entries.filter((entry) => !entry.policy);
  return personal.length
    ? Storage.setItem(addressKey, JSON.stringify(personal))
    : Storage.removeItem(addressKey);
}
