import {
  Canvas,
  openUrl,
  Scroll,
  Text,
  View,
  windowSize,
  type CanvasRenderingContext2D,
} from "nsh";
import { Dialog, Progress, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import type { AppUpdater } from "./appUpdater";
import { dialogBackdrop, dialogMotion, pressTransition, Spinner } from "./motion";
import { useMountDismiss } from "./overlay";
import { webLink } from "./richText";
import { palette as c } from "./theme";
import { Action, Icon, Tip, Tool } from "./ui";

const RING_SIZE = 30;
const RING_STROKE = 2.2;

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
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.stroke();

  if (percent > 0) {
    const start = -Math.PI / 2;
    const sweep = (Math.min(100, percent) / 100) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, start, start + sweep);
    ctx.strokeStyle = percent >= 100 ? "#3cd5a1" : "#ff607d";
    ctx.stroke();
  }
}

function openSafeReleaseUrl(url: string) {
  const safe = webLink(url);

  if (safe) {
    void openUrl(safe).catch(() => {});
  }
}

export function SidebarUpdateButton(p: { updater: AppUpdater }) {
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

  function handlePress() {
    const phase = p.updater.phase();

    if (phase === "installing") {
      return;
    }

    if (phase === "ready") {
      void p.updater.restartWithUpdate({ openDialogOnError: true });
      return;
    }

    p.updater.openChangelog();
  }

  return (
    <If when={p.updater.hasSidebarIcon()}>
      {() => {
        const phase = () => p.updater.phase();
        const isDownloading = () => phase() === "downloading";
        const isReady = () => phase() === "ready";
        const isInstalling = () => phase() === "installing";
        const hasError = () => phase() === "idle" && !!p.updater.error();

        return (
          <View
            testID="sidebar-update-button"
            role="button"
            disabled={isInstalling()}
            accessibilityLabel={tooltipText()}
            tooltip={<Tip text={tooltipText()} placement="top" />}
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
              borderWidth: isDownloading() ? 0 : isReady() || isInstalling() ? 2 : 1.5,
              borderColor:
                isReady() || isInstalling()
                  ? "#3cd5a1"
                  : hasError()
                    ? "rgba(255, 185, 97, 0.78)"
                    : "rgba(255, 96, 125, 0.58)",
              backgroundColor:
                isReady() || isInstalling()
                  ? "rgba(60, 213, 161, 0.14)"
                  : hasError()
                    ? "rgba(255, 185, 97, 0.14)"
                    : isDownloading()
                      ? "rgba(255, 96, 125, 0.08)"
                      : "rgba(255, 96, 125, 0.12)",
              ...pressTransition(),
            }}
            hoverStyle={{
              backgroundColor:
                isReady() || isInstalling()
                  ? "rgba(60, 213, 161, 0.24)"
                  : hasError()
                    ? "rgba(255, 185, 97, 0.24)"
                    : "rgba(255, 96, 125, 0.22)",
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
                      color="#ff607d"
                      trackColor="rgba(255, 255, 255, 0.16)"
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
              <Spinner size={14} color="#3cd5a1" trackColor="rgba(60, 213, 161, 0.25)" />
            </If>

            <If when={isReady()}>
              <View testID="sidebar-update-ready">
                <Icon name="downloadCheck" size={17} color="#3cd5a1" />
              </View>
            </If>

            <If when={!isReady() && !isInstalling()}>
              <Icon
                name="download"
                size={isDownloading() ? 13 : 14}
                color={hasError() ? "#ffb961" : "#ff607d"}
              />
            </If>
          </View>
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
    <If when={info()?.status === "available"}>
      {() => {
        const u = info()!;
        const w = Math.min(540, Math.max(360, windowSize().width - 48));
        const h = Math.min(560, Math.max(320, windowSize().height - 72));

        return (
          <Dialog
            testID="update-changelog-dialog"
            animation="none"
            accessibilityLabel={t("update.changelogTitle", { version: u.latestVersion })}
            closeOnEscape={phase() !== "installing"}
            closeOnBackdropPress={phase() !== "installing"}
            onOpenChange={({ open }) => {
              if (!open) {
                p.updater.closeChangelog();
              }
            }}
            backdropStyle={backdrop}
            style={{
              width: w,
              height: h,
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
                  {t("update.changelogTitle", { version: u.latestVersion })}
                </Text>

                <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                  {t("update.versionTransition", {
                    current: u.currentVersion,
                    latest: u.latestVersion,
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
                when={!!u.notes.trim()}
                else={
                  <Text style={{ fontSize: 13, color: c().muted, lineHeight: 20 }}>
                    {t("update.noNotes")}
                  </Text>
                }
              >
                <TextView
                  testID="changelog-notes"
                  markdown={u.notes.slice(0, 16_000)}
                  selectable
                  links="report"
                  styles={{ root: { fontSize: 13, color: c().text, lineHeight: 20 } }}
                  onLinkPress={({ url }) => openSafeReleaseUrl(url)}
                />
              </If>

              <If when={!!p.updater.error()}>
                <Text
                  testID="changelog-update-error"
                  style={{ fontSize: 12, color: c().accent }}
                >
                  {p.updater.error()}
                </Text>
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

                <If when={!!u.url && phase() !== "installing"}>
                  <Action
                    id="changelog-update-release"
                    label={t("update.releasePage")}
                    action={() => openSafeReleaseUrl(u.url)}
                  />
                </If>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={u.canInstall && phase() === "idle"}>
                  <Action
                    id="changelog-update-start"
                    primary
                    label={t("update.startUpdate")}
                    action={() => {
                      void p.updater.downloadAvailableUpdate();
                      p.updater.closeChangelog();
                    }}
                  />
                </If>

                <If when={!u.canInstall && !!u.url && phase() === "idle"}>
                  <Action
                    id="changelog-update-open"
                    primary
                    label={t("update.openRelease")}
                    action={() => {
                      openSafeReleaseUrl(u.url);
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
                    disabled={phase() === "installing"}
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
