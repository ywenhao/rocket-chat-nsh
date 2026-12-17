import { cleanup, Clipboard, computed, effect, Image, signal, Text, View, windowSize } from "nsh";
import { Dialog } from "nsh/base";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { saveAttachment } from "./export";
import {
  formatBytes,
  imageType,
  imageURL,
  maxAttachmentBytes,
  type AttachmentFile,
  type AttachmentImage,
} from "./images";
import { noticeText, type Notice } from "./language";
import { reason, type Client } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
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
function ImageRequest(p: {
  image: AttachmentImage;
  client: Client;
  retry: () => void;
  preview: (src: string) => void;
  onFetched: (src: string) => void;
}) {
  const abort = new AbortController();
  const src = signal("");
  const state = signal<"loading" | "ready" | "failed">("loading");
  cleanup(() => {
    abort.abort();
    p.onFetched("");
  });
  const fail = () => {
    if (!abort.signal.aborted) {
      state.set("failed");
      p.onFetched("");
    }
  };
  void p.client
    .image(p.image.url, abort.signal)
    .then((data) => {
      if (!abort.signal.aborted) {
        src.set(data);
        p.onFetched(data);
      }
    })
    .catch(fail);
  return (
    <If when={state() !== "failed"} else={<LoadButton retry load={p.retry} />}>
      <If when={state() === "loading" && p.image.preview}>
        <Image testID="image-preview" src={p.image.preview} style={{ ...fill, objectFit: "cover" }} />
      </If>
      <If when={src()}>
        <View
          role="button"
          accessibilityLabel={p.image.alt || p.image.title}
          onPress={() => {
            if (state() === "ready" && src()) p.preview(src());
          }}
          style={{ ...fill, cursor: "pointer" }}
        >
          <Image
            testID="image-content"
            accessibilityLabel={p.image.alt || p.image.title}
            src={src()}
            onLoad={() => state.set("ready")}
            onError={fail}
            style={{ ...fill, objectFit: "contain" }}
          />
        </View>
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
  const fetchedSrc = signal("");
  const lightbox = signal("");
  const zoom = signal(1);
  const saving = signal(false);
  const savedPath = signal("");
  const saveError = signal<Notice | null>(null);
  const openLightbox = (src: string) => {
    zoom.set(1);
    savedPath.set("");
    saveError.set(null);
    lightbox.set(src);
  };
  let saveAbort: AbortController | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    saveAbort?.abort();
  });
  const auto = computed(() => p.w.me.preferences?.autoImageLoad ?? p.w.policy().autoImageLoad ?? true);
  const load = () => attempt.update((v) => v + 1);

  async function downloadImage() {
    if (saving()) return;
    saveAbort?.abort();
    const controller = new AbortController();
    saveAbort = controller;
    saving.set(true);
    savedPath.set("");
    saveError.set(null);
    try {
      const bytes = await p.w.client.downloadFile(p.image.url, controller.signal);
      const path = await saveAttachment(p.image.title || "image.png", bytes, controller.signal);
      if (alive && saveAbort === controller) savedPath.set(path);
    } catch (e) {
      if (alive && saveAbort === controller && !controller.signal.aborted) saveError.set(reason(e));
    } finally {
      if (alive && saveAbort === controller) saving.set(false);
    }
  }

  function openSaved(path: string, reveal: boolean) {
    saveError.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (alive) saveError.set(reason(e));
    });
  }

  return (
    <View style={{ gap: 5, minWidth: 0 }}>
      <If when={p.image.description}>
        <Text style={{ color: c().text, fontSize: 14 }}>{p.image.description}</Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}>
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
            flexShrink: 1,
            cursor: "pointer",
          }}
        >
          <Icon name={open() ? "down" : "right"} size={14} color={c().muted} />
          <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1, flexShrink: 1 }}>
            {p.image.title || t("message.attachment")}
          </Text>
        </View>
        <If when={open() && fetchedSrc()}>
          <Tool
            id="image-open"
            label={t("image.expand")}
            icon="image"
            action={() => openLightbox(fetchedSrc())}
          />
        </If>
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
          <If when={auto() || attempt() > 0} else={<LoadButton load={load} />}>
            <Each of={[attempt()]} key={(id) => id}>
              {() => (
                <ImageRequest
                  client={p.w.client}
                  image={p.image}
                  retry={load}
                  preview={openLightbox}
                  onFetched={(data) => fetchedSrc.set(data)}
                />
              )}
            </Each>
          </If>
        </View>
      </If>
      <If when={lightbox()}>
        <Dialog
          testID="image-lightbox"
          animation="none"
          accessibilityLabel={p.image.title || t("message.attachment")}
          onOpenChange={({ open: next }) => {
            if (!next) lightbox.set("");
          }}
          backdropStyle={{ backgroundColor: "#0b1220b0" }}
          style={{
            margin: "auto",
            width: Math.min(860, windowSize().width - 36),
            height: Math.min(640, windowSize().height - 36),
            backgroundColor: c().paper,
            borderRadius: 12,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: 48,
              paddingHorizontal: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              borderBottomWidth: 1,
              borderBottomColor: c().border,
            }}
          >
            <Text style={{ flex: 1, fontSize: 14, fontWeight: 600, color: c().ink, numberOfLines: 1 }}>
              {p.image.title || t("message.attachment")}
            </Text>
            <Action
              id="image-zoom-out"
              label="-"
              disabled={zoom() <= 0.5}
              action={() => zoom.update((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            />
            <Text style={{ fontSize: 12, color: c().muted }}>{Math.round(zoom() * 100)}%</Text>
            <Action
              id="image-zoom-in"
              label="+"
              disabled={zoom() >= 2.5}
              action={() => zoom.update((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
            />
            <Action
              id="image-save"
              primary
              disabled={saving()}
              label={saving() ? t("file.downloading") : t("file.save")}
              action={() => void downloadImage()}
            />
            <Tool
              id="image-lightbox-close"
              label={t("message.cancel")}
              icon="close"
              action={() => lightbox.set("")}
            />
          </View>
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              padding: 14,
              overflow: "hidden",
            }}
          >
            <Image
              src={lightbox()}
              style={{
                width: Math.round(Math.min(780, windowSize().width - 80) * zoom()),
                height: Math.round(Math.min(500, windowSize().height - 140) * zoom()),
                objectFit: "contain",
              }}
            />
          </View>
          <If when={savedPath() || saveError()}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 8,
                backgroundColor: c().panel,
                borderTopWidth: 1,
                borderTopColor: c().border,
              }}
            >
              <Text
                style={{
                  flex: 1,
                  fontSize: 12,
                  color: saveError() ? c().accent : c().text,
                  numberOfLines: 1,
                }}
              >
                {saveError() ? noticeText(saveError()) : t("file.saved", { path: savedPath() })}
              </Text>
              <If when={savedPath()}>
                <Action
                  id="image-open-file"
                  label={t("file.open")}
                  action={() => openSaved(savedPath(), false)}
                />
                <Action
                  id="image-reveal-file"
                  label={t("file.reveal")}
                  action={() => openSaved(savedPath(), true)}
                />
                <Action
                  id="image-copy-path"
                  label={t("export.copy")}
                  action={() => void Clipboard.writeText(savedPath())}
                />
              </If>
            </View>
          </If>
        </Dialog>
      </If>
    </View>
  );
}

export function FileAttachment(p: { w: Workspace; file: AttachmentFile }) {
  const downloading = signal(false);
  const saved = signal("");
  const error = signal<Notice | null>(null);
  const copied = signal(false);
  let abort: AbortController | undefined;
  let timer: number | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    abort?.abort();
    clearTimeout(timer);
  });
  const canDownload = () => !!imageURL(p.w.client.base, p.file.url);

  async function download() {
    if (downloading() || !canDownload()) return;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    downloading.set(true);
    saved.set("");
    error.set(null);
    try {
      const bytes = await p.w.client.downloadFile(p.file.url, controller.signal);
      const path = await saveAttachment(p.file.title || "attachment", bytes, controller.signal);
      if (alive && abort === controller) saved.set(path);
    } catch (e) {
      if (alive && abort === controller && !controller.signal.aborted) error.set(reason(e));
    } finally {
      if (alive && abort === controller) downloading.set(false);
    }
  }

  async function copyPath() {
    if (!saved() || (await Clipboard.writeText(saved())) === "failed") return;
    copied.set(true);
    clearTimeout(timer);
    timer = setTimeout(() => copied.set(false), 1200);
  }

  function openSaved(path: string, reveal: boolean) {
    error.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (alive) error.set(reason(e));
    });
  }

  return (
    <View
      testID="file-card"
      style={{
        gap: 6,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().panel,
        maxWidth: 420,
      }}
    >
      <If when={p.file.description}>
        <Text style={{ color: c().text, fontSize: 13 }}>{p.file.description}</Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="clip" size={16} color={c().muted} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: c().ink, fontSize: 13, fontWeight: 600, numberOfLines: 1 }}>
            {p.file.title || t("message.attachment")}
          </Text>
          <If when={p.file.size || p.file.type}>
            <Text style={{ color: c().muted, fontSize: 11, numberOfLines: 1 }}>
              {[formatBytes(p.file.size), p.file.type].filter(Boolean).join(" · ")}
            </Text>
          </If>
        </View>
        <If when={canDownload()}>
          <If
            when={downloading()}
            else={
              <Tool
                id={error() ? "file-retry" : "file-download"}
                label={t(error() ? "file.retry" : "file.download")}
                icon={error() ? "refresh" : "download"}
                action={() => void download()}
              />
            }
          >
            <Action
              id="file-cancel"
              label={t("message.cancel")}
              action={() => {
                abort?.abort();
                downloading.set(false);
              }}
            />
          </If>
        </If>
      </View>
      <If when={downloading()}>
        <Text style={{ fontSize: 12, color: c().muted }}>{t("file.downloading")}</Text>
      </If>
      <If when={error()}>
        <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
      </If>
      <If when={saved()}>
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
            {t("file.saved", { path: saved() })}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Action id="file-open" label={t("file.open")} action={() => openSaved(saved(), false)} />
            <Action id="file-reveal" label={t("file.reveal")} action={() => openSaved(saved(), true)} />
            <Action
              id="file-copy-path"
              label={t(copied() ? "message.copied" : "export.copy")}
              action={() => void copyPath()}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
