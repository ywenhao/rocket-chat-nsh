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

// A newer manifest has replaced the downloaded target in NSH. Keep the
// checkmark, but only offer to download the newly selected archive.
export type UpdatePhase = "idle" | "downloading" | "ready" | "superseded" | "installing";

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
  readonly canDownload: Accessor<boolean>;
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
  let activeCheck: Promise<void> | undefined;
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
  const canDownload = computed(() => {
    const target = update();
    return (
      target?.status === "available" &&
      !!target.canInstall &&
      (phase() === "idle" || phase() === "superseded")
    );
  });

  const hasSidebarIcon = computed(() => {
    if (updates.kind === "disabled" || updates.kind === "store") {
      return false;
    }

    return update()?.status === "available";
  });

  function checkUpdates(options?: { silent?: boolean }): Promise<void> {
    if (activeCheck) {
      return activeCheck;
    }

    if (!alive || busy() || updates.kind === "disabled" || updates.kind === "store") {
      return Promise.resolve();
    }

    checking.set(true);
    activeCheck = runCheck(!!options?.silent).finally(() => {
      activeCheck = undefined;
      if (alive) {
        checking.set(false);
      }
    });
    return activeCheck;
  }

  async function runCheck(silent: boolean) {
    if (silent) {
      await channelReady;
      if (!alive) {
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

      if (!installedVersion || !alive) {
        return;
      }
    } else {
      channelSelected = true;
    }

    const prev = update();
    const hadDownload = phase() === "ready" || phase() === "superseded";

    if (!silent) {
      error.set("");
      if (!hadDownload) {
        update.set(null);
        progress.set(null);
      }
    }

    try {
      const res = await checkAppUpdate(config.version, channel(), undefined, hadDownload);

      if (!alive) {
        return;
      }

      const available = res.status === "available";
      const older = prev && compareSemver(res.latestVersion, prev.latestVersion) < 0;
      if (silent && !hadDownload && prev?.status === "available" && available && older) {
        return;
      }

      if (!available || (hadDownload && (!res.canInstall || older))) {
        // NSH has cleared or replaced its pending install. A rollback needs
        // a fresh confirmation through the normal changelog.
        phase.set("idle");
        progress.set(null);
        error.set("");
      } else if (hadDownload && res.latestVersion !== prev?.latestVersion) {
        phase.set("superseded");
        progress.set(null);
        error.set("");
      }

      update.set(res);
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
    if (!alive || busy() || !canDownload()) {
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
    if (!alive || busy() || phase() !== "ready") {
      return;
    }

    phase.set("installing");
    error.set("");

    let saved = false;
    try {
      await beforeRestart();
      if (!alive) {
        return;
      }

      saved = true;
      await installAndRestart();
    } catch (e) {
      if (alive) {
        // NSH can select a different archive even when the version is unchanged.
        if (
          saved &&
          (e as { code?: string } | null)?.code === "ERR_NSH_UPDATE_NOT_DOWNLOADED"
        ) {
          phase.set("idle");
          await downloadAvailableUpdate();
          return;
        }

        logEvent(
          "warn",
          "app",
          saved ? `Update install failed: ${String(e)}` : "Could not save before update",
        );
        phase.set("ready");
        error.set(t(saved ? "update.installFailed" : "update.saveFailed"));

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
    canDownload,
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
