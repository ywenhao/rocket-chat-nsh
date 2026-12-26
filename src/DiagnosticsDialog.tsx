import { localStamp, formatLocalTime } from "./language";
import {
  cleanup,
  Clipboard,
  computed,
  openUrl,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
} from "nsh";
import { Dialog, Input, Progress, TextView } from "nsh/base";
import { revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { downloadUpdate, installAndRestart, shellInfo, type UpdateProgress } from "nsh/updater";
import config from "../nsh.json";
import { saveAttachment } from "./export";
import { noticeText, type Notice } from "./language";
import {
  clearLogs,
  filterLogs,
  errorSummary,
  reportEndpoint,
  runtimeLogPath,
  sendErrorSummary,
  syncRuntimeLogFile,
  formatLogsText,
  logEntries,
  logEvent,
  sanitizeLogText,
  type LogCategory,
  type LogLevel,
} from "./logger";
import { dialogBackdrop, dialogMotion, Spinner } from "./motion";
import { useMountDismiss } from "./overlay";
import { managed, preferenceSource } from "./preferences";
import { updates } from "./updatePolicy";
import { reason } from "./protocol";
import { webLink } from "./richText";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
import {
  checkAppUpdate,
  evaluateServerCompatibility,
  loadUpdateChannel,
  saveUpdateChannel,
  skipUpdateVersion,
  type UpdateChannel,
  type UpdateResult,
} from "./updater";
import type { Workspace } from "./workspace";
import type { SiteVersion } from "./lifecycle";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

export function DiagnosticsDialog(p: {
  workspaces: Workspace[];
  initialTab?: "logs" | "server" | "about";
  beforeRestart: () => Promise<void>;
  close: () => void;
}) {
  const tab = signal<"logs" | "server" | "about">(p.initialTab ?? "logs");
  const level = signal<LogLevel | "all">("all");
  const category = signal<LogCategory | "all">("all");
  const endpoint = reportEndpoint();
  const report = signal<ReturnType<typeof errorSummary> | null>(null);
  const sendingReport = signal(false);
  const reportResult = signal<"ok" | "failed" | null>(null);
  let reporting: AbortController | undefined;

  cleanup(() => reporting?.abort());

  async function confirmReport() {
    const snapshot = report();
    if (!endpoint || !snapshot || sendingReport()) {
      return;
    }

    const controller = new AbortController();
    reporting = controller;
    sendingReport.set(true);

    try {
      await sendErrorSummary(snapshot, controller.signal);
      if (!controller.signal.aborted) {
        reportResult.set("ok");
      }
    } catch {
      if (!controller.signal.aborted) {
        reportResult.set("failed");
      }
    } finally {
      if (!controller.signal.aborted) {
        report.set(null);
        sendingReport.set(false);
      }
    }
  }

  const workspaceFilter = signal("");
  const query = signal("");
  const copied = signal(false);
  const exporting = signal(false);
  const exportedPath = signal("");
  const notice = signal<Notice | null>(null);
  const channel = signal<UpdateChannel>("stable");
  const channelsLocked = managed("updateChannel") || updates.kind !== "direct";
  const phase = signal<"idle" | "downloading" | "ready" | "installing">("idle");
  const progress = signal<UpdateProgress | null>(null);
  const percent = computed(() => {
    const value = progress();
    return value?.total ? Math.round((value.received / value.total) * 100) : undefined;
  });

  let channelSelected = false;
  let alive = true;
  let copyTimer: number | undefined;
  let exportAbort: AbortController | undefined;
  let updateAbort: AbortController | undefined;

  useMountDismiss(() => {
    if (phase() !== "installing") {
      p.close();
    }
  }, 25);

  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
    exportAbort?.abort();
    updateAbort?.abort();
  });

  const runtimeLog = runtimeLogPath();

  void syncRuntimeLogFile().catch(() => {});

  void loadUpdateChannel().then((saved) => {
    if (alive && !channelSelected && updates.kind === "direct") {
      channel.set(saved);
    }
  });

  for (const w of p.workspaces) {
    void w.loadServerMeta();
  }

  const checking = signal(false);
  const update = signal<UpdateResult | null>(null);
  const updateError = signal("");
  const busyUpdate = () => checking() || phase() === "downloading" || phase() === "installing";

  const filtered = computed(() =>
    filterLogs(logEntries(), {
      level: level(),
      category: category(),
      query: query(),
      workspace: workspaceFilter(),
    }),
  );

  function openSafeUrl(url: string) {
    const safe = webLink(url);
    if (safe) {
      void openUrl(safe).catch(() => {});
    }
  }

  async function copyLogs() {
    await syncRuntimeLogFile().catch(() => 0);
    const text = formatLogsText(filtered());
    if (!text) {
      return;
    }

    if ((await Clipboard.writeText(text)) !== "failed" && alive) {
      copied.set(true);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        if (alive) {
          copied.set(false);
        }
      }, 1500);
    }
  }

  async function exportLogs() {
    if (exporting()) {
      return;
    }

    exportAbort?.abort();
    const controller = new AbortController();
    exportAbort = controller;
    exporting.set(true);
    notice.set(null);
    exportedPath.set("");

    try {
      await syncRuntimeLogFile().catch(() => 0);
      const text = formatLogsText(filtered());
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const bytes = new TextEncoder().encode(text || "No logs recorded.\n");
      const saved = await saveAttachment(
        `rocket-chat-nsh-${stamp}.log`,
        async () => bytes,
        controller.signal,
      );

      if (saved && alive && !controller.signal.aborted) {
        exportedPath.set(saved.path);
      }
    } catch (e) {
      if (alive && !controller.signal.aborted) {
        notice.set(reason(e));
      }
    } finally {
      if (alive && exportAbort === controller) {
        exporting.set(false);
      }
    }
  }

  async function checkUpdates() {
    if (busyUpdate()) {
      return;
    }

    channelSelected = true;
    checking.set(true);
    update.set(null);
    phase.set("idle");
    updateError.set("");

    try {
      const res = await checkAppUpdate(config.version, channel());
      if (alive) {
        update.set(res);
      }
    } catch (e) {
      if (alive) {
        updateError.set(
          updates.kind === "enterprise"
            ? t("update.managedError")
            : e instanceof Error
              ? e.message
              : String(e),
        );
      }
    } finally {
      if (alive) {
        checking.set(false);
      }
    }
  }

  function selectUpdateChannel(next: UpdateChannel) {
    if (channelsLocked || busyUpdate() || next === channel()) {
      return;
    }

    channelSelected = true;
    channel.set(next);
    update.set(null);
    phase.set("idle");
    updateError.set("");
    saveUpdateChannel(next);
  }

  async function downloadAvailableUpdate() {
    if (
      busyUpdate() ||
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
    updateError.set("");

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
    } catch (error) {
      if (alive && !controller.signal.aborted) {
        logEvent("warn", "app", `Update download failed: ${String(error)}`);
        updateError.set(t("update.downloadFailed"));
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

  async function restartWithUpdate() {
    if (phase() !== "ready") {
      return;
    }

    phase.set("installing");
    updateError.set("");

    try {
      await p.beforeRestart();
      await installAndRestart();
    } catch (error) {
      if (alive) {
        logEvent("warn", "app", `Update install failed: ${String(error)}`);
        phase.set("ready");
        updateError.set(t("update.installFailed"));
      }
    }
  }

  const levels: (LogLevel | "all")[] = ["all", "info", "warn", "error"];
  const categories: (LogCategory | "all")[] = [
    "all",
    "app",
    "network",
    "ddp",
    "files",
    "e2e",
    "deeplink",
  ];

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="diagnostics-dialog"
      animation="none"
      accessibilityLabel={t("diagnostics.title")}
      closeOnEscape={phase() !== "installing"}
      closeOnBackdropPress={phase() !== "installing"}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(700, windowSize().width - 36),
        height: Math.min(580, windowSize().height - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        overflow: "hidden",
        ...dlg.style,
      }}
    >
      <View
        style={{
          ...row,
          height: 50,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Icon name="info" color={c().ink} />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 16,
            fontWeight: 700,
            color: c().ink,
            numberOfLines: 1,
          }}
        >
          {t("diagnostics.title")}
        </Text>

        <Tool
          id="diag-close"
          icon="close"
          label={t("message.cancel")}
          disabled={phase() === "installing"}
          action={p.close}
        />
      </View>

      <View
        style={{
          ...row,
          flexWrap: "wrap",
          paddingHorizontal: 16,
          paddingVertical: 8,
          backgroundColor: c().panel,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Action
          id="diag-tab-logs"
          primary={tab() === "logs"}
          label={t("diagnostics.logs")}
          action={() => tab.set("logs")}
        />

        <Action
          id="diag-tab-server"
          primary={tab() === "server"}
          label={t("diagnostics.servers")}
          action={() => tab.set("server")}
        />

        <Action
          id="diag-tab-about"
          primary={tab() === "about"}
          label={t("diagnostics.about")}
          action={() => tab.set("about")}
        />
      </View>

      <If when={tab() === "logs"}>
        <View
          style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: c().border }}
        >
          <If when={endpoint}>
            <View style={row}>
              <If
                when={report()}
                else={
                  <Action
                    id="diag-report"
                    label={t("extra.report")}
                    action={() => {
                      reportResult.set(null);
                      report.set(errorSummary());
                      void syncRuntimeLogFile()
                        .then((added) => {
                          if (added > 0 && alive && report()) {
                            report.set(errorSummary());
                          }
                        })
                        .catch(() => {});
                    }}
                  />
                }
              >
                {(snapshot) => (
                  <>
                    <Text style={{ color: c().ink, fontSize: 12 }}>
                      {t("extra.reportConfirm", { url: endpoint ?? "" }) +
                        "\n" +
                        JSON.stringify(snapshot())}
                    </Text>

                    <Action
                      id="diag-report-confirm"
                      label={t("extra.sendReport")}
                      disabled={sendingReport()}
                      action={() => void confirmReport()}
                    />

                    <Action
                      label={t("message.cancel")}
                      action={() => {
                        reporting?.abort();
                        sendingReport.set(false);
                        report.set(null);
                      }}
                    />
                  </>
                )}
              </If>

              <If when={reportResult()}>
                <Text style={{ color: c().muted, fontSize: 12 }}>
                  {t(reportResult() === "ok" ? "extra.reportOk" : "extra.reportFailed")}
                </Text>
              </If>
            </View>
          </If>

          <If when={workspaceFilter()}>
            <View style={row}>
              <Text style={{ flex: 1, fontSize: 13, color: c().ink, numberOfLines: 1 }}>
                {workspaceFilter()}
              </Text>

              <Tool
                id="diag-clear-workspace"
                icon="close"
                label={t("message.cancel")}
                action={() => workspaceFilter.set("")}
              />
            </View>
          </If>

          <View style={row}>
            <Input
              testID="diag-log-search"
              accessibilityLabel={t("diagnostics.searchLogs")}
              placeholder={t("diagnostics.searchLogs")}
              value={query()}
              onChange={({ value }) => query.set(value)}
              style={{
                flex: 1,
                minWidth: 0,
                height: 34,
                borderWidth: 1,
                borderRadius: 7,
                borderColor: c().line,
                backgroundColor: c().paper,
                paddingHorizontal: 10,
                fontSize: 13,
                color: c().text,
                placeholderColor: c().muted,
              }}
            />

            <Action
              id="diag-copy-logs"
              label={t(copied() ? "message.copied" : "diagnostics.copyLogs")}
              action={() => void copyLogs()}
            />

            <Action
              id="diag-export-logs"
              disabled={exporting()}
              label={t("diagnostics.exportLogs")}
              action={() => void exportLogs()}
            />

            <If when={runtimeLog}>
              <Action
                id="diag-reveal-runtime-log"
                label={t("diagnostics.revealRuntimeLog")}
                action={() => {
                  if (runtimeLog) {
                    void revealPath(runtimeLog).catch(() => {});
                  }
                }}
              />
            </If>

            <Action id="diag-clear-logs" label={t("downloads.clear")} action={clearLogs} />
          </View>

          <View style={{ ...row, flexWrap: "wrap" }}>
            <Each of={levels}>
              {(lv) => (
                <Action
                  id={"diag-level-" + lv()}
                  primary={level() === lv()}
                  label={lv().toUpperCase()}
                  action={() => level.set(lv())}
                />
              )}
            </Each>

            <Each of={categories}>
              {(cat) => (
                <Action
                  primary={category() === cat()}
                  label={cat()}
                  action={() => category.set(cat())}
                />
              )}
            </Each>
          </View>

          <If when={notice()}>
            <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(notice())}</Text>
          </If>

          <If when={exportedPath()}>
            <View style={{ ...row, flexWrap: "wrap" }}>
              <Text style={{ flex: 1, fontSize: 12, color: c().infoText, numberOfLines: 1 }}>
                {t("file.saved", { path: exportedPath() })}
              </Text>

              <Action
                label={t("file.reveal")}
                action={() => void revealPath(exportedPath()).catch(() => {})}
              />
            </View>
          </If>
        </View>

        <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 6 }}>
          <If when={!filtered().length}>
            <Text style={{ fontSize: 13, color: c().muted }}>{t("diagnostics.noLogs")}</Text>
          </If>

          <Each of={filtered()} key={(item) => item.id}>
            {(entry) => (
              <View
                selectable
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: c().panel,
                  gap: 2,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    color: entry().level === "error" ? c().accent : c().muted,
                  }}
                >
                  {formatLocalTime(entry().time, true)} · {entry().level.toUpperCase()} ·{" "}
                  {entry().category}
                  {entry().workspace ? ` · ${entry().workspace}` : ""}
                  {entry().count > 1 ? ` (×${entry().count})` : ""}
                </Text>

                <Text style={{ fontSize: 12, color: c().text }}>{entry().message}</Text>
              </View>
            )}
          </Each>
        </Scroll>
      </If>

      <If when={tab() === "server"}>
        <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 12 }}>
          <If when={!p.workspaces.length}>
            <Text style={{ fontSize: 13, color: c().muted }}>
              {t("diagnostics.noWorkspaces")}
            </Text>
          </If>

          <Each of={p.workspaces} key={(w) => w.key}>
            {(w) => {
              const cycle = () => w().supportPolicy.result(Date.now());
              const confirmSite = signal<SiteVersion | null>(null);
              const compat = () =>
                evaluateServerCompatibility(w().serverVersion(), w().minimumDesktopVersion());
              return (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: c().border,
                    backgroundColor: c().panel,
                    gap: 4,
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: 700, color: c().ink }}>
                    {w().displayName()} · @{w().me.profile.username}
                  </Text>

                  <Text style={{ fontSize: 12, color: c().muted }}>{w().client.base}</Text>
                  <Text style={{ fontSize: 13, color: c().text }}>
                    {t("diagnostics.serverVersion", {
                      version: compat().serverVersion || t("diagnostics.unknown"),
                      status:
                        compat().status === "supported"
                          ? t("diagnostics.compatSupported")
                          : compat().status === "clientOutdated"
                            ? t("diagnostics.compatOutdated")
                            : t("diagnostics.compatUnknown"),
                    })}
                  </Text>

                  <Text style={{ fontSize: 12, color: c().muted }}>
                    {t("diagnostics.connectionState", { state: t(`status.${w().status()}`) })} ·
                    E2EE: {w().e2e.state()}
                  </Text>

                  <Text style={{ color: c().muted, fontSize: 12 }}>
                    {!cycle()
                      ? t("supportCycle.unavailable")
                      : (cycle()?.cached
                          ? t("supportCycle.cached")
                          : t("supportCycle.verified")) +
                        (cycle()?.expires ? " · " + localStamp(cycle()!.expires!) : "")}
                  </Text>

                  <Action
                    id="diag-check-support"
                    label={t("supportCycle.check")}
                    disabled={w().supportPolicy.busy() || w().cachedOffline()}
                    action={() => void w().loadServerMeta(true)}
                  />

                  <If
                    when={
                      w().cachedOffline() || w().status() === "expired"
                        ? null
                        : w().supportPolicy.cloudSite()
                    }
                  >
                    {(site) => (
                      <View style={{ gap: 5 }}>
                        <If
                          when={confirmSite() === site()}
                          else={
                            <Action
                              id="diag-official-support"
                              disabled={w().supportPolicy.busy()}
                              label={t("supportCycle.official")}
                              action={() => confirmSite.set(site())}
                            />
                          }
                        >
                          <Text style={{ fontSize: 12, color: c().text }}>
                            {t("supportCycle.confirm", {
                              domain: new URL(w().client.base).hostname,
                              id: site().uniqueId!,
                            })}
                          </Text>

                          <Action
                            id="diag-confirm-support"
                            disabled={w().supportPolicy.busy()}
                            label={t("supportCycle.check")}
                            action={() => {
                              const chosen = confirmSite();
                              confirmSite.set(null);
                              if (chosen) {
                                void w().supportPolicy.checkOfficial(chosen);
                              }
                            }}
                          />

                          <Action
                            id="diag-cancel-support"
                            label={t("message.cancel")}
                            action={() => confirmSite.set(null)}
                          />
                        </If>

                        <If when={w().supportPolicy.cloudFailed()}>
                          <Text style={{ fontSize: 12, color: c().accent }}>
                            {t("supportCycle.failed")}
                          </Text>
                        </If>
                      </View>
                    )}
                  </If>

                  <If when={w().disconnectCause()}>
                    <Text style={{ color: c().accent, fontSize: 12 }}>
                      {t(
                        w().disconnectCause() === "server"
                          ? "error.serverRejected"
                          : "error.reconnectFailed",
                      )}
                    </Text>
                  </If>

                  <View style={{ ...row, flexWrap: "wrap" }}>
                    <Action
                      id="diag-retry"
                      label={t("login.retryRestore")}
                      action={() => w().reconnect()}
                    />

                    <Action
                      id="diag-copy-state"
                      label={t("extra.copyDiag")}
                      action={() => {
                        const ws = w();
                        void Clipboard.writeText(
                          sanitizeLogText(
                            [
                              new Date().toISOString(),
                              ws.client.base,
                              ws.serverVersion(),
                              ws.status(),
                              ws.disconnectCause(),
                              ws.error()?.key,
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          ),
                        );
                      }}
                    />

                    <Action
                      id="diag-workspace-logs"
                      label={t("diagnostics.searchLogs")}
                      action={() => {
                        workspaceFilter.set(sanitizeLogText(w().client.base));
                        query.set("");
                        tab.set("logs");
                      }}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={tab() === "about"}>
        <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 14 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 18, fontWeight: 700, color: c().ink }}>{config.name}</Text>
            <Text style={{ fontSize: 13, color: c().muted }}>
              {t("diagnostics.appVersion", { version: config.version })} · Native Shell
              {` (NSH ${shellInfo().nshVersion})`}
            </Text>
          </View>

          <View style={{ gap: 8, padding: 12, borderRadius: 8, backgroundColor: c().panel }}>
            <If when={updates.kind === "disabled"}>
              <Text testID="updates-disabled" style={{ fontSize: 13, color: c().muted }}>
                {t("update.disabled")}
              </Text>
            </If>

            <If when={updates.kind === "store"}>
              <Text style={{ fontSize: 13, color: c().muted }}>{t("update.store")}</Text>
              <Action
                id="update-store"
                primary
                label={t("update.visitStore")}
                action={() => {
                  if (updates.kind === "store") {
                    openSafeUrl(updates.url);
                  }
                }}
              />
            </If>

            <If when={updates.kind === "enterprise" || updates.kind === "direct"}>
              <View style={row}>
                <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink }}>
                  {t("update.channel")}
                </Text>

                <Text style={{ fontSize: 11, color: c().muted }}>
                  {t(
                    updates.kind === "enterprise"
                      ? "update.enterprise"
                      : preferenceSource("updateChannel"),
                  )}
                </Text>
              </View>

              <View style={{ ...row, flexWrap: "wrap" }}>
                <If when={updates.kind === "direct"}>
                  <Action
                    id="update-channel-stable"
                    primary={channel() === "stable"}
                    label={t("update.stable")}
                    disabled={channelsLocked || busyUpdate()}
                    action={() => selectUpdateChannel("stable")}
                  />

                  <Action
                    id="update-channel-pre"
                    primary={channel() === "prerelease"}
                    label={t("update.prerelease")}
                    disabled={channelsLocked || busyUpdate()}
                    action={() => selectUpdateChannel("prerelease")}
                  />
                </If>

                <Action
                  id="update-check"
                  primary
                  disabled={busyUpdate()}
                  label={t(checking() ? "update.checking" : "update.check")}
                  action={() => void checkUpdates()}
                />

                <If when={checking()}>
                  <Spinner size={14} color={c().accent} trackColor={c().border} />
                </If>
              </View>
            </If>

            <If when={updateError()}>
              <Text testID="update-error" style={{ fontSize: 12, color: c().accent }}>
                {updateError()}
              </Text>
            </If>

            <If when={update()}>
              {(u) => (
                <View style={{ gap: 6, paddingTop: 4 }}>
                  <Text
                    testID="update-status"
                    style={{ fontSize: 13, fontWeight: 600, color: c().ink }}
                  >
                    {u().status === "latest"
                      ? t("update.upToDate", { version: u().currentVersion })
                      : u().status === "skipped"
                        ? t("update.skipped", { version: u().latestVersion })
                        : t("update.available", { version: u().latestVersion })}
                  </Text>

                  <If when={u().notes && u().status !== "latest"}>
                    <TextView
                      markdown={u().notes.slice(0, 1200)}
                      selectable
                      links="report"
                      styles={{ root: { fontSize: 12, color: c().text } }}
                      onLinkPress={({ url }) => openSafeUrl(url)}
                    />
                  </If>

                  <If when={u().status === "available"}>
                    <If when={phase() === "downloading"}>
                      <Progress
                        testID="update-progress"
                        value={percent()}
                        indeterminate={percent() === undefined}
                        indicatorClass={percent() === undefined ? "w-1/3" : undefined}
                        trackStyle={{ height: 6, backgroundColor: c().border, borderRadius: 3 }}
                        indicatorStyle={{
                          height: 6,
                          backgroundColor: c().accent,
                          borderRadius: 3,
                        }}
                        accessibilityLabel={t("update.downloading")}
                      >
                        <Text style={{ fontSize: 12, color: c().muted }}>
                          {percent() === undefined
                            ? t("update.downloading")
                            : t("update.progress", { percent: percent()! })}
                        </Text>
                      </Progress>
                    </If>

                    <If when={phase() === "ready" || phase() === "installing"}>
                      <Text style={{ fontSize: 12, color: c().muted }}>
                        {t("update.ready")}
                      </Text>
                    </If>

                    <View style={{ ...row, flexWrap: "wrap" }}>
                      <If when={u().canInstall && phase() === "idle"}>
                        <Action
                          id="update-download"
                          primary
                          label={t("update.download")}
                          action={() => void downloadAvailableUpdate()}
                        />
                      </If>

                      <If when={phase() === "downloading"}>
                        <Action
                          id="update-cancel"
                          label={t("message.cancel")}
                          action={() => updateAbort?.abort()}
                        />
                      </If>

                      <If when={phase() === "ready" || phase() === "installing"}>
                        <Action
                          id="update-install"
                          primary
                          disabled={phase() === "installing"}
                          label={t(
                            phase() === "installing" ? "update.installing" : "update.install",
                          )}
                          action={() => void restartWithUpdate()}
                        />
                      </If>

                      <If when={!busyUpdate()}>
                        <If when={!!u().url}>
                          <Action
                            id={u().canInstall ? "update-release" : "update-download"}
                            primary={!u().canInstall}
                            label={t("update.openRelease")}
                            action={() => openSafeUrl(u().url)}
                          />
                        </If>

                        <Action
                          id="update-skip"
                          label={t("update.skip")}
                          action={() => {
                            skipUpdateVersion(u().latestVersion);
                            update.set({ ...u(), status: "skipped" });
                            phase.set("idle");
                            updateError.set("");
                          }}
                        />
                      </If>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </View>
        </Scroll>
      </If>
    </Dialog>
  );
}
