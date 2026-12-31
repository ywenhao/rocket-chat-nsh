import {
  Canvas,
  effect,
  openUrl,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type CanvasRenderingContext2D,
} from "nsh";
import { Dialog, HoverCard, Progress, TextView } from "nsh/base";
import { currentWindow, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import type { AppUpdater } from "./appUpdater";
import {
  dialogBackdrop,
  dialogMotion,
  pressTransition,
  Spinner,
  transformTransition,
} from "./motion";
import { useDismiss, useMountDismiss } from "./overlay";
import { webLink } from "./richText";
import { palette as c } from "./theme";
import { Action, Icon, Tool, useMainPopup } from "./ui";

const RING_SIZE = 30;
const RING_STROKE = 2.2;
const UPDATE_ICON_COLOR = "#f1f3f7";
const UPDATE_ERROR_COLOR = "#ffb961";
const UPDATE_TRACK_COLOR = "rgba(241, 243, 247, 0.16)";

export function drawUpdateProgressRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  percent: number,
) {
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.max(1, Math.min(cx, cy) - RING_STROKE / 2);

  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = RING_STROKE;
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = UPDATE_TRACK_COLOR;
  ctx.stroke();

  if (percent > 0) {
    const start = -Math.PI / 2;
    const sweep = (Math.min(100, percent) / 100) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, start, start + sweep);
    ctx.strokeStyle = UPDATE_ICON_COLOR;
    ctx.stroke();
  }
}

const popoverStartingStyle = { opacity: 0, translate: [0, 4] as [number, number] };

function openSafeReleaseUrl(url: string) {
  const safe = webLink(url);

  if (safe) {
    void openUrl(safe).catch(() => {});
  }
}

export function SidebarUpdateButton(p: { updater: AppUpdater }) {
  const hoverOpen = signal(false);
  const linkHovered = signal(false);
  const win = isAvailable ? currentWindow() : null;

  function closeHover() {
    hoverOpen.set(false);
    linkHovered.set(false);
  }

  useMainPopup(hoverOpen, closeHover);
  useDismiss(hoverOpen, closeHover, 18);

  effect(() => {
    if (!p.updater.hasSidebarIcon() || p.updater.changelogOpen()) {
      closeHover();
    }
  });

  const tooltipText = () => {
    const info = p.updater.update();

    if (!info || info.status !== "available") {
      return "";
    }

    const phase = p.updater.phase();
    const version = info.latestVersion;

    if (phase === "installing") {
      return t("update.iconInstalling", { version });
    }

    if (phase === "ready") {
      return t("update.iconReady", { version });
    }

    if (phase === "superseded") {
      return t("update.iconNewer", { version });
    }

    if (phase === "downloading") {
      const pct = p.updater.percent();
      return pct === undefined
        ? t("update.iconDownloadingUnknown", { version })
        : t("update.iconDownloading", { version, percent: pct });
    }

    if (p.updater.error()) {
      return t("update.iconFailed", { version });
    }

    return t("update.iconAvailable", { version });
  };

  const popoverTitle = () => {
    const phase = p.updater.phase();

    if (phase === "installing") {
      return t("update.installing");
    }

    if (phase === "ready") {
      return t("update.popoverReady");
    }

    if (phase === "superseded") {
      return t("update.popoverNewer");
    }

    if (phase === "downloading") {
      const pct = p.updater.percent();
      return pct === undefined
        ? t("update.downloading")
        : t("update.progress", { percent: pct });
    }

    if (p.updater.error()) {
      return t("update.popoverFailed");
    }

    return t("update.popoverAvailable");
  };

  const hasCheckmark = () =>
    p.updater.phase() === "ready" || p.updater.phase() === "superseded";

  async function handlePress() {
    const phase = p.updater.phase();

    if (phase === "installing") {
      return;
    }

    const cardWasOpen = hoverOpen();
    closeHover();
    if (hasCheckmark()) {
      // A fast click or keyboard activation can skip the hover delay.
      // Share any in-flight check before choosing between download and restart.
      if (!cardWasOpen || p.updater.checking()) {
        await p.updater.checkUpdates({ silent: true });
      }

      if (p.updater.phase() === "superseded") {
        await p.updater.downloadAvailableUpdate();
      } else if (p.updater.phase() === "ready") {
        await p.updater.restartWithUpdate({ openDialogOnError: true });
      }
      return;
    }

    p.updater.openChangelog();
  }

  return (
    <If when={p.updater.hasSidebarIcon()}>
      {() => {
        const info = () => p.updater.update();
        const phase = () => p.updater.phase();
        const isDownloading = () => phase() === "downloading";
        const isInstalling = () => phase() === "installing";
        const hasError = () => phase() === "idle" && !!p.updater.error();
        const cardWidth = () => Math.min(360, Math.max(260, windowSize().width - 16));
        const cardMaxHeight = () => Math.min(440, Math.max(200, windowSize().height - 96));

        return (
          <HoverCard
            open={hoverOpen()}
            onOpenChange={({ open }) => {
              if (!open) {
                closeHover();
                return;
              }

              const state = win?.state();

              if (p.updater.changelogOpen() || state?.visible === false || state?.minimized) {
                closeHover();
                return;
              }

              if (!hoverOpen() && hasCheckmark()) {
                void p.updater.checkUpdates({ silent: true });
              }
              hoverOpen.set(true);
            }}
            openDelay={220}
            closeDelay={240}
            placement="top"
            align="end"
            offset={8}
            margin={8}
            popupStyle={{
              width: cardWidth(),
              backgroundColor: c().paper,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: c().border,
              boxShadow: "0 8px 28px #00000040",
              overflow: "hidden",
              ...transformTransition(130),
            }}
            popupStartingStyle={popoverStartingStyle}
            trigger={
              <View
                testID="sidebar-update-button"
                role="button"
                disabled={isInstalling()}
                accessibilityLabel={tooltipText()}
                onPress={handlePress}
                focusVisibleStyle={{
                  outlineWidth: 2,
                  outlineColor: "#fff",
                  outlineOffset: 1,
                }}
                style={{
                  width: RING_SIZE,
                  height: RING_SIZE,
                  borderRadius: RING_SIZE / 2,
                  flexShrink: 0,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  backgroundColor: hasError()
                    ? "rgba(255, 185, 97, 0.12)"
                    : isDownloading()
                      ? "rgba(241, 243, 247, 0.06)"
                      : "rgba(241, 243, 247, 0.08)",
                  ...pressTransition(),
                }}
                hoverStyle={{
                  backgroundColor: hasError()
                    ? "rgba(255, 185, 97, 0.22)"
                    : "rgba(241, 243, 247, 0.16)",
                }}
                activeStyle={{ opacity: 0.78, scale: 0.94 }}
              >
                <If when={isDownloading()}>
                  <If
                    when={p.updater.percent() !== undefined}
                    else={
                      <View
                        testID="sidebar-update-ring-indeterminate"
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: RING_SIZE,
                          height: RING_SIZE,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Spinner
                          size={RING_SIZE}
                          color={UPDATE_ICON_COLOR}
                          trackColor={UPDATE_TRACK_COLOR}
                        />
                      </View>
                    }
                  >
                    <View
                      testID="sidebar-update-ring"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: RING_SIZE,
                        height: RING_SIZE,
                      }}
                    >
                      <Canvas
                        style={{ width: RING_SIZE, height: RING_SIZE }}
                        draw={(ctx, size) => {
                          drawUpdateProgressRing(
                            ctx,
                            size.width,
                            size.height,
                            p.updater.percent() ?? 0,
                          );
                        }}
                      />
                    </View>
                  </If>
                </If>

                <If when={isInstalling()}>
                  <Spinner
                    size={14}
                    color={UPDATE_ICON_COLOR}
                    trackColor="rgba(241, 243, 247, 0.22)"
                  />
                </If>

                <If when={hasCheckmark()}>
                  <View testID="sidebar-update-ready">
                    <Icon name="downloadCheck" size={17} color={UPDATE_ICON_COLOR} />
                  </View>
                </If>

                <If when={!hasCheckmark() && !isInstalling()}>
                  <Icon
                    name="download"
                    size={isDownloading() ? 13 : 14}
                    color={hasError() ? UPDATE_ERROR_COLOR : UPDATE_ICON_COLOR}
                  />
                </If>
              </View>
            }
          >
            <If when={info()}>
              {(u) => {
                return (
                  <Scroll
                    testID="sidebar-update-popover"
                    smoothWheel
                    style={{ width: cardWidth(), maxHeight: cardMaxHeight() }}
                    contentStyle={{ paddingHorizontal: 16, paddingVertical: 14, gap: 10 }}
                  >
                    <View style={{ gap: 2 }}>
                      <Text
                        testID="sidebar-update-popover-title"
                        style={{
                          fontSize: 15,
                          fontWeight: 700,
                          lineHeight: 20,
                          color: c().ink,
                        }}
                      >
                        {popoverTitle()}
                      </Text>

                      <Text
                        testID="sidebar-update-popover-version"
                        style={{
                          fontSize: 12,
                          lineHeight: 17,
                          color: c().muted,
                          numberOfLines: 1,
                        }}
                      >
                        {`v${u().currentVersion} → v${u().latestVersion}`}
                      </Text>
                    </View>

                    <If when={!!p.updater.error()}>
                      <Text
                        testID="sidebar-update-popover-error"
                        style={{ fontSize: 12, lineHeight: 18, color: c().accent }}
                      >
                        {p.updater.error()}
                      </Text>
                    </If>

                    <If
                      when={!!u().notes.trim()}
                      else={
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c().muted }}>
                          {t("update.noNotes")}
                        </Text>
                      }
                    >
                      <TextView
                        testID="sidebar-update-popover-notes"
                        markdown={u().notes.slice(0, 8_000)}
                        links="report"
                        styles={{ root: { fontSize: 13, color: c().text, lineHeight: 20 } }}
                        onLinkPress={({ url }) => {
                          closeHover();
                          openSafeReleaseUrl(url);
                        }}
                      />
                    </If>

                    <If when={webLink(u().url)}>
                      <View style={{ paddingTop: 2 }}>
                        <View
                          testID="sidebar-update-popover-link"
                          role="link"
                          accessibilityLabel={t("update.viewReleaseNotes")}
                          onMouseEnter={() => linkHovered.set(true)}
                          onMouseLeave={() => linkHovered.set(false)}
                          onPress={() => {
                            closeHover();
                            openSafeReleaseUrl(u().url);
                          }}
                          focusVisibleStyle={{
                            outlineWidth: 2,
                            outlineColor: c().accent,
                            outlineOffset: 2,
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            alignSelf: "flex-start",
                            gap: 6,
                            cursor: "pointer",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 17,
                              color: linkHovered() ? c().ink : c().muted,
                              textDecorationLine: linkHovered() ? "underline" : "none",
                              textDecorationColor: c().ink,
                            }}
                          >
                            {t("update.viewReleaseNotes")}
                          </Text>

                          <Icon
                            name="externalLink"
                            size={12}
                            color={linkHovered() ? c().ink : c().muted}
                          />
                        </View>
                      </View>
                    </If>
                  </Scroll>
                );
              }}
            </If>
          </HoverCard>
        );
      }}
    </If>
  );
}

export function UpdateChangelogDialog(p: { updater: AppUpdater }) {
  const info = () => p.updater.update();
  const phase = () => p.updater.phase();
  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  useMountDismiss(() => p.updater.closeChangelog(), 25);

  return (
    <If when={info()}>
      {(u) => {
        return (
          <Dialog
            testID="update-changelog-dialog"
            animation="none"
            accessibilityLabel={t("update.changelogTitle", { version: u().latestVersion })}
            closeOnEscape={phase() !== "installing"}
            closeOnBackdropPress={phase() !== "installing"}
            onOpenChange={({ open }) => {
              if (!open) {
                p.updater.closeChangelog();
              }
            }}
            backdropStyle={backdrop}
            style={{
              width: Math.min(540, Math.max(360, windowSize().width - 48)),
              height: Math.min(560, Math.max(320, windowSize().height - 72)),
              backgroundColor: c().paper,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: c().border,
              overflow: "hidden",
              ...dlg.style,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderBottomWidth: 1,
                borderBottomColor: c().border,
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  testID="changelog-title"
                  style={{ fontSize: 16, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
                >
                  {t("update.changelogTitle", { version: u().latestVersion })}
                </Text>

                <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                  {t("update.versionTransition", {
                    current: u().currentVersion,
                    latest: u().latestVersion,
                  })}
                </Text>
              </View>

              <Tool
                id="changelog-close"
                icon="close"
                label={t("message.cancel")}
                disabled={phase() === "installing"}
                action={() => p.updater.closeChangelog()}
              />
            </View>

            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 12 }}>
              <If
                when={!!u().notes.trim()}
                else={
                  <Text style={{ fontSize: 13, color: c().muted, lineHeight: 20 }}>
                    {t("update.noNotes")}
                  </Text>
                }
              >
                <TextView
                  testID="changelog-notes"
                  markdown={u().notes.slice(0, 16_000)}
                  selectable
                  links="report"
                  styles={{ root: { fontSize: 13, color: c().text, lineHeight: 20 } }}
                  onLinkPress={({ url }) => openSafeReleaseUrl(url)}
                />
              </If>

              <If when={phase() === "downloading"}>
                <Progress
                  testID="changelog-update-progress"
                  value={p.updater.percent()}
                  indeterminate={p.updater.percent() === undefined}
                  indicatorClass={p.updater.percent() === undefined ? "w-1/3" : undefined}
                  trackStyle={{ height: 6, backgroundColor: c().border, borderRadius: 3 }}
                  indicatorStyle={{ height: 6, backgroundColor: c().accent, borderRadius: 3 }}
                  accessibilityLabel={t("update.downloading")}
                >
                  <Text style={{ fontSize: 12, color: c().muted }}>
                    {p.updater.percent() === undefined
                      ? t("update.downloading")
                      : t("update.progress", { percent: p.updater.percent()! })}
                  </Text>
                </Progress>
              </If>

              <If when={phase() === "ready" || phase() === "installing"}>
                <Text
                  testID="changelog-update-ready"
                  style={{ fontSize: 12, color: "#22be88" }}
                >
                  {t("update.ready")}
                </Text>
              </If>
            </Scroll>

            <If when={!!p.updater.error()}>
              <Text
                testID="changelog-update-error"
                accessibilityLiveRegion="polite"
                style={{
                  fontSize: 12,
                  color: c().accent,
                  paddingHorizontal: 16,
                  paddingBottom: 8,
                }}
              >
                {p.updater.error()}
              </Text>
            </If>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: c().border,
                backgroundColor: c().panel,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={!p.updater.busy() && phase() === "idle"}>
                  <Action
                    id="changelog-update-skip"
                    label={t("update.skip")}
                    action={() => p.updater.skipCurrentUpdate()}
                  />
                </If>

                <If when={!!u().url && phase() !== "installing"}>
                  <Action
                    id="changelog-update-release"
                    label={t("update.releasePage")}
                    action={() => openSafeReleaseUrl(u().url)}
                  />
                </If>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={p.updater.canDownload()}>
                  <Action
                    id="changelog-update-start"
                    primary
                    label={t("update.startUpdate")}
                    disabled={p.updater.checking()}
                    action={() => {
                      void p.updater.downloadAvailableUpdate();
                      p.updater.closeChangelog();
                    }}
                  />
                </If>

                <If when={!u().canInstall && !!u().url && phase() === "idle"}>
                  <Action
                    id="changelog-update-open"
                    primary
                    label={t("update.openRelease")}
                    action={() => {
                      openSafeReleaseUrl(u().url);
                      p.updater.closeChangelog();
                    }}
                  />
                </If>

                <If when={phase() === "downloading"}>
                  <Action
                    id="changelog-update-cancel"
                    label={t("update.cancelDownload")}
                    action={() => p.updater.cancelDownload()}
                  />

                  <Action
                    id="changelog-update-hide"
                    primary
                    label={t("update.continueBackground")}
                    action={() => p.updater.closeChangelog()}
                  />
                </If>

                <If when={phase() === "ready" || phase() === "installing"}>
                  <Action
                    id="changelog-update-install"
                    primary
                    disabled={p.updater.busy()}
                    label={t(phase() === "installing" ? "update.installing" : "update.install")}
                    action={() => void p.updater.restartWithUpdate()}
                  />
                </If>
              </View>
            </View>
          </Dialog>
        );
      }}
    </If>
  );
}
