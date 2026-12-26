import { cleanup, Clipboard, computed, effect, Image, signal, Text, View } from "nsh";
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
} from "./images";
import { noticeText, type Notice } from "./language";
import {
  isAudioAttachment,
  isPreviewableDocument,
  isVideoAttachment,
  MediaAttachment,
} from "./MediaAttachment";
import { reason } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon, Tool } from "./ui";
import type { Workspace } from "./workspace";

export function FileIcon(p: { file: File }) {
  const src = signal("");
  const currentFile = computed(() => p.file);

  effect(() => {
    const file = currentFile();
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
    clearTimeout(timer);
  });

  const canDownload = computed(() => !!imageURL(p.w.client.base, p.file.url));
  const canPreview = computed(() => canDownload() && isPreviewableDocument(p.file));
  const isMedia = computed(
    () => canDownload() && (isAudioAttachment(p.file) || isVideoAttachment(p.file)),
  );

  async function download(snapshot?: AttachmentFile) {
    if (downloadInFlight || (!snapshot && !canDownload())) {
      return;
    }

    const fileSnap: AttachmentFile = snapshot ?? { ...p.file };
    const client = p.w.client;
    const account = p.w.key;
    downloadInFlight = true;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;

    if (alive) {
      downloading.set(true);
      saved.set("");
      error.set(null);
    }

    const name = fileSnap.title || "attachment";

    try {
      const source = fileSnap.url;
      const path = await downloadToFile(
        {
          name,
          workspace: client.base,
          account,
          size: fileSnap.size,
          mime: fileSnap.type,
          cancel: () => controller.abort(),
          retry: () => void download(fileSnap),
        },

        controller.signal,
        (progress, path) =>
          client.saveFile(source, path, controller.signal, progress, fileSnap.size),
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
          const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          preview.set("data:" + type + ";base64," + buf.toString("base64"));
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
