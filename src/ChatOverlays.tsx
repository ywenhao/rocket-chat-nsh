import { Text, View, windowSize, type Signal } from "nsh";
import { t } from "nsh/i18n";
import { AppForm, ExternalTools } from "./AppTools";
import { CalendarPanel } from "./CalendarPanel";
import {
  DiscussionsPanel,
  E2EDialog,
  MentionsPanel,
  ReadReceiptsDialog,
  ReportMessageDialog,
  RoomFilesPanel,
  RoomSettingsPanel,
  TeamChannelsPanel,
  VideoConfPanel,
} from "./EnterprisePanels";
import { ExportPanel, panelWidth, type useExportSelection } from "./ExportPanel";
import { backdropMotion } from "./motion";
import type { Message, Room } from "./protocol";
import {
  ForwardDialog,
  MembersPanel,
  PinnedPanel,
  ServerSearchPanel,
  StarredPanel,
  TeamInfoPanel,
  UserCardDialog,
  type RoomTool,
} from "./RoomPanels";
import { palette as c } from "./theme";
import { ThreadPanel } from "./ThreadPanel";
import { Icon } from "./ui";
import type { Workspace } from "./workspace";

export function ChatOverlays(p: {
  w: Workspace;
  room: Room;
  roomHeaderHeight: number;
  tool: Signal<RoomTool>;
  dragging: boolean;
  rightPanelOpen: boolean;
  exporting: boolean;
  selection: ReturnType<typeof useExportSelection>;
  closeExport: () => void;
  filtered: Message[];
  query: string;
  threading: boolean;
  closeThreads: () => void;
  jumpTo: (id: string) => void;
  canAutoRead: boolean;
  blocked: boolean;
  selectedUser: Signal<string | null>;
  forwarding: Signal<Message | null>;
  reporting: Signal<Message | null>;
  receiptsFor: Signal<Message | null>;
  deletion: Signal<Message | null>;
  showE2E: Signal<boolean>;
  external: Signal<"apps" | "support" | null>;
  teamInfoOpen: boolean;
  openPanel: (panel: Exclude<RoomTool, null>) => void;
  searchSeed: string;
  openSearchHit: (message: Message) => void;
  jumpToSearchHit: (hit: Pick<Message, "id" | "tmid">) => Promise<void>;
  focusedReply: string | null;
  onRestoreFocus: (focus: () => void) => void;
}) {
  return (
    <>
      <If when={p.dragging}>
        {() => {
          const dropMotion = backdropMotion();

          return (
            <View
              testID="file-drop-overlay"
              style={{
                position: "absolute",
                top: 48,
                right: p.rightPanelOpen ? panelWidth() + 12 : 12,
                bottom: 12,
                left: 12,
                borderRadius: 12,
                borderWidth: 2,
                borderColor: c().accent,
                backgroundColor: c().tint,
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                ...dropMotion.style,
              }}
            >
              <Icon name="clip" size={28} color={c().accent} />
              <Text style={{ fontSize: 15, fontWeight: 700, color: c().accent }}>
                {t("composer.dropHint")}
              </Text>
            </View>
          );
        }}
      </If>

      <If when={p.exporting}>
        <ExportPanel
          w={p.w}
          selection={p.selection}
          close={p.closeExport}
          visible={p.filtered}
          searching={!!p.query.trim()}
        />
      </If>

      <If when={p.threading}>
        <ThreadPanel
          w={p.w}
          room={p.room}
          close={p.closeThreads}
          onJumpRoot={p.jumpTo}
          canAutoRead={
            p.canAutoRead &&
            !p.blocked &&
            !p.selectedUser() &&
            !p.forwarding() &&
            !p.reporting() &&
            !p.receiptsFor() &&
            !p.deletion()
          }
          focusTarget={p.onRestoreFocus}
          focusedReply={p.focusedReply}
          openUser={(u) => p.selectedUser.set(u)}
        />
      </If>

      <If when={p.tool() === "members"}>
        <MembersPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          openUser={(u) => p.selectedUser.set(u)}
        />
      </If>

      <If when={p.tool() === "pinned"}>
        <PinnedPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          onJump={(m) => p.jumpTo(m.id)}
        />
      </If>

      <If when={p.tool() === "starred"}>
        <StarredPanel
          w={p.w}
          room={p.room}
          close={() => p.tool.set(null)}
          onJump={(m) => p.jumpTo(m.id)}
        />
      </If>

      <If when={p.tool() === "search" && !p.room.encrypted}>
        <ServerSearchPanel
          w={p.w}
          room={p.room}
          initialQuery={p.searchSeed}
          close={() => p.tool.set(null)}
          onJump={(m) => {
            if (m.rid !== p.room.id) {
              return p.openSearchHit(m);
            }

            if (windowSize().width < 925) {
              p.tool.set(null);
            }

            void p.jumpToSearchHit(m);
          }}
        />
      </If>

      <If when={p.tool() === "files"}>
        <RoomFilesPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>

      <If when={p.tool() === "mentions"}>
        <MentionsPanel w={p.w} room={p.room} jump={p.jumpTo} close={() => p.tool.set(null)} />
      </If>

      <If when={p.tool() === "discussions" && !p.room.encrypted}>
        <DiscussionsPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>

      <If when={p.tool() === "calendar"}>
        <CalendarPanel w={p.w} close={() => p.tool.set(null)} />
      </If>

      <If when={p.external()}>
        <ExternalTools
          w={p.w}
          room={p.room}
          support={p.external() === "support"}
          close={() => p.external.set(null)}
        />
      </If>

      <Each of={p.w.apps.surface() ? [p.w.apps.surface()!] : []} key={(s) => s.version}>
        {(item) => <AppForm w={p.w} view={item().view} />}
      </Each>

      <If when={p.tool() === "videoconf"}>
        <VideoConfPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>

      <If when={p.tool() === "settings"}>
        <RoomSettingsPanel w={p.w} room={p.room} close={() => p.tool.set(null)} />
      </If>

      <If when={p.teamInfoOpen}>
        <TeamInfoPanel
          w={p.w}
          room={p.room}
          top={p.roomHeaderHeight}
          close={() => p.tool.set(null)}
          edit={() => p.openPanel("settings")}
          viewChannels={() => p.openPanel("teamChannels")}
        />
      </If>

      <If when={p.tool() === "teamChannels"}>
        <TeamChannelsPanel
          w={p.w}
          room={p.room}
          openRoom={(rid) => {
            p.tool.set(null);
            p.w.select(rid);
          }}
          close={() => p.tool.set(null)}
        />
      </If>

      <If when={p.showE2E()}>
        <E2EDialog w={p.w} close={() => p.showE2E.set(false)} />
      </If>

      <If when={p.reporting()}>
        {(msg) => (
          <ReportMessageDialog w={p.w} message={msg()} close={() => p.reporting.set(null)} />
        )}
      </If>

      <If when={p.receiptsFor()}>
        {(msg) => (
          <ReadReceiptsDialog w={p.w} message={msg()} close={() => p.receiptsFor.set(null)} />
        )}
      </If>

      <If when={p.selectedUser()}>
        {(username) => (
          <UserCardDialog
            w={p.w}
            username={username()}
            close={() => p.selectedUser.set(null)}
          />
        )}
      </If>

      <If when={p.forwarding()}>
        {(msg) => (
          <ForwardDialog w={p.w} message={msg()} close={() => p.forwarding.set(null)} />
        )}
      </If>
    </>
  );
}
