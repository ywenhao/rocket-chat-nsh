import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  PanResponder,
  signal,
  Text,
  View,
  windowSize,
} from "nsh";
import { Dialog } from "nsh/base";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { openDocument } from "./DesktopDialogs";
import type { SealedFile } from "./e2e";
import { saveAttachment } from "./export";
import { downloadToFile } from "./downloads";
import {
  formatBytes,
  imageType,
  imageURL,
  maxAttachmentBytes,
  type AttachmentFile,
  type AttachmentImage,
} from "./images";
import { noticeText, type Notice } from "./language";
import {
  dialogBackdrop,
  dialogMotion,
  pressTransition,
  ShimmerBox,
  springTransform,
  transformTransition,
} from "./motion";
import { useDismiss } from "./overlay";
import {
  isAudioAttachment,
  isPreviewableDocument,
  isVideoAttachment,
  MediaAttachment,
} from "./MediaAttachment";
import { reason, type Client } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tip, Tool } from "./ui";
import type { Workspace } from "./workspace";

export function FileIcon(p: { file: File }) {
  const src = signal("");
  effect(() => {
    const file = p.file;
    const type = imageType(file.type);
    src.set("");
    if (!type || file.size > maxAttachmentBytes) {
      return;
    }
    let current = true;
    void file
      .arrayBuffer()
      .then((bytes) => {
        if (current) {
          src.set("data:" + type + ";base64," + Buffer.from(bytes).toString("base64"));
        }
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
        style={{
          width: 42,
          height: 42,
          marginVertical: 5,
          borderRadius: 5,
          objectFit: "cover",
        }}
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
      tooltip={<Tip text={label()} />}
      onPress={p.load}
      style={{
        ...fill,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        cursor: "pointer",
      }}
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
}) {
  const abort = new AbortController();
  const src = signal("");
  const state = signal<"loading" | "ready" | "failed">("loading");
  cleanup(() => abort.abort());
  const fail = () => {
    if (!abort.signal.aborted) {
      state.set("failed");
    }
  };
  void p.client
    .image(p.image.url, abort.signal)
    .then((data) => {
      if (!abort.signal.aborted) {
        src.set(data);
      }
    })
    .catch(fail);
  return (
    <If when={state() !== "failed"} else={<LoadButton retry load={p.retry} />}>
      <If when={state() === "loading" && p.image.preview}>
        <Image
          testID="image-preview"
          src={p.image.preview}
          style={{ ...fill, objectFit: "cover" }}
        />
      </If>
      <If when={state() === "loading" && !p.image.preview}>
        <ShimmerBox style={{ ...fill, backgroundColor: c().hover }} />
      </If>
      <If when={src()}>
        <View
          testID="image-open"
          role="button"
          accessibilityLabel={p.image.alt || p.image.title}
          onPress={() => p.preview(src())}
          style={{ ...fill, cursor: "pointer" }}
        >
          <Image
            testID="image-content"
            accessibilityLabel={p.image.alt || p.image.title}
            src={src()}
            onLoad={() => state.set("ready")}
            onError={fail}
            style={{
              ...fill,
              objectFit: "contain",
              opacity: state() === "ready" ? 1 : 0,
              ...transformTransition(180),
            }}
          />
        </View>
      </If>
      <If when={state() === "loading"}>
        <View
          testID="image-loading"
          role="progressbar"
          accessibilityLabel={t("image.loading")}
          style={{
            pointerEvents: "none",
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

export function clampImagePan(
  x: number,
  y: number,
  zoom: number,
  width: number,
  height: number,
) {
  if (zoom <= 1) {
    return { x: 0, y: 0 };
  }
  const maxX = Math.max(0, (width * (zoom - 1)) / 2);
  const maxY = Math.max(0, (height * (zoom - 1)) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

export function imagePanCursor(
  zoom: number,
  dragging: boolean,
): "default" | "grab" | "grabbing" {
  return zoom > 1 ? (dragging ? "grabbing" : "grab") : "default";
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
  const lightbox = signal("");
  const lightboxTitle = signal("");
  const lightboxUrl = signal("");
  const zoom = signal(1);
  const panX = signal(0);
  const panY = signal(0);
  const dragging = signal(false);
  let stageSize = { width: 0, height: 0 };
  let panOrigin = { x: 0, y: 0 };
  const saving = signal(false);
  const savedPath = signal("");
  const saveError = signal<Notice | null>(null);
  const imageCopied = signal(false);
  let copyTimer: number | undefined;
  let stepAbort: AbortController | undefined;
  function clampPan(x: number, y: number, z = zoom()) {
    const w = stageSize.width > 0 ? stageSize.width : Math.max(0, windowSize().width - 28);
    const h = stageSize.height > 0 ? stageSize.height : Math.max(0, windowSize().height - 76);
    return clampImagePan(x, y, z, w, h);
  }

  function resetView() {
    zoom.set(1);
    panX.set(0);
    panY.set(0);
    dragging.set(false);
  }

  function updateZoom(next: number) {
    const clamped = Math.max(0.5, Math.min(2.5, Number(next.toFixed(2))));
    zoom.set(clamped);
    if (clamped <= 1) {
      panX.set(0);
      panY.set(0);
      dragging.set(false);
    } else {
      const bound = clampPan(panX(), panY(), clamped);
      panX.set(bound.x);
      panY.set(bound.y);
    }
  }
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => zoom() > 1,
    onMoveShouldSetPanResponder: () => zoom() > 1,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      if (zoom() <= 1) {
        return;
      }
      panOrigin = { x: panX(), y: panY() };
      dragging.set(true);
    },
    onPanResponderMove: (_e, g) => {
      if (zoom() <= 1) {
        return;
      }
      const next = clampPan(panOrigin.x + g.dx, panOrigin.y + g.dy);
      panX.set(next.x);
      panY.set(next.y);
    },
    onPanResponderRelease: () => {
      dragging.set(false);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
    },
  });
  const gallery = () => {
    const all: AttachmentImage[] = [];
    for (const m of p.w.items()) {
      for (const img of m.images ?? []) {
        all.push(img);
      }
    }
    return all;
  };
  const activeIndex = signal(-1);
  const lightboxIndex = () => {
    const all = gallery();
    const idx = activeIndex();
    if (idx >= 0 && idx < all.length && all[idx].url === lightboxUrl()) {
      return idx;
    }
    const url = lightboxUrl();
    return url ? all.findIndex((i) => i.url === url) : -1;
  };
  const currentImage = () => {
    const all = gallery();
    const idx = lightboxIndex();
    return (idx >= 0 ? all[idx] : undefined) ?? p.image;
  };
  const closeLightbox = () => {
    stepAbort?.abort();
    resetView();
    activeIndex.set(-1);
    lightbox.set("");
    lightboxUrl.set("");
  };
  useDismiss(() => !!lightboxUrl(), closeLightbox, 25);
  const openLightbox = (src: string) => {
    stepAbort?.abort();
    resetView();
    savedPath.set("");
    saveError.set(null);
    imageCopied.set(false);
    const all = gallery();
    const exact = all.indexOf(p.image);
    activeIndex.set(exact >= 0 ? exact : all.findIndex((i) => i.url === p.image.url));
    lightboxTitle.set(p.image.title || t("message.attachment"));
    lightboxUrl.set(p.image.url);
    lightbox.set(src);
  };
  let saveAbort: AbortController | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
    stepAbort?.abort();
    saveAbort?.abort();
  });
  const auto = computed(
    () => p.w.me.preferences?.autoImageLoad ?? p.w.policy().autoImageLoad ?? true,
  );
  const load = () => attempt.update((v) => v + 1);

  async function stepLightbox(delta: -1 | 1) {
    const all = gallery();
    if (all.length < 2) {
      return;
    }
    const cur = lightboxIndex();
    const nextIdx = cur < 0 ? 0 : (cur + delta + all.length) % all.length;
    const target = all[nextIdx];
    if (!target) {
      return;
    }
    stepAbort?.abort();
    const controller = new AbortController();
    stepAbort = controller;
    activeIndex.set(nextIdx);
    lightbox.set("");
    lightboxUrl.set(target.url);
    lightboxTitle.set(target.title || t("message.attachment"));
    resetView();
    savedPath.set("");
    saveError.set(null);
    imageCopied.set(false);
    try {
      const nextSrc = await p.w.client.image(target.url, controller.signal);
      if (
        alive &&
        !controller.signal.aborted &&
        lightboxUrl() === target.url &&
        activeIndex() === nextIdx
      ) {
        lightbox.set(nextSrc);
      }
    } catch (e) {
      if (
        alive &&
        !controller.signal.aborted &&
        lightboxUrl() === target.url &&
        activeIndex() === nextIdx
      ) {
        saveError.set(reason(e));
      }
    }
  }

  async function copyCurrentImage() {
    const src = lightbox();
    if (!src) {
      return;
    }
    saveError.set(null);
    try {
      await Clipboard.writeImage(src);
      if (alive) {
        imageCopied.set(true);
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          if (alive) {
            imageCopied.set(false);
          }
        }, 1500);
      }
    } catch (e) {
      if (alive) {
        saveError.set(reason(e));
      }
    }
  }

  async function downloadImage(image: AttachmentImage) {
    if (saveAbort) {
      return;
    }
    const controller = new AbortController();
    saveAbort = controller;
    if (alive) {
      saving.set(true);
      savedPath.set("");
      saveError.set(null);
    }
    const name = image.title || "image.png";
    const link = image.downloadUrl;
    const source =
      typeof link === "string" && imageURL(p.w.client.base, link) ? link : image.url;
    try {
      const path = await downloadToFile(
        {
          name,
          workspace: p.w.client.base,
          account: p.w.key,
          size: image.size,
          cancel: () => controller.abort(),
          retry: () => void downloadImage(image),
        },
        controller.signal,
        (progress, path) =>
          p.w.client.saveFile(source, path, controller.signal, progress, image.size),
      );
      if (path && alive && lightboxUrl() === image.url) {
        savedPath.set(path);
      }
    } catch (e) {
      const err = reason(e);
      if (alive && !controller.signal.aborted) {
        if (lightboxUrl() === image.url) {
          saveError.set(err);
        } else {
          p.w.error.set(err);
        }
      }
    } finally {
      saveAbort = undefined;
      if (alive) {
        saving.set(false);
      }
    }
  }

  function openSaved(path: string, reveal: boolean) {
    saveError.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (alive) {
        saveError.set(reason(e));
      }
    });
  }

  return (
    <View style={{ gap: 5, minWidth: 0 }}>
      <If when={p.image.description}>
        <Text style={{ color: c().text, fontSize: 14 }}>{p.image.description}</Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" }}>
        <View
          testID="image-toggle"
          role="button"
          accessibilityLabel={t(open() ? "image.collapse" : "image.expand")}
          tooltip={<Tip text={t(open() ? "image.collapse" : "image.expand")} />}
          onPress={() => expanded.set(!open())}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            flexShrink: 1,
            minWidth: 0,
            cursor: "pointer",
          }}
        >
          <Text style={{ color: c().muted, fontSize: 13, numberOfLines: 1, flexShrink: 1 }}>
            {p.image.title || t("message.attachment")}
          </Text>
          <If when={formatBytes(p.image.size)}>
            {(size) => (
              <Text style={{ color: c().muted, fontSize: 13, flexShrink: 0 }}>
                {"(" + size() + ")"}
              </Text>
            )}
          </If>
          <View style={{ rotate: open() ? "90deg" : "0deg", ...springTransform() }}>
            <Icon name="right" size={12} color={c().muted} />
          </View>
        </View>
        <If when={p.image.downloadUrl !== null}>
          <Tool
            id="image-download"
            label={t(saving() ? "file.downloading" : "image.download")}
            icon="cloudDownload"
            size={14}
            buttonSize={20}
            color={c().muted}
            disabled={saving()}
            action={() => void downloadImage(p.image)}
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
                />
              )}
            </Each>
          </If>
        </View>
      </If>
      <If when={lightboxUrl()}>
        {() => {
          const dlg = dialogMotion();
          const backdrop = dialogBackdrop("#0b1220b0");
          return (
            <Dialog
              testID="image-lightbox"
              animation="none"
              accessibilityLabel={p.image.title || t("message.attachment")}
              onOpenChange={({ open: next }) => {
                if (!next) {
                  closeLightbox();
                }
              }}
              backdropStyle={backdrop}
              style={{
                width: "100%",
                height: "100%",
                backgroundColor: c().paper,
                overflow: "hidden",
                ...dlg.style,
              }}
            >
              <View
                testID="image-lightbox-toolbar"
                style={{
                  minHeight: 48,
                  paddingHorizontal: 14,
                  paddingVertical: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  borderBottomWidth: 1,
                  borderBottomColor: c().border,
                }}
              >
                <View
                  desktop={{ windowDrag: true }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    flex: 1,
                    minWidth: 0,
                    height: 35,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 14,
                      fontWeight: 600,
                      color: c().ink,
                      numberOfLines: 1,
                    }}
                  >
                    {lightboxTitle() || p.image.title || t("message.attachment")}
                    {gallery().length > 1 && lightboxIndex() >= 0
                      ? ` (${lightboxIndex() + 1}/${gallery().length})`
                      : ""}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    flexShrink: 1,
                    minWidth: 0,
                    alignItems: "center",
                    justifyContent: "flex-end",
                    gap: 6,
                  }}
                >
                  <If when={gallery().length > 1}>
                    <Action
                      id="image-prev"
                      label="‹"
                      accessibilityLabel={t("extra.prevImage")}
                      tooltip={t("extra.prevImage")}
                      action={() => void stepLightbox(-1)}
                    />
                    <Action
                      id="image-next"
                      label="›"
                      accessibilityLabel={t("extra.nextImage")}
                      tooltip={t("extra.nextImage")}
                      action={() => void stepLightbox(1)}
                    />
                  </If>
                  <If when={zoom() > 1}>
                    <View
                      role="button"
                      testID="image-zoom-reset"
                      accessibilityLabel={t("extra.resetZoom")}
                      tooltip={<Tip text={t("extra.resetZoom")} placement="bottom" />}
                      focusVisibleStyle={{
                        outlineWidth: 2,
                        outlineColor: c().accent,
                        outlineOffset: -3,
                      }}
                      onPress={resetView}
                      style={{
                        width: 35,
                        height: 35,
                        flexShrink: 0,
                        borderRadius: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        backgroundColor: c().panel,
                        ...pressTransition(),
                      }}
                      hoverStyle={{ opacity: 0.88 }}
                      activeStyle={{ opacity: 0.78, scale: 0.97 }}
                    >
                      <Icon name="resetZoom" size={16} color={c().text} />
                    </View>
                  </If>
                  <Action
                    id="image-zoom-out"
                    label="-"
                    accessibilityLabel={t("extra.zoomOut")}
                    tooltip={t("extra.zoomOut")}
                    disabled={zoom() <= 0.5}
                    action={() => updateZoom(zoom() - 0.25)}
                  />
                  <Text style={{ fontSize: 12, color: c().muted }}>
                    {Math.round(zoom() * 100)}%
                  </Text>
                  <Action
                    id="image-zoom-in"
                    label="+"
                    accessibilityLabel={t("extra.zoomIn")}
                    tooltip={t("extra.zoomIn")}
                    disabled={zoom() >= 2.5}
                    action={() => updateZoom(zoom() + 0.25)}
                  />
                  <Action
                    id="image-copy"
                    disabled={!lightbox()}
                    label={t(imageCopied() ? "extra.imageCopied" : "extra.copyImage")}
                    action={() => void copyCurrentImage()}
                  />
                  <If when={currentImage().downloadUrl !== null}>
                    <Action
                      id="image-save"
                      primary
                      disabled={saving()}
                      label={saving() ? t("file.downloading") : t("extra.saveAs")}
                      action={() => void downloadImage(currentImage())}
                    />
                  </If>
                </View>
                <View style={{ alignSelf: "flex-start", flexShrink: 0, paddingTop: 2 }}>
                  <Tool
                    id="image-lightbox-close"
                    label={t("image.close")}
                    icon="close"
                    tooltipPlacement="bottom"
                    action={closeLightbox}
                  />
                </View>
              </View>
              <View
                testID="image-lightbox-stage"
                {...pan.panHandlers}
                style={{
                  flex: 1,
                  minHeight: 0,
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 14,
                  overflow: "hidden",
                  cursor: imagePanCursor(zoom(), dragging()),
                }}
              >
                <If
                  when={lightbox()}
                  else={
                    <Text style={{ fontSize: 13, color: c().muted }}>
                      {saveError() ? noticeText(saveError()) : t("room.loading")}
                    </Text>
                  }
                >
                  <Image
                    testID="image-lightbox-preview"
                    src={lightbox()}
                    onLayout={({ bounds }) => {
                      stageSize = { width: bounds.size.width, height: bounds.size.height };
                      if (zoom() > 1) {
                        const bound = clampPan(panX(), panY());
                        panX.set(bound.x);
                        panY.set(bound.y);
                      }
                    }}
                    style={{
                      width: "100%",
                      height: "100%",
                      translate: [panX(), panY()],
                      scale: zoom(),
                      objectFit: "contain",
                      cursor: imagePanCursor(zoom(), dragging()),
                      ...(dragging() ? {} : springTransform()),
                    }}
                  />
                </If>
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
                    {saveError()
                      ? noticeText(saveError())
                      : t("file.saved", { path: savedPath() })}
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
          );
        }}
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
  let downloadInFlight = false;
  let timer: number | undefined;
  let alive = true;
  cleanup(() => {
    alive = false;
    abort?.abort();
    clearTimeout(timer);
  });
  const canDownload = () => !!imageURL(p.w.client.base, p.file.url);
  const canPreview = () => canDownload() && isPreviewableDocument(p.file);
  const isMedia = () =>
    canDownload() && (isAudioAttachment(p.file) || isVideoAttachment(p.file));

  async function download() {
    if (downloadInFlight || !canDownload()) {
      return;
    }
    downloadInFlight = true;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    if (alive) {
      downloading.set(true);
      saved.set("");
      error.set(null);
    }
    const name = p.file.title || "attachment";
    try {
      const source = p.file.url;
      const path = await downloadToFile(
        {
          name,
          workspace: p.w.client.base,
          account: p.w.key,
          size: p.file.size,
          mime: p.file.type,
          cancel: () => controller.abort(),
          retry: () => void download(),
        },
        controller.signal,
        (progress, path) =>
          p.w.client.saveFile(source, path, controller.signal, progress, p.file.size),
      );
      if (path && alive && abort === controller) {
        saved.set(path);
      }
    } catch (e) {
      const err = reason(e);
      if (alive && abort === controller && !controller.signal.aborted) {
        error.set(err);
      }
    } finally {
      if (abort === controller) {
        downloadInFlight = false;
      }
      if (alive && abort === controller) {
        downloading.set(false);
      }
    }
  }

  async function copyPath() {
    if (!saved() || (await Clipboard.writeText(saved())) === "failed" || !alive) {
      return;
    }
    copied.set(true);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (alive) {
        copied.set(false);
      }
    }, 1200);
  }

  function openSaved(path: string, reveal: boolean) {
    error.set(null);
    void (reveal ? revealPath(path) : openPath(path)).catch((e: unknown) => {
      if (alive) {
        error.set(reason(e));
      }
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
        <If when={canPreview()}>
          <Action
            id="file-preview-doc"
            label={t("doc.preview")}
            action={() => openDocument(p.w, p.file)}
          />
        </If>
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
          <View
            style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
          >
            <Action
              id="file-open"
              label={t("file.open")}
              action={() => openSaved(saved(), false)}
            />
            <Action
              id="file-reveal"
              label={t("file.reveal")}
              action={() => openSaved(saved(), true)}
            />
            <Action
              id="file-copy-path"
              label={t(copied() ? "message.copied" : "export.copy")}
              action={() => void copyPath()}
            />
          </View>
        </View>
      </If>
      <If when={isMedia()}>
        <MediaAttachment w={p.w} file={p.file} />
      </If>
    </View>
  );
}

export function SealedAttachment(p: { w: Workspace; rid: string; file: SealedFile }) {
  const busy = signal(false);
  const saved = signal(false);
  const error = signal<Notice | null>(null);
  const preview = signal("");
  const allowed = () => p.w.canOpenSealed(p.rid, p.file);
  let request: AbortController | undefined;
  function clear() {
    request?.abort();
    preview.set("");
    saved.set(false);
    busy.set(false);
    error.set(null);
  }
  let previous: SealedFile | undefined;
  effect(() => {
    if (!allowed() || previous !== p.file) {
      clear();
    }
    previous = p.file;
  });
  cleanup(clear);
  async function show(download: boolean) {
    if (!allowed() || busy()) {
      return;
    }
    if (!download && preview()) {
      clear();
      return;
    }
    const file = p.file;
    const rid = p.rid;
    if (!download && isPreviewableDocument(file)) {
      openDocument(p.w, file);
      return;
    }
    const type = imageType(file.type);
    if (!download && !type) {
      return;
    }
    const controller = new AbortController();
    request = controller;
    const valid = () => !controller.signal.aborted && allowed() && p.file === file;
    busy.set(true);
    error.set(null);
    saved.set(false);
    let plain: Uint8Array | undefined;
    const load = async () => {
      plain = await p.w.downloadSealed(rid, file, controller.signal);
      if (!valid()) {
        throw new Error();
      }
      return plain;
    };
    try {
      if (download) {
        const path = await saveAttachment(file.title, load, controller.signal);
        if (valid() && path) {
          saved.set(true);
        }
      } else {
        const bytes = await load();
        if (valid()) {
          preview.set("data:" + type + ";base64," + Buffer.from(bytes).toString("base64"));
        }
      }
    } catch (e) {
      if (valid()) {
        error.set(reason(e));
      }
    } finally {
      plain?.fill(0);
      if (request === controller) {
        busy.set(false);
      }
    }
  }
  return (
    <If when={allowed()}>
      <View
        testID={"sealed-" + p.file.fileId}
        style={{
          gap: 6,
          maxWidth: 460,
          padding: 8,
          backgroundColor: c().panel,
          borderRadius: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Icon name="lock" size={15} color={c().muted} />
          <Text style={{ color: c().ink, fontSize: 13, numberOfLines: 1 }}>
            {p.file.title + " · " + formatBytes(p.file.size)}
          </Text>
          <If when={imageType(p.file.type) || isPreviewableDocument(p.file)}>
            <Action
              id={"sealed-preview-" + p.file.fileId}
              label={t(preview() ? "window.close" : "doc.preview")}
              disabled={busy()}
              action={() => void show(false)}
            />
          </If>
          <Action
            id={"sealed-save-" + p.file.fileId}
            label={t(busy() ? "file.downloading" : "extra.saveAs")}
            disabled={busy()}
            action={() => void show(true)}
          />
        </View>
        <If when={p.file.description}>
          <Text style={{ color: c().muted, fontSize: 12 }}>{p.file.description}</Text>
        </If>
        <If when={preview()}>
          <Image
            src={preview()}
            style={{ height: 240, objectFit: "contain" }}
            onError={() => {
              preview.set("");
              error.set({ key: "error.fileRead" });
            }}
          />
        </If>
        <If when={error()}>
          <Text style={{ color: c().accent, fontSize: 12 }}>{noticeText(error())}</Text>
        </If>
        <If when={saved()}>
          <Text style={{ color: c().muted, fontSize: 12 }}>{t("export.saved")}</Text>
        </If>
      </View>
    </If>
  );
}
