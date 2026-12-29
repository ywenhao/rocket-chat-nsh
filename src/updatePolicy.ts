import process from "process";
import config from "../nsh.json";
import policy from "./update.json";

type Source = { github?: string; url?: string; publicKey?: string };
type Distribution = { canUpdate?: boolean; store?: { type: string; id: string } | null };

export type UpdatePolicy =
  | { kind: "disabled" }
  | { kind: "store"; url: string }
  | { kind: "direct" }
  | { kind: "enterprise"; origin: string; pathPrefix?: string };

function storeAddress(type: string, id: string) {
  if (typeof id !== "string") {
    return "";
  }

  switch (type) {
    case "apple":
      return /^[1-9]\d{4,15}$/.test(id) ? "https://apps.apple.com/app/id" + id : "";
    case "microsoft":
      return /^[A-Z0-9]{10,15}$/i.test(id) ? "https://apps.microsoft.com/detail/" + id : "";
    case "snap":
      return /^(?=.{2,40}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)
        ? "https://snapcraft.io/" + id
        : "";
    case "flatpak":
      return /^[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*){2,}$/.test(id)
        ? "https://flathub.org/apps/" + id
        : "";
    default:
      return "";
  }
}

// Only build inputs can designate an updater or a store listing. A sandbox
// marker can suppress self-updates, never grant a different installation URL.
export function resolveUpdates(
  build: Distribution,
  source: Source | undefined,
  env: Record<string, string> = {},
): UpdatePolicy {
  // MSI administrators can disable updates for this machine. This cannot
  // enable a disabled feed or supply a different download location.
  if (build.canUpdate !== true || env.ROCKET_CHAT_NSH_DISABLE_UPDATES === "1") {
    return { kind: "disabled" };
  }

  if (build.store != null) {
    const url = storeAddress(build.store.type, build.store.id);
    return url ? { kind: "store", url } : { kind: "disabled" };
  }

  if (env.SNAP_NAME || env.FLATPAK_ID) {
    if (env.SNAP_NAME === "rocket-chat-nsh") {
      return { kind: "store", url: storeAddress("snap", env.SNAP_NAME) };
    }

    if (env.FLATPAK_ID === config.id) {
      return { kind: "store", url: storeAddress("flatpak", config.id) };
    }

    return { kind: "disabled" };
  }

  if (source?.url) {
    try {
      const url = new URL(source.url);

      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        source.publicKey?.trim()
      ) {
        return { kind: "enterprise", origin: url.origin };
      }
    } catch {
      /* Invalid package policy. Fail closed. */
    }

    return { kind: "disabled" };
  }

  if (source?.github === "ywenhao/rocket-chat-nsh" && !source.publicKey) {
    return { kind: "direct" };
  }

  if (source?.github && /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(source.github)) {
    const [owner, repo] = source.github.split("/");

    if (repo !== "." && repo !== ".." && !repo.includes("..")) {
      return {
        kind: "enterprise",
        origin: "https://github.com",
        pathPrefix: "/" + owner.toLowerCase() + "/" + repo.toLowerCase() + "/",
      };
    }
  }

  return { kind: "disabled" };
}

export const updates = resolveUpdates(policy, config.updater, process.env);

export function enterpriseRelease(url: string, origin: string, pathPrefix?: string) {
  try {
    const parsed = new URL(url);

    if (
      parsed.protocol === "https:" &&
      parsed.origin === origin &&
      !parsed.username &&
      !parsed.password &&
      (!pathPrefix || parsed.pathname.toLowerCase().startsWith(pathPrefix))
    ) {
      return parsed.toString();
    }
  } catch {
    /* Keep an invalid manual link out of the UI. */
  }

  return "";
}
