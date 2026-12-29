import { readPreference, savePreference } from "./preferences";
import { updates, enterpriseRelease } from "./updatePolicy";
import { locale, Storage } from "nsh";
import { checkForUpdate, shellInfo } from "nsh/updater";
import { logEvent } from "./logger";

export type UpdateChannel = "stable" | "prerelease";

export interface UpdateResult {
  status: "latest" | "available" | "skipped";
  currentVersion: string;
  latestVersion: string;
  url: string;
  notes: string;
  prerelease: boolean;
  canInstall?: boolean;
}

export interface ServerCompatibility {
  status: "supported" | "clientOutdated" | "unknown";
  serverVersion: string;
  minimumDesktop?: string;
}

const channelKey = "updateChannel";
const skippedKey = "updateSkippedVersion";
const releasesApi = "https://api.github.com/repos/ywenhao/rocket-chat-nsh/releases?per_page=10";

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

export const APP_RELEASES_URL = "https://github.com/ywenhao/rocket-chat-nsh/releases";
const releasesFallbackUrl = APP_RELEASES_URL;

function safeReleaseUrl(raw: unknown): string {
  if (typeof raw !== "string") {
    return releasesFallbackUrl;
  }

  try {
    const parsed = new URL(raw);

    if (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "github.com" &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname.toLowerCase().startsWith("/ywenhao/rocket-chat-nsh/")
    ) {
      return parsed.toString();
    }
  } catch {
    // fall through
  }

  return releasesFallbackUrl;
}

export function parseSemver(version: string): ParsedSemver | null {
  const withoutBuild = version.trim().replace(/^v/i, "").split("+", 1)[0];
  const dash = withoutBuild.indexOf("-");
  const core = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild;
  const prePart = dash >= 0 ? withoutBuild.slice(dash + 1) : "";
  const parts = core.split(".");

  if (parts.length < 2 || parts.length > 3) {
    return null;
  }

  if (parts.some((p) => !/^\d+$/.test(p))) {
    return null;
  }

  const nums = parts.map((p) => Number(p));

  if (nums.some((n) => !Number.isSafeInteger(n) || n < 0)) {
    return null;
  }

  const pre = prePart ? prePart.split(".") : [];

  if (pre.some((id) => !id)) {
    return null;
  }

  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2] ?? 0,
    pre,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (!pa || !pb) {
    return 0;
  }

  if (pa.major !== pb.major) {
    return pa.major - pb.major;
  }

  if (pa.minor !== pb.minor) {
    return pa.minor - pb.minor;
  }

  if (pa.patch !== pb.patch) {
    return pa.patch - pb.patch;
  }

  if (pa.pre.length === 0 && pb.pre.length === 0) {
    return 0;
  }

  if (pa.pre.length === 0) {
    return 1;
  }

  if (pb.pre.length === 0) {
    return -1;
  }

  const len = Math.max(pa.pre.length, pb.pre.length);

  for (let i = 0; i < len; i++) {
    const sa = pa.pre[i];
    const sb = pb.pre[i];
    if (sa === undefined) {
      return -1;
    }

    if (sb === undefined) {
      return 1;
    }

    const isNumA = /^\d+$/.test(sa);
    const isNumB = /^\d+$/.test(sb);

    if (isNumA && isNumB) {
      const na = Number(sa);
      const nb = Number(sb);
      if (na !== nb) {
        return na - nb;
      }
    } else if (isNumA !== isNumB) {
      // SemVer 2.0: numeric identifiers always have lower precedence than non-numeric.
      return isNumA ? -1 : 1;
    } else if (sa !== sb) {
      return sa < sb ? -1 : 1;
    }
  }

  return 0;
}

export async function loadUpdateChannel(): Promise<UpdateChannel> {
  try {
    return (await readPreference(channelKey)) === "prerelease" ? "prerelease" : "stable";
  } catch {
    return "stable";
  }
}

export function saveUpdateChannel(channel: UpdateChannel) {
  savePreference(channelKey, channel);
}

export async function skippedUpdateVersion(): Promise<string> {
  try {
    return (await Storage.getItem(skippedKey)) ?? "";
  } catch {
    return "";
  }
}

export function skipUpdateVersion(version: string) {
  if (version) {
    void Storage.setItem(skippedKey, version).catch(() => {});
  } else {
    void Storage.removeItem(skippedKey).catch(() => {});
  }
}

const inflight = new Map<string, Promise<UpdateResult>>();

export async function checkAppUpdate(
  currentVersion: string,
  channel: UpdateChannel,
  endpoint = releasesApi,
  nativeOnly = false,
): Promise<UpdateResult> {
  if (updates.kind === "disabled" || updates.kind === "store") {
    throw new Error("Updates are managed by the distributor");
  }

  const enterprise = updates.kind === "enterprise" ? updates : null;

  if (enterprise) {
    channel = "stable";
  }

  const language = locale();
  const key = `${channel}|${currentVersion}|${endpoint}|${language}|${nativeOnly}`;
  const existing = inflight.get(key);

  if (existing) {
    return existing;
  }

  const run = (async (): Promise<UpdateResult> => {
    const installedVersion =
      channel === "stable" ? (await Promise.resolve(shellInfo())).version : null;
    if ((enterprise || nativeOnly) && !installedVersion) {
      throw new Error("Installed updater unavailable");
    }

    if (installedVersion) {
      try {
        const update = await checkForUpdate({ locale: language });

        if (!update) {
          return {
            status: "latest",
            currentVersion: installedVersion,
            latestVersion: installedVersion,
            url: enterprise ? "" : releasesFallbackUrl,
            notes: "",
            prerelease: false,
          };
        }

        const skipped = await skippedUpdateVersion();

        return {
          status: skipped === update.version ? "skipped" : "available",
          currentVersion: installedVersion,
          latestVersion: update.version,
          url: enterprise
            ? enterpriseRelease(update.url, enterprise.origin, enterprise.pathPrefix)
            : releasesFallbackUrl + "/tag/" + encodeURIComponent("v" + update.version),
          notes: update.notes ?? "",
          prerelease: false,
          canInstall: update.canInstall,
        };
      } catch (error) {
        if (enterprise) {
          logEvent("warn", "app", "Managed update check failed");
          throw new Error("Managed update check failed");
        }
        // A failed native check preserves the verified download. GitHub's
        // manual links cannot select or replace that archive in NSH.
        if (nativeOnly) {
          throw error;
        }

        // Releases published before the native update feed still have manual downloads.
        logEvent("warn", "app", `Native update check failed: ${String(error)}`);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(endpoint, {
        headers: { accept: "application/vnd.github+json" },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const list = (await response.json()) as unknown;
      if (!Array.isArray(list)) {
        throw new Error("Invalid releases payload");
      }

      const candidates = list
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .filter((item) => !item.draft && (channel === "prerelease" || !item.prerelease))
        .map((item) => ({
          tag: typeof item.tag_name === "string" ? item.tag_name.replace(/^v/i, "") : "",
          url: safeReleaseUrl(item.html_url),
          notes: typeof item.body === "string" ? item.body : "",
          prerelease: !!item.prerelease,
        }))
        .filter((item) => parseSemver(item.tag) !== null)
        .sort((a, b) => compareSemver(b.tag, a.tag));
      const newest = candidates[0];

      if (!newest || compareSemver(newest.tag, currentVersion) <= 0) {
        return {
          status: "latest",
          currentVersion,
          latestVersion: newest?.tag || currentVersion,
          url: newest?.url || releasesFallbackUrl,
          notes: newest?.notes || "",
          prerelease: newest?.prerelease ?? false,
        };
      }

      const skipped = await skippedUpdateVersion();

      return {
        status: skipped === newest.tag ? "skipped" : "available",
        currentVersion,
        latestVersion: newest.tag,
        url: newest.url,
        notes: newest.notes,
        prerelease: newest.prerelease,
      };
    } catch (error) {
      logEvent(
        "warn",
        "app",
        `Update check failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      throw error;
    } finally {
      clearTimeout(timer);
    }
  })();
  inflight.set(key, run);
  try {
    return await run;
  } finally {
    if (inflight.get(key) === run) {
      inflight.delete(key);
    }
  }
}

export function evaluateServerCompatibility(
  serverVersion: string,
  minimumDesktop?: string,
  currentDesktopVersion = "4.20.0",
): ServerCompatibility {
  if (!serverVersion.trim()) {
    return { status: "unknown", serverVersion: "" };
  }

  if (
    minimumDesktop &&
    parseSemver(minimumDesktop) &&
    compareSemver(currentDesktopVersion, minimumDesktop) < 0
  ) {
    return { status: "clientOutdated", serverVersion, minimumDesktop };
  }

  return { status: "supported", serverVersion, minimumDesktop };
}
