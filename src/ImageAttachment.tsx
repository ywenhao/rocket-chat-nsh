import {
  cleanup,
  Clipboard,
  computed,
  Image,
  inputModality,
  Overlay,
  PanResponder,
  pixelRatio,
  signal,
  Text,
  View,
  windowSize,
  type PixelSize,
  type ViewRef,
} from "nsh";
import { openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import { titleBarHeight } from "./desktop";
import { downloadToFile } from "./downloads";
import { formatBytes, imageURL, maxAttachmentBytes, type AttachmentImage } from "./images";
import { noticeText, type Notice } from "./language";
import {
  dialogMotion,
  pressTransition,
  ShimmerBox,
  springTransform,
  transformTransition,
} from "./motion";
import { useDismiss } from "./overlay";
import { reason, type Client, type Message } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tip, Tool } from "./ui";
import type { Workspace } from "./workspace";

export { FileAttachment, FileIcon, SealedAttachment } from "./FileAttachment";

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

const IMAGE_CACHE_MAX_BYTES = 12 * 1024 * 1024;
const IMAGE_CACHE_MAX_ITEM = 4 * 1024 * 1024;

type ClientImageCache = {
  entries: Map<string, string>;
  bytes: number;
};

const clientImageCaches = new WeakMap<Client, ClientImageCache>();

function getClientImageCache(client: Client): ClientImageCache {
  let cache = clientImageCaches.get(client);

  if (!cache) {
    cache = { entries: new Map(), bytes: 0 };
    clientImageCaches.set(client, cache);
  }

  return cache;
}

function readCachedImage(client: Client, url: string) {
  const cache = clientImageCaches.get(client);
  const hit = cache?.entries.get(url);

  if (hit && cache) {
    cache.entries.delete(url);
    cache.entries.set(url, hit);
  }

  return hit;
}

function dropInvalidImage(client: Client, url: string, data: string) {
  const cache = clientImageCaches.get(client);
  if (cache?.entries.get(url) === data) {
    cache.entries.delete(url);
    cache.bytes -= data.length;
  }
}

function evictImageCacheTo(cache: ClientImageCache, maxBytes: number) {
  while (cache.entries.size > 0 && cache.bytes > maxBytes) {
    const oldest = cache.entries.entries().next().value;
    if (!oldest) {
      break;
    }

    cache.entries.delete(oldest[0]);
    cache.bytes -= oldest[1].length;
  }
}

function storeCachedImage(client: Client, url: string, data: string) {
  if (data.length > IMAGE_CACHE_MAX_ITEM) {
    return;
  }

  const cache = getClientImageCache(client);
  const prev = cache.entries.get(url);

  if (prev !== undefined) {
    cache.bytes -= prev.length;
    cache.entries.delete(url);
  }

  evictImageCacheTo(cache, Math.max(0, IMAGE_CACHE_MAX_BYTES - data.length));
  cache.entries.set(url, data);
  cache.bytes += data.length;
}

export function trimImageCache(client: Client, maxBytes: number) {
  const cache = clientImageCaches.get(client);
  if (!cache) {
    return;
  }

  if (maxBytes <= 0) {
    cache.entries.clear();
    cache.bytes = 0;
    return;
  }

  evictImageCacheTo(cache, maxBytes);
}

export function clearImageCache(client: Client) {
  trimImageCache(client, 0);
}

// Rocket.Chat can replace image_url and image_dimensions with a thumbnail.
// title_link still points at the upload. Compare the validated routes so an
// absolute URL and a workspace-relative path for the same file share one load.
function imageFileSource(base: string, image: AttachmentImage) {
  const original = typeof image.downloadUrl === "string" && imageURL(base, image.downloadUrl);
  return original && original !== imageURL(base, image.url) ? original : image.url;
}

// Per-client bounded LRU avoids repeated downloads/base64 decoding while scrolling
// or stepping through the lightbox, while capping RAM strictly per workspace.
function ImageRequest(p: {
  image: AttachmentImage;
  client: Client;
  retry: () => void;
  preview: (src: string) => void;
}) {
  const client = p.client;
  const url = p.image.url;
  const cached = readCachedImage(client, url);
  const abort = new AbortController();
  const src = signal(cached ?? "");
  const state = signal<"loading" | "ready" | "failed">(cached ? "ready" : "loading");

  cleanup(() => abort.abort());
  const fail = () => {
    if (!abort.signal.aborted) {
      dropInvalidImage(client, url, src());
      state.set("failed");
    }
  };

  if (!cached) {
    void client
      .image(url, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) {
          storeCachedImage(client, url, data);
          src.set(data);
        }
      })
      .catch(fail);
  }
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

// Layout uses points, but image pixels and the screen's scale determine 1:1.
// Attachment dimensions describe the thumbnail, so use the decoded file size.
export function previewLimits(size: PixelSize | undefined, ratio: number) {
  if (!size || size.width <= 0 || size.height <= 0) {
    return {};
  }

  return { maxWidth: size.width / ratio, maxHeight: size.height / ratio };
}

export function ImageAttachment(p: {
  w: Workspace;
  image: AttachmentImage;
  gallery?: () => readonly Message[];
}) {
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
  const sourceSize = signal<PixelSize>();
  const thumbnailOnly = signal(false);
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
  let previewAbort: AbortController | undefined;

  function clampPan(x: number, y: number, z = zoom()) {
    const w = stageSize.width > 0 ? stageSize.width : Math.max(0, windowSize().width - 28);
    const h =
      stageSize.height > 0
        ? stageSize.height
        : Math.max(0, windowSize().height - titleBarHeight - 76);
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

  const collectGallery = () => {
    const all: AttachmentImage[] = [];
    const base = p.w.client.base;
    const source = p.gallery ? p.gallery() : p.w.items();

    for (const m of source) {
      for (const img of m.images ?? []) {
        if (imageURL(base, img.url)) {
          all.push(img);
        }
      }
    }

    return all;
  };

  const gallery = computed(() => (lightboxUrl() ? collectGallery() : []));
  const activeIndex = signal(-1);
  const lightboxIndex = computed(() => {
    const url = lightboxUrl();
    if (!url) {
      return -1;
    }

    const all = gallery();
    const idx = activeIndex();
    if (idx >= 0 && idx < all.length && all[idx].url === url) {
      return idx;
    }

    return all.findIndex((i) => i.url === url);
  });

  const currentImage = computed(() => {
    const all = gallery();
    const idx = lightboxIndex();

    return (idx >= 0 ? all[idx] : undefined) ?? p.image;
  });

  const closeLightbox = () => {
    previewAbort?.abort();
    sourceSize.set(undefined);
    resetView();
    activeIndex.set(-1);
    lightbox.set("");
    lightboxUrl.set("");
  };

  useDismiss(() => !!lightboxUrl(), closeLightbox, 25);
  const openLightbox = (src: string) => {
    const all = collectGallery();
    const exact = all.indexOf(p.image);
    const index = exact >= 0 ? exact : all.findIndex((i) => i.url === p.image.url);
    showLightbox(p.image, index, src);
  };

  let saveAbort: AbortController | undefined;
  let alive = true;

  cleanup(() => {
    alive = false;
    clearTimeout(copyTimer);
    previewAbort?.abort();
  });

  const auto = computed(
    () => p.w.me.preferences?.autoImageLoad ?? p.w.policy().autoImageLoad ?? true,
  );

  const load = () => attempt.update((v) => v + 1);

  function stepLightbox(delta: -1 | 1) {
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

    showLightbox(target, nextIdx);
  }

  function showLightbox(target: AttachmentImage, index: number, inline?: string) {
    activeIndex.set(index);
    lightboxUrl.set(target.url);
    lightboxTitle.set(target.title || t("message.attachment"));
    resetView();
    savedPath.set("");
    saveError.set(null);
    imageCopied.set(false);
    void loadPreview(target, inline);
  }

  async function loadPreview(target: AttachmentImage, inline?: string, fallback = false) {
    previewAbort?.abort();
    const client = p.w.client;
    const original = imageFileSource(client.base, target);
    const tooLarge = original !== target.url && (target.size ?? 0) > maxAttachmentBytes;
    const source = fallback || tooLarge ? target.url : original;
    const cached = source === target.url && inline ? inline : readCachedImage(client, source);
    thumbnailOnly.set(source !== original);
    if (cached !== lightbox()) {
      sourceSize.set(undefined);
    }

    lightbox.set(cached ?? "");
    if (cached) {
      return;
    }

    const controller = new AbortController();
    previewAbort = controller;
    try {
      const data = await client.image(source, controller.signal);
      if (!controller.signal.aborted) {
        storeCachedImage(client, source, data);
        lightbox.set(data);
      }
    } catch (e) {
      if (controller.signal.aborted) {
        return;
      }

      if (source !== target.url) {
        void loadPreview(target, inline, true);
      } else {
        saveError.set(reason(e));
      }
    }
  }

  function previewFailed() {
    const target = currentImage();
    const client = p.w.client;
    const source = thumbnailOnly() ? target.url : imageFileSource(client.base, target);
    dropInvalidImage(client, source, lightbox());
    if (source !== target.url) {
      void loadPreview(target, undefined, true);
    } else {
      lightbox.set("");
      saveError.set({ key: "error.fileRead" });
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

    const imageSnap: AttachmentImage = { ...image };
    const client = p.w.client;
    const account = p.w.key;
    const controller = new AbortController();
    saveAbort = controller;

    if (alive) {
      saving.set(true);
      savedPath.set("");
      saveError.set(null);
    }

    const name = imageSnap.title || "image.png";
    const source = imageFileSource(client.base, imageSnap);
    try {
      const path = await downloadToFile(
        {
          name,
          workspace: client.base,
          account,
          size: imageSnap.size,
          cancel: () => controller.abort(),
          retry: () => void downloadImage(imageSnap),
        },

        controller.signal,
        (progress, path) =>
          client.saveFile(source, path, controller.signal, progress, imageSnap.size),
      );

      if (path && alive && lightboxUrl() === imageSnap.url) {
        savedPath.set(path);
      }
    } catch (e) {
      const err = reason(e);

      if (alive && !controller.signal.aborted) {
        if (lightboxUrl() === imageSnap.url) {
          saveError.set(err);
        } else {
          p.w.error.set(err);
        }
      }
    } finally {
      if (saveAbort === controller) {
        saveAbort = undefined;
      }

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
          let viewer: ViewRef;

          // A Dialog intercepts window controls even outside its visible bounds.
          // Keep the real tab strip clickable and keyboard focus out of the chat.
          return (
            <Overlay
              testID="image-lightbox"
              role="dialog"
              accessibilityLabel={lightboxTitle() || p.image.title || t("message.attachment")}
              onCancel={closeLightbox}
              focusable
              ref={(node) => {
                viewer = node;
                queueMicrotask(() => node.focus());
              }}
              onFocusOut={() => {
                if (lightboxUrl() && inputModality() === "keyboard") {
                  viewer.focus();
                }
              }}
              focusVisibleStyle={{
                outlineWidth: 2,
                outlineColor: c().accent,
                outlineOffset: -2,
              }}
              style={{
                top: titleBarHeight,
                right: 0,
                bottom: 0,
                left: 0,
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
                      action={() => stepLightbox(-1)}
                    />

                    <Action
                      id="image-next"
                      label="›"
                      accessibilityLabel={t("extra.nextImage")}
                      tooltip={t("extra.nextImage")}
                      action={() => stepLightbox(1)}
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
                      {saveError() ? noticeText(saveError()) : t("image.loading")}
                    </Text>
                  }
                >
                  <Image
                    testID="image-lightbox-preview"
                    src={lightbox()}
                    onLoad={({ size }) => sourceSize.set(size)}
                    onError={previewFailed}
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
                      ...previewLimits(sourceSize(), pixelRatio()),
                      translate: [panX(), panY()],
                      scale: zoom(),
                      objectFit: "scale-down",
                      cursor: imagePanCursor(zoom(), dragging()),
                      ...(dragging() ? {} : springTransform()),
                    }}
                  />
                </If>
              </View>

              <If when={savedPath() || saveError() || (thumbnailOnly() && lightbox())}>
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
                      : savedPath()
                        ? t("file.saved", { path: savedPath() })
                        : t("image.thumbnailOnly")}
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
            </Overlay>
          );
        }}
      </If>
    </View>
  );
}
