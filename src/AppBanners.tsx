import { Clipboard, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { ConferenceState } from "./conference";
import { openWeb } from "./ExternalLinks";
import type { Notice } from "./language";
import { sanitizeLogText } from "./logger";
import type { RoomDialogTab } from "./Rooms";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

export type SupportWarningInfo = NonNullable<ReturnType<Workspace["supportPolicy"]["warning"]>>;

export interface IncomingCallBannerItem {
  w: Workspace;
  call: { callId: string; rid: string; uid: string; action: string };
}

export function StartupLoadingBanner(p: { restoreError: boolean; onRetry: () => void }) {
  return (
    <View
      testID="startup-loading"
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        backgroundColor: c().paper,
      }}
    >
      <Icon name="chat" size={42} color={c().accent} />
      <Text style={{ fontSize: 14, color: c().muted }}>
        {t(p.restoreError ? "error.restoreFailed" : "login.signingIn")}
      </Text>

      <If when={p.restoreError}>
        <Action id="retry-initialization" label={t("login.retryRestore")} action={p.onRetry} />
      </If>
    </View>
  );
}

export function SupportWarningBanner(p: { info: SupportWarningInfo; onDismiss: () => void }) {
  return (
    <View
      testID="support-warning"
      style={{
        flexDirection: "row",
        alignItems: "center",
        padding: 8,
        gap: 7,
        backgroundColor: c().tint,
      }}
    >
      <Text style={{ fontSize: 13, color: c().ink, flex: 1, numberOfLines: 3 }}>
        {p.info.text ||
          (p.info.expired
            ? t("supportCycle.expired")
            : t("supportCycle.days", { days: p.info.days }))}
      </Text>

      <Action
        label={t("supportCycle.details")}
        action={() =>
          void openWeb(p.info.link || "https://docs.rocket.chat/docs/version-durability").catch(
            () => {},
          )
        }
      />

      <Action id="snooze-support" label={t("supportCycle.dismiss")} action={p.onDismiss} />
    </View>
  );
}

export function UnsavedPreferencesBanner(p: { onRetry: () => void }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: c().tint,
        paddingHorizontal: 12,
      }}
    >
      <Text accessibilityLiveRegion="polite" style={{ fontSize: 13, color: c().ink, flex: 1 }}>
        {t("error.saveLocal")}
      </Text>

      <Action id="app-retry-preferences" label={t("prefs.retrySave")} action={p.onRetry} />
    </View>
  );
}

export function PendingAccountsBanner(p: {
  locked: boolean;
  hasCurrent: boolean;
  onRetry: () => void;
  onOpenLogs: () => void;
  onDismiss: () => void;
  onOpenLogin: () => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        paddingHorizontal: 12,
        alignItems: "center",
        backgroundColor: c().tint,
      }}
    >
      <Text style={{ fontSize: 13, color: c().ink, flex: 1 }}>
        {t(p.locked ? "error.lockedAccounts" : "login.restoreFailed")}
      </Text>

      <Action id="retry-accounts" label={t("login.retryRestore")} action={p.onRetry} />
      <Action id="restore-logs" label={t("menu.diagnostics")} action={p.onOpenLogs} />

      <If
        when={!p.hasCurrent}
        else={<Tool icon="close" label={t("nav.closeAlert")} action={p.onDismiss} />}
      >
        <Action id="restore-login" label={t("nav.add")} action={p.onOpenLogin} />
      </If>
    </View>
  );
}

export function ActiveConferenceBar(p: {
  workspaceName: string;
  session: ConferenceState;
  onReturn: () => void;
  onStopShare: () => void;
  onLeave: () => void;
}) {
  return (
    <View
      testID="active-conference-bar"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: c().tint,
        borderBottomWidth: 1,
        borderBottomColor: c().border,
      }}
    >
      <Text
        style={{
          flex: 1,
          fontSize: 13,
          fontWeight: 600,
          color: c().ink,
          numberOfLines: 1,
        }}
      >
        {p.workspaceName +
          " · " +
          (p.session.title || p.session.callId) +
          (p.session.screenShare
            ? " · " +
              t("share.sharingSource", {
                name: p.session.screenShare.source.name,
              })
            : "")}
      </Text>

      <Action id="conference-return" primary label={t("call.return")} action={p.onReturn} />
      <If when={p.session.screenShare}>
        <Action id="conference-bar-stop-share" label={t("share.stop")} action={p.onStopShare} />
      </If>

      <Action id="conference-bar-leave" label={t("call.leave")} action={p.onLeave} />
    </View>
  );
}

export function IncomingCallsBanner(p: {
  calls: IncomingCallBannerItem[];
  onAccept: (item: IncomingCallBannerItem) => void;
  onReview: (item: IncomingCallBannerItem) => void;
  onDismiss: (item: IncomingCallBannerItem) => void;
}) {
  return (
    <View style={{ padding: 8, backgroundColor: c().tint, gap: 4 }}>
      <Text style={{ fontWeight: 600, fontSize: 13, color: c().ink }}>
        {t("desk.calls", { count: p.calls.length })}
      </Text>

      <Each
        of={p.calls}
        key={(item) => JSON.stringify([item.w.key, item.call.callId, item.call.rid])}
      >
        {(item) => (
          <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
            <Text style={{ fontSize: 13, color: c().ink, flex: 1, numberOfLines: 1 }}>
              {item().w.displayName() +
                " · @" +
                item().w.me.profile.username +
                " · " +
                item()
                  .w.rooms()
                  .find((r) => r.id === item().call.rid)?.name}
            </Text>

            <Action
              id={"accept-" + item().call.callId}
              primary
              label={t("voice.accept")}
              action={() => p.onAccept(item())}
            />

            <Action
              id={"review-" + item().call.callId}
              label={t("desk.review")}
              action={() => p.onReview(item())}
            />

            <Action
              id={"dismiss-" + item().call.callId}
              label={t("desk.dismiss")}
              action={() => p.onDismiss(item())}
            />
          </View>
        )}
      </Each>
    </View>
  );
}

export function WorkspaceAlertBanner(p: {
  workspace: Workspace;
  alertText: string;
  warning: Notice | null;
  expiredBase?: string;
  onSignIn: (base: string) => void;
  onDismiss: () => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: c().tint,
        paddingHorizontal: 12,
      }}
    >
      <Text
        style={{ flex: 1, color: c().accent, fontSize: 13 }}
        accessibilityLiveRegion="polite"
      >
        {p.alertText}
      </Text>

      <If when={p.warning?.key === "error.sessionExpired" ? p.expiredBase : ""}>
        {(base) => (
          <Action
            id="alert-sign-in"
            label={t("login.signIn")}
            action={() => p.onSignIn(base())}
          />
        )}
      </If>

      <If
        when={
          !p.warning &&
          (p.workspace.error()?.key === "error.network" ||
            p.workspace.error()?.key === "error.http")
        }
      >
        <Action
          id="alert-retry"
          label={t("login.retryRestore")}
          action={() => p.workspace.reconnect()}
        />
      </If>

      <Action
        id="alert-copy-diag"
        label={t("extra.copyDiag")}
        action={() => {
          const diag = sanitizeLogText(
            `[${new Date().toISOString()}] workspace=${p.workspace.name} server=${p.workspace.serverVersion() || "unknown"} status=${p.workspace.status()} error=${p.alertText}`,
          );

          void Clipboard.writeText(diag);
        }}
      />

      <Tool icon="close" label={t("nav.closeAlert")} action={p.onDismiss} />
    </View>
  );
}

export function EmptyRoomsView(p: {
  workspace: Workspace;
  onOpenDirectory: () => void;
  onCreateRoom: (tab: RoomDialogTab) => void;
}) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}>
      <Text style={{ color: c().muted }}>{t("nav.empty")}</Text>
      <Action
        id="empty-directory"
        primary
        label={t("directory.title")}
        action={p.onOpenDirectory}
      />

      <Action id="empty-dm" label={t("createNew.direct")} action={() => p.onCreateRoom("dm")} />
      <Action
        id="empty-channel"
        label={t("createNew.channel")}
        action={() => p.onCreateRoom("create")}
      />

      <Action label={t("nav.refresh")} action={() => void p.workspace.refresh()} />
    </View>
  );
}
