import { cleanup, signal, Text, View, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import type { Workspace } from "./workspace";
import { reason } from "./protocol";
import type { NotificationTarget } from "./notifications";
import { noticeText } from "./language";
import { Field, body, row } from "./ManagementControls";
import { useMountDismiss } from "./overlay";
import { Action } from "./ui";
import { palette as c } from "./theme";

export function QuickReply(p: {
  current: { w: Workspace; target: NotificationTarget };
  close: () => void;
}) {
  const { w, target } = p.current;
  const message = signal("");
  const error = signal("");
  const busy = signal(false);
  let active = true;
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 17);

  cleanup(() => {
    active = false;
  });

  useMountDismiss(p.close, 42);

  async function send() {
    if (busy() || !message().trim()) {
      return;
    }

    busy.set(true);
    error.set("");

    try {
      await w.quickReply(target, id, message(), () => active && w.selected() === target.rid);
      if (active) {
        p.close();
      }
    } catch (e) {
      if (active) {
        error.set(noticeText(reason(e)));
      }
    } finally {
      if (active) {
        busy.set(false);
      }
    }
  }

  return (
    <Dialog
      animation="none"
      testID="reply-notification"
      accessibilityLabel={t("desk.reply")}
      onOpenChange={({ open }) => {
        if (!open) {
          p.close();
        }
      }}
      backdropStyle={{ backgroundColor: "#0b122080" }}
      style={{
        width: Math.min(432, windowSize().width - 32),
        padding: 18,
        margin: "auto",
        gap: 10,
        borderRadius: 12,
        backgroundColor: c().paper,
      }}
    >
      <Text style={body()}>{w.displayName() + " · @" + w.me.profile.username}</Text>
      <Text style={{ ...body(), fontWeight: 600 }}>
        {t("desk.replyTo", { name: w.room()?.name ?? "" })}
      </Text>

      <View style={row}>
        <Field
          id="reply-content"
          label={t("desk.reply")}
          value={message}
          disabled={busy()}
          submit={send}
        />
      </View>

      <If when={error()}>
        <Text style={{ ...body(), color: c().accent }}>{error()}</Text>
      </If>

      <View style={row}>
        <Action label={t("message.cancel")} action={p.close} />
        <Action
          primary
          id="reply-send"
          label={t("composer.send")}
          disabled={!message().trim() || busy()}
          action={send}
        />
      </View>
    </Dialog>
  );
}
