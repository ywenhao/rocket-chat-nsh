import { cleanup, mount, signal, Text } from "nsh";
import { setLocale } from "nsh/i18n";
import { setupNotifications } from "../src/notifications";
import { Client, type Room } from "../src/protocol";
import { Workspace } from "../src/workspace";

// Drive the real delivery code with an in-memory account. Only the desktop
// notification service and HTTP responses are supplied by the test.
function NotificationsFixture() {
  setLocale("en");
  const workspace = new Workspace(
    "chat.example.org",
    {
      id: "me",
      name: "Sample",
      profile: { name: "Sample", username: "sample", nickname: "", email: "", bio: "" },
      presence: "online",
      statusText: "",
    },
    Client.fromSession("https://chat.example.org", "me", "fixture-only"),
  );
  const room: Room = {
    id: "dm",
    name: "Alice",
    section: "direct",
    username: "alice",
    private: false,
    encrypted: false,
    readonly: false,
    favorite: false,
    topic: "",
    announcement: "",
    unread: 1,
  };
  workspace.rooms.set([room]);
  workspace.status.set("connected");
  workspace.selected.set(room.id);
  cleanup(() => workspace.close());

  const notifications = setupNotifications({
    spaces: () => [workspace],
    active: () => workspace,
    adding: () => false,
    settingsOpen: () => false,
    inForeground: () => false,
    openTarget: () => {},
    saveTargets: () => {},
  });
  notifications.finishRestore();
  const result = signal("pending");
  const send = (id: string) =>
    notifications.notify(workspace, { id, rid: room.id, title: "Alice", body: "Message" });

  async function deliver() {
    await send("visible");
    workspace.rooms.set([{ ...room, encrypted: true }]);
    await send("encrypted");
    workspace.rooms.set([room]);
    notifications.setPreview(false);
    await send("hidden");
    const targets = notifications.savedTargets(workspace.key);
    result.set(JSON.stringify(targets?.map((target) => target.canReply)));
    notifications.clearRoom(workspace.key, room.id);
  }

  void deliver();
  return <Text>{result()}</Text>;
}

mount(NotificationsFixture);
