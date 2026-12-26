import { mkdir, readdir, unlink, writeFile } from "fs/promises";
import process from "process";
import { logEvent } from "./logger";
import { AudioPlayer, cleanup, signal, Text, Video, View } from "nsh";
import { t } from "nsh/i18n";
import { formatBytes, imageURL, type AttachmentFile } from "./images";
import { noticeText, type Notice } from "./language";
import { reason } from "./protocol";
import { palette as c } from "./theme";
import { Action, Icon } from "./ui";
import type { Workspace } from "./workspace";

const audioExt = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;
const videoExt = /\.(mp4|webm|mov|m4v|ogv)$/i;
const textDocExt =
  /\.(md|markdown|txt|json|csv|log|yaml|yml|xml|ts|tsx|js|jsx|py|go|rs|sh|css|html)$/i;

export function isAudioAttachment(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  return mime.startsWith("audio/") || audioExt.test(file.title);
}

export function isVideoAttachment(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  return mime.startsWith("video/") || videoExt.test(file.title);
}

export function isPdf(file: Pick<AttachmentFile, "title" | "type">) {
  return (
    file.type?.split(";")[0].trim().toLowerCase() === "application/pdf" ||
    /\.pdf$/i.test(file.title)
  );
}

export function isPreviewableDocument(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();

  return (
    isPdf(file) ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    textDocExt.test(file.title)
  );
}

export function isMarkdownFile(title: string, mime?: string): boolean {
  return /\.(md|markdown)$/i.test(title) || (mime ?? "").toLowerCase().includes("markdown");
}

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) {
    return "0:00";
  }

  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

const activeMedia = new Set<() => void>();

// Keep authenticated playback copies private with opaque names across all desktop
// platforms, avoiding synchronous full-file Base64 encoding of large video/audio files.
const playbackRoot = process.dataDir
  ? (process.cacheDir ?? process.dataDir) + "/playback"
  : null;

function localPathToFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const prefix = normalized.startsWith("/") ? "file://" : "file:///";
  return (
    prefix +
    normalized
      .split("/")
      .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
      .join("/")
  );
}
const pendingFiles = new Set<Promise<unknown>>();

function trackFile<T>(task: Promise<T>) {
  pendingFiles.add(task);
  return task.finally(() => pendingFiles.delete(task));
}

async function removePlayback(path: string) {
  try {
    await unlink(path);
  } catch (e) {
    if ((e as { code?: string })?.code !== "ENOENT") {
      logEvent("warn", "files", "Could not remove temporary media");
    }
  }
}

let cleanupStarted: Promise<void> | undefined;

export function cleanPlaybackFiles() {
  if (!playbackRoot) {
    return;
  }

  cleanupStarted ??= readdir(playbackRoot)
    .then(async (names) => {
      for (const name of names) {
        if (/^rc-[a-f0-9-]{36}\.media$/.test(name)) {
          await removePlayback(playbackRoot + "/" + name);
        }
      }
    })
    .catch(() => {});
  return cleanupStarted;
}

export async function stopMedia() {
  for (const release of activeMedia) {
    release();
  }

  while (pendingFiles.size) {
    await Promise.allSettled(pendingFiles);
  }
}

export function MediaAttachment(p: { w: Workspace; file: AttachmentFile }) {
  const isAudio = isAudioAttachment(p.file);
  const isVideo = isVideoAttachment(p.file);
  const loading = signal(false);
  const playing = signal(false);
  const position = signal(0);
  const duration = signal(0);
  const dataUrl = signal("");
  const error = signal<Notice | null>(null);
  let tempPath = "";
  let player: AudioPlayer | null = null;
  let startingAudio = false;
  let abort: AbortController | undefined;
  let alive = true;

  function disposePlayer() {
    if (player) {
      try {
        player.dispose();
      } catch {
        // ignore dispose errors
      }

      player = null;
    }

    playing.set(false);
  }

  function clearSource() {
    dataUrl.set("");

    if (tempPath) {
      void trackFile(removePlayback(tempPath));
      tempPath = "";
    }
  }

  function release() {
    if (!alive) {
      return;
    }

    alive = false;
    activeMedia.delete(release);
    abort?.abort();
    disposePlayer();
    clearSource();
  }

  cleanup(release);

  async function ensureMediaSrc(): Promise<string> {
    if (!alive) {
      throw new Error("Closed");
    }

    activeMedia.add(release);
    if (dataUrl()) {
      return dataUrl();
    }

    const url = imageURL(p.w.client.base, p.file.url);
    if (!url) {
      throw new Error("Untrusted media URL");
    }

    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    loading.set(true);
    error.set(null);
    const room = p.w.room();
    const canStage = () =>
      alive &&
      !controller.signal.aborted &&
      room?.encrypted === false &&
      p.w.room()?.id === room.id &&
      p.w.room()?.encrypted === false;
    try {
      const bytes = await p.w.client.downloadFile(p.file.url, controller.signal);
      if (!alive || controller.signal.aborted) {
        throw new Error("Closed");
      }

      if (playbackRoot && canStage()) {
        const path = playbackRoot + "/rc-" + crypto.randomUUID() + ".media";
        return await trackFile(
          (async () => {
            await cleanPlaybackFiles();
            await mkdir(playbackRoot, { recursive: true, mode: 0o700 });

            try {
              if (!canStage()) {
                throw new Error("Closed");
              }

              await writeFile(path, bytes);
              if (!canStage()) {
                throw new Error("Closed");
              }

              tempPath = path;
              const src = localPathToFileUrl(path);
              dataUrl.set(src);
              return src;
            } catch (e) {
              await removePlayback(path);
              throw e;
            }
          })(),
        );
      }

      const mime = p.file.type || (isAudio ? "audio/mpeg" : "video/mp4");
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const encoded = `data:${mime};base64,${buf.toString("base64")}`;
      if (alive && abort === controller) {
        dataUrl.set(encoded);
      }

      return encoded;
    } catch (e) {
      if (alive && !controller.signal.aborted) {
        error.set(reason(e));
      }

      throw e;
    } finally {
      if (alive && abort === controller) {
        loading.set(false);
      }
    }
  }

  async function toggleAudio() {
    if (!alive || loading() || startingAudio) {
      return;
    }

    if (player && playing()) {
      player.pause();
      playing.set(false);
      return;
    }

    if (player) {
      error.set(null);
      startingAudio = true;

      try {
        await player.play();
        if (alive) {
          playing.set(true);
        }
      } catch (e) {
        disposePlayer();
        if (alive) {
          error.set(reason(e));
        }
      } finally {
        startingAudio = false;
      }

      return;
    }

    error.set(null);
    startingAudio = true;

    try {
      const src = await ensureMediaSrc();
      if (!alive) {
        return;
      }

      disposePlayer();
      const instance = new AudioPlayer(src);
      player = instance;
      instance.on("load", (info) => {
        if (alive && player === instance) {
          duration.set(info.duration);
        }
      });

      instance.on("progress", (prog) => {
        if (alive && player === instance) {
          const sec = Math.floor(prog.currentTime);
          if (sec !== position()) {
            position.set(sec);
          }
        }
      });

      instance.on("end", () => {
        if (alive && player === instance) {
          playing.set(false);
          position.set(0);
        }
      });

      instance.on("error", () => {
        if (alive && player === instance) {
          disposePlayer();
          playing.set(false);
          error.set({ key: "error.generic" });
        }
      });

      await instance.play();
      if (alive && player === instance) {
        playing.set(true);
      }
    } catch (e) {
      disposePlayer();
      clearSource();
      if (alive) {
        error.set(reason(e));
      }
    } finally {
      startingAudio = false;
    }
  }

  if (!isAudio && !isVideo) {
    return null;
  }

  return (
    <View
      testID={isAudio ? "audio-attachment" : "video-attachment"}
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
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={isAudio ? "smile" : "image"} size={16} color={c().accent} />

        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 13, fontWeight: 600, color: c().ink, numberOfLines: 1 }}>
            {p.file.title}
          </Text>

          <Text style={{ fontSize: 11, color: c().muted }}>
            {[formatBytes(p.file.size), p.file.type].filter(Boolean).join(" · ")}
          </Text>
        </View>

        <If when={isAudio}>
          <Action
            id="audio-toggle"
            primary={playing()}
            disabled={loading()}
            label={
              loading() ? t("file.downloading") : playing() ? t("media.pause") : t("media.play")
            }
            action={() => void toggleAudio()}
          />
        </If>

        <If when={isVideo && !dataUrl()}>
          <Action
            id="video-load"
            disabled={loading()}
            label={loading() ? t("file.downloading") : t("media.loadVideo")}
            action={() => void ensureMediaSrc().catch(() => {})}
          />
        </If>
      </View>

      <If when={isAudio && (duration() > 0 || position() > 0)}>
        <Text style={{ fontSize: 11, color: c().muted }}>
          {formatSeconds(position())} / {formatSeconds(duration())}
        </Text>
      </If>

      <If when={isVideo && dataUrl()}>
        <Video
          src={dataUrl()}
          controls
          style={{
            width: 360,
            maxWidth: "100%",
            height: 210,
            borderRadius: 6,
            backgroundColor: "#000000",
          }}
        />
      </If>

      <If when={error()}>
        <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
      </If>
    </View>
  );
}
