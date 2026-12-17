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
const textDocExt = /\.(md|markdown|txt|json|csv|log|yaml|yml|xml|ts|tsx|js|jsx|py|go|rs|sh|css|html)$/i;

export function isAudioAttachment(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  return mime.startsWith("audio/") || audioExt.test(file.title);
}

export function isVideoAttachment(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  return mime.startsWith("video/") || videoExt.test(file.title);
}

export function isPreviewableDocument(file: Pick<AttachmentFile, "title" | "type">): boolean {
  const mime = (file.type ?? "").toLowerCase();
  return (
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
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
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
  let player: AudioPlayer | null = null;
  let startingAudio = false;
  let abort: AbortController | undefined;
  let alive = true;

  function disposePlayer() {
    if (player) {
      try {
        player.pause();
        player.dispose();
      } catch {
        // ignore dispose errors
      }
      player = null;
    }
    playing.set(false);
  }

  cleanup(() => {
    alive = false;
    abort?.abort();
    disposePlayer();
  });

  async function ensureMediaSrc(): Promise<string> {
    if (dataUrl()) return dataUrl();
    const url = imageURL(p.w.client.base, p.file.url);
    if (!url) throw new Error("Untrusted media URL");
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    loading.set(true);
    error.set(null);
    try {
      const bytes = await p.w.client.downloadFile(p.file.url, controller.signal);
      const mime = p.file.type || (isAudio ? "audio/mpeg" : "video/mp4");
      const encoded = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      if (alive && abort === controller) dataUrl.set(encoded);
      return encoded;
    } catch (e) {
      if (alive && !controller.signal.aborted) error.set(reason(e));
      throw e;
    } finally {
      if (alive && abort === controller) loading.set(false);
    }
  }

  async function toggleAudio() {
    if (loading() || startingAudio) return;
    if (player && playing()) {
      player.pause();
      playing.set(false);
      return;
    }
    if (player) {
      startingAudio = true;
      try {
        await player.play();
        if (alive) playing.set(true);
      } catch (e) {
        disposePlayer();
        if (alive) error.set(reason(e));
      } finally {
        startingAudio = false;
      }
      return;
    }
    startingAudio = true;
    try {
      const src = await ensureMediaSrc();
      if (!alive) return;
      disposePlayer();
      const instance = new AudioPlayer(src);
      player = instance;
      instance.on("load", (info) => {
        if (alive && player === instance) duration.set(info.duration);
      });
      instance.on("progress", (prog) => {
        if (alive && player === instance) position.set(prog.currentTime);
      });
      instance.on("end", () => {
        if (alive && player === instance) {
          playing.set(false);
          position.set(0);
        }
      });
      instance.on("error", () => {
        if (alive && player === instance) {
          playing.set(false);
          error.set({ key: "error.generic" });
        }
      });
      await instance.play();
      if (alive && player === instance) playing.set(true);
    } catch (e) {
      if (player) {
        disposePlayer();
        if (alive) error.set(reason(e));
      }
    } finally {
      startingAudio = false;
    }
  }

  if (!isAudio && !isVideo) return null;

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
            label={loading() ? t("file.downloading") : playing() ? t("media.pause") : t("media.play")}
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
          style={{ width: 360, maxWidth: "100%", height: 210, borderRadius: 6, backgroundColor: "#000000" }}
        />
      </If>
      <If when={error()}>
        <Text style={{ fontSize: 12, color: c().accent }}>{noticeText(error())}</Text>
      </If>
    </View>
  );
}
