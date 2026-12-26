import { localStamp } from "./language";
import { cleanup, Clipboard, computed, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input } from "nsh/base";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import type { DeepLinkTarget } from "./deeplink";
import {
  cancelDownload,
  canRetryDownload,
  clearDownloadHistory,
  downloadItems,
  filterDownloads,
  retryDownload,
  type DownloadStatus,
} from "./downloads";
import { formatBytes } from "./images";
import { noticeText, type ErrorKey, type Notice } from "./language";
import { dialogBackdrop, dialogMotion, Spinner } from "./motion";
import { useMountDismiss } from "./overlay";
import { reason } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";

export { DiagnosticsDialog } from "./DiagnosticsDialog";
export { closeDocument, DocumentWindow, openDocument } from "./DocumentWindow";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

export function DownloadsDialog(p: { account: string; close: () => void }) {
  const query = signal("");
  const status = signal<DownloadStatus | "all">("all");
  const error = signal<Notice | null>(null);
  const confirmClear = signal(false);
  let alive = true;

  useMountDismiss(p.close, 25);

  cleanup(() => {
    alive = false;
  });

  const filtered = computed(() =>
    filterDownloads(downloadItems(p.account), { query: query(), status: status() }),
  );

  const statuses: (DownloadStatus | "all")[] = [
    "all",
    "downloading",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ];

  const formatDownloadError = (raw?: string) => {
    if (!raw) {
      return "";
    }

    return raw.startsWith("error.") ? noticeText({ key: raw as ErrorKey }) : raw;
  };

  const statusLabel = (st: DownloadStatus | "all") =>
    st === "all"
      ? t("downloads.statusAll")
      : st === "downloading"
        ? t("downloads.statusDownloading")
        : st === "completed"
          ? t("downloads.statusCompleted")
          : st === "failed"
            ? t("downloads.statusFailed")
            : st === "cancelled"
              ? t("downloads.statusCancelled")
              : t("downloads.statusInterrupted");

  function runPath(path: string | undefined, reveal: boolean) {
    if (!path) {
      return;
    }

    error.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (alive) {
        error.set(reason(e));
      }
    });
  }

  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="downloads-dialog"
      animation="none"
      accessibilityLabel={t("downloads.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(640, windowSize().width - 36),
        height: Math.min(540, windowSize().height - 36),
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
        <Icon name="download" color={c().ink} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: c().ink }}>
          {t("downloads.title")}
        </Text>

        <If
          when={confirmClear()}
          else={
            <Action
              id="downloads-clear"
              label={t("downloads.clear")}
              disabled={!downloadItems(p.account).some((item) => item.status !== "downloading")}
              action={() => confirmClear.set(true)}
            />
          }
        >
          <View style={row}>
            <Action
              id="downloads-clear-confirm"
              primary
              label={t("downloads.confirmClear")}
              action={() => {
                clearDownloadHistory(p.account);
                confirmClear.set(false);
              }}
            />

            <Action label={t("message.cancel")} action={() => confirmClear.set(false)} />
          </View>
        </If>

        <Tool id="downloads-close" icon="close" label={t("message.cancel")} action={p.close} />
      </View>

      <View
        style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: c().border }}
      >
        <Input
          testID="downloads-search"
          accessibilityLabel={t("downloads.search")}
          placeholder={t("downloads.search")}
          value={query()}
          onChange={({ value }) => query.set(value)}
          style={{
            height: 36,
            borderWidth: 1,
            borderRadius: 7,
            borderColor: c().line,
            backgroundColor: c().paper,
            paddingHorizontal: 10,
            fontSize: 14,
            color: c().text,
            placeholderColor: c().muted,
          }}
        />

        <View style={{ ...row, flexWrap: "wrap" }}>
          <Each of={statuses}>
            {(st) => (
              <Action
                id={"downloads-filter-" + st()}
                primary={status() === st()}
                label={statusLabel(st())}
                action={() => status.set(st())}
              />
            )}
          </Each>
        </View>

        <If when={error()}>
          <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
        </If>
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
        <If when={!filtered().length}>
          <Text style={{ fontSize: 13, color: c().muted }}>{t("downloads.empty")}</Text>
        </If>

        <Each of={filtered()} key={(item) => item.id}>
          {(item) => (
            <View
              testID={"download-row-" + item().id}
              style={{
                gap: 6,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().border,
                backgroundColor: c().panel,
              }}
            >
              <View style={row}>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 13,
                    fontWeight: 600,
                    color: c().ink,
                    numberOfLines: 1,
                  }}
                >
                  {item().name}
                </Text>

                <If when={item().status === "downloading"}>
                  <Spinner size={13} color={c().accent} trackColor={c().border} />
                </If>

                <Text
                  style={{
                    fontSize: 12,
                    color: item().status === "failed" ? c().accent : c().muted,
                  }}
                >
                  {statusLabel(item().status)}
                  {item().status === "downloading"
                    ? " · " +
                      (item().size
                        ? Math.min(
                            100,
                            Math.floor(((item().received ?? 0) * 100) / item().size!),
                          ) + "%"
                        : formatBytes(item().received) || "…")
                    : ""}
                </Text>
              </View>

              <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                {[item().workspace, formatBytes(item().size), localStamp(item().time)]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>

              <If when={item().error}>
                <Text style={{ fontSize: 12, color: c().accent }}>
                  {formatDownloadError(item().error)}
                </Text>
              </If>

              <View style={{ ...row, flexWrap: "wrap" }}>
                <If when={item().status === "downloading"}>
                  <Action
                    label={t("message.cancel")}
                    action={() => cancelDownload(item().id)}
                  />
                </If>

                <If when={item().status === "completed" && item().path}>
                  <Action label={t("file.open")} action={() => runPath(item().path, false)} />
                  <Action label={t("file.reveal")} action={() => runPath(item().path, true)} />
                  <Action
                    label={t("export.copy")}
                    action={() => void Clipboard.writeText(item().path ?? "")}
                  />
                </If>

                <If
                  when={
                    (item().status === "failed" || item().status === "cancelled") &&
                    canRetryDownload(item().id)
                  }
                >
                  <Action label={t("file.retry")} action={() => retryDownload(item().id)} />
                </If>
              </View>
            </View>
          )}
        </Each>
      </Scroll>
    </Dialog>
  );
}

export function DeepLinkConfirmDialog(p: {
  target: DeepLinkTarget;
  confirm: () => void;
  cancel: () => void;
}) {
  useMountDismiss(p.cancel, 30);
  const dlg = dialogMotion();
  const backdrop = dialogBackdrop("#0b122090");

  return (
    <Dialog
      testID="deeplink-confirm"
      animation="none"
      accessibilityLabel={t("deeplink.title")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.cancel();
        }
      }}
      backdropStyle={backdrop}
      style={{
        margin: "auto",
        width: Math.min(460, windowSize().width - 36),
        backgroundColor: c().paper,
        borderRadius: 12,
        padding: 18,
        gap: 12,
        ...dlg.style,
      }}
    >
      <Text style={{ fontSize: 16, fontWeight: 700, color: c().ink }}>
        {t("deeplink.title")}
      </Text>

      <Text style={{ fontSize: 13, lineHeight: 20, color: c().text }}>
        {t("deeplink.prompt", { host: p.target.base })}
      </Text>

      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Action id="deeplink-cancel" label={t("message.cancel")} action={p.cancel} />
        <Action id="deeplink-allow" primary label={t("deeplink.confirm")} action={p.confirm} />
      </View>
    </Dialog>
  );
}
