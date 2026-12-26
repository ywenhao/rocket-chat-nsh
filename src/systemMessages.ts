import { t } from "nsh/i18n";
import type { Message } from "./protocol";

export function formatSystemMessage(
  message: Pick<Message, "systemType" | "author" | "text" | "removedBy">,
): string | null {
  const kind = message.systemType;

  if (!kind || kind === "e2e") {
    return null;
  }

  const user = message.author || "Someone";
  const value = message.text || "";

  switch (kind) {
    case "uj":
      return t("system.joined", { user });
    case "ul":
      return t("system.left", { user });
    case "ru":
      return t("system.removed", { user, target: value || user });
    case "au":
      return t("system.added", { user, target: value || user });
    case "r":
      return t("system.renamed", { user, value });
    case "room_changed_topic":
      return t("system.topic", { user, value });
    case "room_changed_announcement":
      return t("system.announcement", { user, value });
    case "room_changed_description":
      return t("system.description", { user, value });
    case "room_changed_privacy":
      return t("system.privacy", { user, value });
    case "subscription-role-added":
      return t("system.roleAdded", { user, target: value || user });
    case "subscription-role-removed":
      return t("system.roleRemoved", { user, target: value || user });
    case "message_pinned":
      return t("system.pinned", { user });
    case "discussion-created":
      return t("system.discussion", { user, value });
    case "ujt":
      return t("system.teamJoined", { user });
    case "ult":
      return t("system.teamLeft", { user });
    case "added-user-to-team":
      return t("system.teamAdded", { user, target: value || user });
    case "removed-user-from-team":
      return t("system.teamRemoved", { user, target: value || user });
    case "rm":
      if (message.removedBy) {
        return t("system.removedMessage");
      }

      return t(message.author ? "system.senderMessageRemoved" : "system.deleted");
    case "user-muted":
      return t("system.muted", { user, target: value || user });
    case "user-unmuted":
      return t("system.unmuted", { user, target: value || user });
    case "room_e2e_enabled":
      return t("system.e2eEnabled", { user });
    case "room_e2e_disabled":
      return t("system.e2eDisabled", { user });
    case "videoconf":
      return t("system.videoConf", { user });
    case "livechat-close":
      return t("system.livechatClosed");
    case "omnichannel_placed_chat_on_hold":
      return t("system.livechatHold");
    case "omnichannel_on_hold_chat_resumed":
      return t("system.livechatResumed");
    default:
      return null;
  }
}
