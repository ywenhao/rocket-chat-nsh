import { cleanup, signal, Text, View, type Signal } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { noticeText, type Notice } from "./language";
import { reason } from "./protocol";
import { palette as c } from "./theme";

const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;
const body = () => ({ fontSize: 13, color: c().ink });
const note = () => ({ fontSize: 12, color: c().muted });
const card = () => ({ backgroundColor: c().panel, padding: 10, gap: 6, borderRadius: 8 });

function Field(p: {
  id: string;
  label: string;
  value: Signal<string>;
  submit?: () => void;
  disabled?: boolean;
  masked?: boolean;
}) {
  return (
    <Input
      testID={p.id}
      accessibilityLabel={p.label}
      placeholder={p.label}
      value={p.value()}
      onChange={({ value }) => p.value.set(value)}
      onSubmit={() => {
        if (!p.disabled) {
          p.submit?.();
        }
      }}
      masked={p.masked}
      readonly={p.disabled}
      style={{
        height: 35,
        borderWidth: 1,
        borderRadius: 7,
        borderColor: c().line,
        backgroundColor: c().paper,
        paddingHorizontal: 8,
        fontSize: 13,
        color: c().ink,
        placeholderColor: c().muted,
        flex: 1,
        minWidth: 128,
      }}
    />
  );
}

// Requests belong to the currently mounted account, tab and filter.
function useTask() {
  let pending: AbortController | undefined;
  const busy = signal(false);
  const error = signal<Notice | null>(null);

  function clear() {
    pending?.abort();
    pending = undefined;
    busy.set(false);
    error.set(null);
  }

  cleanup(() => pending?.abort());

  async function run<T>(
    action: (cancel: AbortSignal) => Promise<T>,
    apply: (value: T) => void,
  ) {
    clear();
    const token = new AbortController();
    pending = token;
    busy.set(true);

    try {
      const result = await action(token.signal);
      if (!token.signal.aborted) {
        apply(result);
      }
    } catch (e) {
      if (!token.signal.aborted) {
        error.set(reason(e));
      }
    } finally {
      if (token === pending) {
        busy.set(false);
      }
    }
  }

  return { busy, error, clear, run };
}

function Feedback(p: { task: ReturnType<typeof useTask>; empty?: boolean }) {
  return (
    <View>
      <If when={p.task.busy()}>
        <Text style={note()}>{t("room.loading")}</Text>
      </If>

      <If when={p.task.error()}>
        <Text style={{ ...body(), color: c().accent }}>{noticeText(p.task.error())}</Text>
      </If>

      <If when={!p.task.busy() && !p.task.error() && p.empty}>
        <Text style={note()}>{t("admin.noResults")}</Text>
      </If>
    </View>
  );
}

export { row, body, note, card, Field, Feedback, useTask };
