import { cleanup, computed, effect, Image, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { imageType, maxAttachmentBytes, type AttachmentImage } from "./images";
import type { Client } from "./protocol";
import { palette as c } from "./theme";
import { Icon } from "./ui";
import type { Workspace } from "./workspace";

export function FileIcon(p: { file: File }) {
  const src = signal("");
  effect(() => {
    const file = p.file;
    const type = imageType(file.type);
    src.set("");
    if (!type || file.size > maxAttachmentBytes) return;
    let current = true;
    void file
      .arrayBuffer()
      .then((bytes) => {
        if (current) src.set("data:" + type + ";base64," + Buffer.from(bytes).toString("base64"));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  });
  return (
    <If when={src()} else={<Icon name="clip" />}>
      <Image
        testID="file-preview"
        src={src()}
        onError={() => src.set("")}
        style={{ width: 42, height: 42, marginVertical: 5, borderRadius: 5, objectFit: "cover" }}
      />
    </If>
  );
}

const fill = { position: "absolute", width: "100%", height: "100%", top: 0, left: 0 } as const;

function LoadButton(p: { retry?: boolean; load: () => void }) {
  const label = () => t(p.retry ? "image.retry" : "image.load");
  return (
    <View
      role="button"
      testID={p.retry ? "image-retry" : "image-load"}
      accessibilityLabel={label()}
      tooltip={label()}
      onPress={p.load}
      style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer" }}
      hoverStyle={{ backgroundColor: c().hover }}
    >
      <Icon name={p.retry ? "refresh" : "image"} size={26} color={c().muted} />
      <Text style={{ color: c().text, fontSize: 13, textAlign: "center" }}>{label()}</Text>
    </View>
  );
}

// The row owns the request and decoded source. Leaving the room, recycling
// the row, or collapsing the attachment releases both.
function ImageRequest(p: { image: AttachmentImage; client: Client; retry: () => void }) {
  const abort = new AbortController();
  const src = signal("");
  const state = signal<"loading" | "ready" | "failed">("loading");
  cleanup(() => abort.abort());
  const fail = () => {
    if (!abort.signal.aborted) state.set("failed");
  };
  void p.client
    .image(p.image.url, abort.signal)
    .then((data) => {
      if (!abort.signal.aborted) src.set(data);
    })
    .catch(fail);
  return (
    <If when={state() !== "failed"} else={<LoadButton retry load={p.retry} />}>
      <If when={state() === "loading" && p.image.preview}>
        <Image testID="image-preview" src={p.image.preview} style={{ ...fill, objectFit: "cover" }} />
      </If>
      <If when={src()}>
        <Image
          testID="image-content"
          accessibilityLabel={p.image.alt || p.image.title}
          src={src()}
          onLoad={() => state.set("ready")}
          onError={fail}
          style={{ ...fill, objectFit: "contain" }}
        />
      </If>
      <If when={state() === "loading"}>
        <View
          testID="image-loading"
          role="progressbar"
          accessibilityLabel={t("image.loading")}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 18,
            backgroundColor: c().paper,
          }}
        >
          <View
            style={{
              animationName: "spin",
              animationDuration: 950,
              animationIterationCount: "infinite",
              animationTimingFunction: "linear",
              animationFrameRate: 30,
            }}
          >
            <Icon name="spinner" size={16} color={c().accent} />
          </View>
          <If when={p.image.width >= 150}>
            <Text style={{ color: c().text, fontSize: 12 }}>{t("image.loading")}</Text>
          </If>
        </View>
      </If>
    </If>
  );
}

export function ImageAttachment(p: { w: Workspace; image: AttachmentImage }) {
  const expanded = signal<boolean | null>(null);
  const open = () =>
    expanded() ??
    !(
      p.image.collapsed ||
      (p.w.me.preferences?.collapseMediaByDefault ?? p.w.policy().collapseMediaByDefault)
    );
  const attempt = signal(0);
  const auto = computed(() => p.w.me.preferences?.autoImageLoad ?? p.w.policy().autoImageLoad ?? true);
  const load = () => attempt.update((v) => v + 1);
  return (
    <View style={{ gap: 5, minWidth: 0 }}>
      <If when={p.image.description}>
        <Text style={{ color: c().text, fontSize: 14 }}>{p.image.description}</Text>
      </If>
      <View
        testID="image-toggle"
        role="button"
        accessibilityLabel={t(open() ? "image.collapse" : "image.expand")}
        tooltip={t(open() ? "image.collapse" : "image.expand")}
        onPress={() => expanded.set(!open())}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          alignSelf: "flex-start",
          maxWidth: "100%",
          cursor: "pointer",
        }}
      >
        <Icon name={open() ? "down" : "right"} size={14} color={c().muted} />
        <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1, flexShrink: 1 }}>
          {p.image.title || t("message.attachment")}
        </Text>
      </View>
      <If when={open()}>
        <View
          testID="image-frame"
          style={{
            width: p.image.width,
            maxWidth: "100%",
            aspectRatio: p.image.width / p.image.height,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: c().border,
            backgroundColor: c().panel,
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          <If when={p.w.client}>
            {(client) => (
              <If when={auto() || attempt() > 0} else={<LoadButton load={load} />}>
                <Each of={[attempt()]} key={(id) => id}>
                  {() => <ImageRequest client={client()} image={p.image} retry={load} />}
                </Each>
              </If>
            )}
          </If>
        </View>
      </If>
    </View>
  );
}
