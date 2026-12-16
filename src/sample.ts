import { effect, untracked } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import type { Message, Room, Section } from "./protocol";
import { Workspace } from "./workspace";

type SampleKey = Extract<TranslationKey, `sample.${string}`>;

// A local-only workspace. Never use synthetic messages as fallback for a live server.
export function sampleWorkspace() {
  const rooms: Room[] = [];
  const messages: Message[] = [];
  const now = Date.now();
  const labels = new Map<string, { name: SampleKey; topic?: SampleKey }>();
  function add(section: Section, id: string, name: SampleKey, topic?: SampleKey, unread = 0) {
    labels.set(id, { name, topic });
    rooms.push({
      id,
      section,
      name: "",
      topic: "",
      unread,
      private: id === "planning",
      readonly: false,
      encrypted: false,
      favorite: id === "studio",
      announcement: "",
    });
  }
  add("teams", "studio", "sample.studio", "sample.studioTopic");
  add("teams", "planning", "sample.planning", "sample.planningTopic", 2);
  add("channels", "general", "sample.general");
  add("channels", "frontend", "sample.frontend", "sample.frontendTopic", 3);
  add("channels", "coffee", "sample.coffee");
  add("channels", "library", "sample.library");
  add("direct", "lin", "sample.lin");
  add("direct", "zhou", "sample.zhou", undefined, 1);
  add("direct", "yang", "sample.yang");
  add("direct", "mei", "sample.mei");

  function line(rid: string, author: SampleKey, text: SampleKey, minutes: number) {
    const time = now - minutes * 60000;
    messages.push({
      id: "sample-" + messages.length,
      rid,
      get author() {
        return t(author);
      },
      uid: author === "sample.me" ? "local" : author,
      get text() {
        return t(text);
      },
      time,
      updated: time,
    });
  }
  line("studio", "sample.lin", "sample.greeting", 46);
  line("studio", "sample.zhou", "sample.question", 40);
  line("studio", "sample.lin", "sample.agenda", 36);
  line("studio", "sample.me", "sample.check", 31);
  line("studio", "sample.yang", "sample.shortcut", 23);
  line("studio", "sample.lin", "sample.review", 7);
  line("planning", "sample.zhou", "sample.rescheduled", 8);
  line("frontend", "sample.yang", "sample.scroll", 4);
  line("zhou", "sample.zhou", "sample.invite", 2);

  const workspace = Workspace.example(rooms, messages);
  // Relabel the existing sample rooms without resetting favorites, drafts or read state.
  effect(() => {
    workspace.rooms.set(
      untracked(workspace.rooms).map((room) => {
        const { name, topic } = labels.get(room.id)!;
        return { ...room, name: t(name), topic: topic ? t(topic) : "" };
      }),
    );
  });
  return workspace;
}
