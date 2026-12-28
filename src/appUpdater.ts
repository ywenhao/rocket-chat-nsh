import config from "../nsh.json";
import { cleanup, computed, signal, type Accessor, type Signal } from "nsh";
import { t } from "nsh/i18n";
import { downloadUpdate, installAndRestart, shellInfo, type UpdateProgress } from "nsh/updater";
import { logEvent } from "./logger";
import { managed } from "./preferences";
import { updates } from "./updatePolicy";
import {
  checkAppUpdate,
  compareSemver,
  loadUpdateChannel,
  saveUpdateChannel,
  skipUpdateVersion,
  type UpdateChannel,
  type UpdateResult,
} from "./updater";

export const AUTO_UPDATE_INITIAL_DELAY_MS = 15_000;
export const AUTO_UPDATE_INTERVAL_MS = 4 * 60 * 60 * 1000;

export type UpdatePhase = "idle" | "downloading" | "ready" | "installing";

export interface AppUpdater {
  readonly channel: Signal<UpdateChannel>;
  readonly channelsLocked: boolean;
  readonly checking: Signal<boolean>;
  readonly update: Signal<UpdateResult | null>;
  readonly phase: Signal<UpdatePhase>;
  readonly progress: Signal<UpdateProgress | null>;
  readonly percent: Accessor<number | undefined>;
  readonly error: Signal<string>;
  readonly changelogOpen: Signal<boolean>;
  readonly busy: Accessor<boolean>;
  readonly hasSidebarIcon: Accessor<boolean>;
  checkUpdates: (options?: { silent?: boolean }) => Promise<void>;
  selectChannel: (next: UpdateChannel) => void;
  downloadAvailableUpdate: () => Promise<void>;
  cancelDownload: () => void;
  restartWithUpdate: (options?: { openDialogOnError?: boolean }) => Promise<void>;
  skipCurrentUpdate: () => void;
  openChangelog: () => void;
  closeChangelog: () => void;
  dispose: () => void;
}

export function updateProgressPercent(value: UpdateProgress | null): number | undefined {
  return value?.total
    ? Math.min(100, Math.round((value.received / value.total) * 100))
    : undefined;
}

export function createAppUpdater(beforeRestart: () => Promise<void>): AppUpdater {
  let alive = true;
  let channelSelected = false;
  let updateAbort: AbortController | undefined;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let periodicTimer: ReturnType<typeof setInterval> | undefined;

  const channelsLocked = managed("updateChannel") || updates.kind !== "direct";
  const channel = signal<UpdateChannel>("stable");
  const checking = signal(false);
  const update = signal<UpdateResult | null>(null);
  const phase = signal<UpdatePhase>("idle");
  const progress = signal<UpdateProgress | null>(null);
  const error = signal("");
  const changelogOpen = signal(false);

  const channelReady = loadUpdateChannel()
    .then((saved) => {
      if (alive && !channelSelected && updates.kind === "direct") {
        channel.set(saved);
      }
    })
    .catch(() => {});

  const percent = computed(() => updateProgressPercent(progress()));

  const busy = computed(
    () => checking() || phase() === "downloading" || phase() === "installing",
  );

  const hasSidebarIcon = computed(() => {
    if (updates.kind === "disabled" || updates.kind === "store") {
      return false;
    }

    return update()?.status === "available";
  });

  async function checkUpdates(options?: { silent?: boolean }) {
    const silent = !!options?.silent;

    if (!alive || updates.kind === "disabled" || updates.kind === "store") {
      return;
    }

    if (busy()) {
      return;
    }

    if (silent && phase() === "ready") {
      return;
    }

    if (silent) {
      await channelReady;
      if (!alive || busy() || phase() === "ready") {
        return;
      }

      // Auto-checks only run when a packaged updater runtime is active (avoids
      // unauthenticated GitHub API traffic in unpackaged dev and test runs).
      let installedVersion: string | null = null;
      try {
        installedVersion = (await Promise.resolve(shellInfo())).version ?? null;
      } catch {
        return;
      }

      if (!installedVersion) {
        return;
      }
    } else {
      channelSelected = true;
    }

    checking.set(true);

    if (!silent) {
      update.set(null);
      phase.set("idle");
      progress.set(null);
      error.set("");
    }

    try {
      const res = await checkAppUpdate(config.version, channel());

      if (!alive) {
        return;
      }

      if (silent && phase() !== "idle") {
        return;
      }

      const prev = update();

      if (
        silent &&
        prev?.status === "available" &&
        res.status === "available" &&
        compareSemver(res.latestVersion, prev.latestVersion) < 0
      ) {
        return;
      }

      update.set(res);

      if (res.status !== "available") {
        phase.set("idle");
        progress.set(null);
      }
    } catch (e) {
      if (!alive) {
        return;
      }

      if (silent) {
        logEvent("info", "app", `Background update check skipped: ${String(e)}`);
        return;
      }

      error.set(
        updates.kind === "enterprise"
          ? t("update.managedError")
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      if (alive) {
        checking.set(false);
      }
    }
  }

  function selectChannel(next: UpdateChannel) {
    if (channelsLocked || busy() || next === channel()) {
      return;
    }

    channelSelected = true;
    channel.set(next);
    update.set(null);
    phase.set("idle");
    progress.set(null);
    error.set("");
    changelogOpen.set(false);
    saveUpdateChannel(next);
  }

  async function downloadAvailableUpdate() {
    if (
      !alive ||
      busy() ||
      phase() !== "idle" ||
      update()?.status !== "available" ||
      !update()?.canInstall
    ) {
      return;
    }

    const controller = new AbortController();
    updateAbort = controller;
    phase.set("downloading");
    progress.set(null);
    error.set("");

    try {
      await downloadUpdate(
        (value) => {
          if (alive && !controller.signal.aborted) {
            progress.set(value);
          }
        },
        { signal: controller.signal },
      );

      if (alive && !controller.signal.aborted) {
        phase.set("ready");
      }
    } catch (e) {
      if (alive && !controller.signal.aborted) {
        logEvent("warn", "app", `Update download failed: ${String(e)}`);
        error.set(t("update.downloadFailed"));
      }
    } finally {
      if (updateAbort === controller) {
        updateAbort = undefined;
      }

      if (alive && phase() === "downloading") {
        phase.set("idle");
      }
    }
  }

  function cancelDownload() {
    updateAbort?.abort();
  }

  async function restartWithUpdate(options?: { openDialogOnError?: boolean }) {
    if (!alive || phase() !== "ready") {
      return;
    }

    phase.set("installing");
    error.set("");

    try {
      await beforeRestart();
      await installAndRestart();
    } catch (e) {
      if (alive) {
        logEvent("warn", "app", `Update install failed: ${String(e)}`);
        phase.set("ready");
        error.set(t("update.installFailed"));

        if (options?.openDialogOnError) {
          changelogOpen.set(true);
        }
      }
    }
  }

  function skipCurrentUpdate() {
    const current = update();

    if (!current || busy()) {
      return;
    }

    skipUpdateVersion(current.latestVersion);
    update.set({ ...current, status: "skipped" });
    phase.set("idle");
    progress.set(null);
    error.set("");
    changelogOpen.set(false);
  }

  function openChangelog() {
    if (update()?.status === "available") {
      changelogOpen.set(true);
    }
  }

  function closeChangelog() {
    if (phase() !== "installing") {
      changelogOpen.set(false);
    }
  }

  function dispose() {
    alive = false;
    clearTimeout(initialTimer);
    clearInterval(periodicTimer);
    initialTimer = undefined;
    periodicTimer = undefined;
    updateAbort?.abort();
    updateAbort = undefined;
  }

  if (updates.kind === "direct" || updates.kind === "enterprise") {
    initialTimer = setTimeout(() => {
      initialTimer = undefined;
      void checkUpdates({ silent: true });

      if (alive) {
        periodicTimer = setInterval(() => {
          void checkUpdates({ silent: true });
        }, AUTO_UPDATE_INTERVAL_MS);
      }
    }, AUTO_UPDATE_INITIAL_DELAY_MS);
  }

  cleanup(dispose);

  return {
    channel,
    channelsLocked,
    checking,
    update,
    phase,
    progress,
    percent,
    error,
    changelogOpen,
    busy,
    hasSidebarIcon,
    checkUpdates,
    selectChannel,
    downloadAvailableUpdate,
    cancelDownload,
    restartWithUpdate,
    skipCurrentUpdate,
    openChangelog,
    closeChangelog,
    dispose,
  };
}
