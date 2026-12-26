import { Image, cleanup, effect, openUrl, Scroll, signal, Text, View, windowSize } from "nsh";
import { TextView } from "nsh/base";
import { Window, currentWindow, openPath, revealPath } from "nsh/desktop";
import { t } from "nsh/i18n";
import type { SealedFile } from "./e2e";
import { saveAttachment } from "./export";
import { isPdf, isMarkdownFile } from "./MediaAttachment";
import { type AttachmentFile } from "./images";
import { noticeText, type Notice } from "./language";
import { Spinner } from "./motion";
import { createPdfSession, renderPdf, type PdfPage, type PdfSession } from "./pdfPreview";
import { documentLimit } from "./preferences";
import { reason } from "./protocol";
import { webLink } from "./richText";
import { palette as c } from "./theme";
import { Action, dismissTip, Tool } from "./ui";
import type { Workspace } from "./workspace";

const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

interface DocumentRequest {
  workspace: Workspace;
  room: string;
  file: AttachmentFile;
  sealed?: SealedFile;
  id: number;
}

const documentRequest = signal<DocumentRequest | null>(null);
let nextDocument = 0;

function documentAccess({ workspace, room, sealed }: DocumentRequest) {
  return sealed
    ? workspace.canOpenSealed(room, sealed)
    : workspace.rooms().some((r) => r.id === room && !r.encrypted);
}

export function openDocument(workspace: Workspace, file: AttachmentFile | SealedFile) {
  const sealed = "fileId" in file ? file : undefined;
  documentRequest.set({
    workspace,
    room: workspace.selected(),
    file: { ...file },
    sealed,
    id: ++nextDocument,
  });

  const viewer = Window.get("document");

  if (viewer) {
    viewer.show();
    viewer.focus();
  }
}

export function closeDocument() {
  documentRequest.set(null);
}

export function DocumentWindow(p: { workspaces: Workspace[]; onActivity?: () => void }) {
  effect(() => {
    const request = documentRequest();

    if (
      request &&
      (!p.workspaces.includes(request.workspace) ||
        request.workspace.status() === "expired" ||
        !documentAccess(request))
    ) {
      closeDocument();
    }
  });

  cleanup(closeDocument);

  return (
    <Window
      id="document"
      open={!!documentRequest()}
      title={documentRequest()?.file.title || t("message.attachment")}
      titleBar={{ style: "hidden", height: 48, controls: "app" }}
      defaultSize={{ width: 760, height: 600 }}
      minSize={{ width: 490, height: 320 }}
      restoreBounds
      closeOnPress
      closeOnEscape
      onOpenChange={({ open }) => {
        if (!open) {
          closeDocument();
        }
      }}
    >
      <Each of={documentRequest() ? [documentRequest()!] : []} key={(item) => String(item.id)}>
        {(item) => <DocumentContent request={item()} onActivity={p.onActivity} />}
      </Each>
    </Window>
  );
}

function DocumentContent(p: { request: DocumentRequest; onActivity?: () => void }) {
  const { file, workspace } = p.request;
  const title = file.title || t("message.attachment");
  const pdf = isPdf(file);
  const markdown = !pdf && isMarkdownFile(file.title, file.type);
  const source = signal(!markdown);
  const content = signal<string | null>(null);
  const clipped = signal(false);
  const fetching = signal(false);
  const saved = signal("");
  const error = signal<Notice | null>(null);
  const saving = signal(false);
  const controller = new AbortController();
  const win = currentWindow();
  const active = () => !controller.signal.aborted && documentRequest()?.id === p.request.id;
  let pdfBytes: Uint8Array | undefined;
  let pdfSession: PdfSession | undefined;
  const page = signal<PdfPage | null>(null);
  const pageCache = new Map<number, PdfPage>();
  const rendering = signal(false);
  const room = p.request.room;
  const sealed = p.request.sealed;
  const allowed = () => documentAccess(p.request);
  const maximum = documentLimit() * 1024 * 1024;

  cleanup(() => {
    controller.abort();
    if (sealed) {
      pdfBytes?.fill(0);
    }

    if (pdfSession) {
      void pdfSession.dispose();
      pdfSession = undefined;
    }

    pageCache.clear();
    pdfBytes = undefined;
    page.set(null);
    content.set(null);
  });

  async function turn(number: number) {
    if ((!pdfBytes && !pdfSession) || rendering() || !active() || !allowed()) {
      return;
    }

    const cached = pageCache.get(number);
    if (cached) {
      pageCache.delete(number);
      pageCache.set(number, cached);
      error.set(null);
      page.set(cached);
      return;
    }

    rendering.set(true);
    error.set(null);

    try {
      const next = pdfSession
        ? await pdfSession.renderPage(number, controller.signal)
        : await renderPdf(pdfBytes!, number, controller.signal, page()?.pages);
      if (active() && allowed()) {
        if (!sealed) {
          if (pageCache.size >= 4) {
            const oldest = pageCache.keys().next().value;
            if (oldest !== undefined) {
              pageCache.delete(oldest);
            }
          }

          pageCache.set(number, next);
        }

        page.set(next);
      }
    } catch (e) {
      if (active()) {
        error.set(reason(e));
      }
    } finally {
      if (active()) {
        rendering.set(false);
      }
    }
  }

  if (!allowed()) {
    error.set({ key: "error.forbidden" });
  } else if ((file.size ?? 0) > maximum) {
    error.set({ key: "error.previewLimit" });
  } else {
    fetching.set(true);
    void (
      sealed
        ? workspace.downloadSealed(room, sealed, controller.signal, maximum)
        : workspace.client.downloadFile(file.url, controller.signal, undefined, maximum)
    )
      .then((bytes) => {
        if (!active() || !allowed()) {
          if (sealed) {
            bytes.fill(0);
          }

          return;
        }

        if (pdf) {
          if (sealed) {
            pdfBytes = bytes;
          } else {
            pdfSession = createPdfSession(bytes);
          }

          void turn(1);
        } else {
          // Keep the native text layout bounded independently of the download limit.
          const limit = 512 * 1024;
          clipped.set(bytes.length > limit);
          content.set(
            new TextDecoder().decode(bytes.subarray(0, limit), { stream: clipped() }),
          );

          if (sealed) {
            bytes.fill(0);
          }
        }
      })
      .catch((e) => {
        if (active()) {
          error.set(reason(e));
        }
      })
      .finally(() => {
        if (active()) {
          fetching.set(false);
        }
      });
  }

  async function saveFile() {
    if (saving() || !active() || !allowed()) {
      return;
    }

    saving.set(true);
    let plaintext: Uint8Array | undefined;

    try {
      const result = await saveAttachment(
        title,
        (path) =>
          sealed
            ? workspace
                .downloadSealed(room, sealed, controller.signal)
                .then((bytes) => (plaintext = bytes))
            : workspace.client.saveFile(
                file.url,
                path,
                controller.signal,
                undefined,
                file.size,
              ),
        controller.signal,
      );

      if (active() && result) {
        saved.set(result.path);
        error.set(null);
      }
    } catch (e) {
      if (active()) {
        error.set(reason(e));
      }
    } finally {
      plaintext?.fill(0);
      if (active()) {
        saving.set(false);
      }
    }
  }

  return (
    <View
      testID="document-viewer"
      onWheel={() => {
        dismissTip();
        p.onActivity?.();
      }}
      onMouseMove={p.onActivity}
      onKeyDown={p.onActivity}
      style={{ flex: 1, backgroundColor: c().paper }}
    >
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: 48,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Text
          style={{ flex: 1, fontSize: 15, fontWeight: 700, color: c().ink, numberOfLines: 1 }}
        >
          {title + " · " + workspace.name}
        </Text>

        <View desktop={{ windowDrag: false }} style={row}>
          <If when={markdown && content() !== null}>
            <Action
              id="doc-toggle-source"
              label={t(source() ? "doc.rendered" : "doc.source")}
              action={() => source.set(!source())}
            />
          </If>

          <Action
            id="doc-save"
            primary
            disabled={saving() || !allowed()}
            label={t(saving() ? "file.downloading" : "extra.saveAs")}
            action={() => void saveFile()}
          />

          <Tool
            id="doc-minimize"
            icon="minimize"
            label={t("window.minimize")}
            action={() => win.minimize()}
          />

          <Tool
            id="doc-maximize"
            icon={win.state()?.mode === "maximized" ? "restore" : "maximize"}
            label={t(win.state()?.mode === "maximized" ? "window.restore" : "window.maximize")}
            action={() =>
              win.setMode(win.state()?.mode === "maximized" ? "normal" : "maximized")
            }
          />

          <Tool
            id="doc-close"
            icon="windowClose"
            label={t("window.close")}
            action={closeDocument}
          />
        </View>
      </View>

      <If when={page()}>
        {(current) => (
          <View style={{ ...row, padding: 6, justifyContent: "center" }}>
            <Tool
              id="pdf-prev"
              icon="left"
              label={t("doc.previous")}
              disabled={rendering() || current().page <= 1}
              action={() => void turn(current().page - 1)}
            />

            <Text testID="pdf-page" style={{ color: c().ink, fontSize: 13 }}>
              {current().page + " / " + current().pages}
            </Text>

            <Tool
              id="pdf-next"
              icon="right"
              label={t("doc.next")}
              disabled={rendering() || current().page >= current().pages}
              action={() => void turn(current().page + 1)}
            />
          </View>
        )}
      </If>

      <Scroll smoothWheel style={{ flex: 1 }} contentStyle={{ padding: 16 }}>
        <If when={page()}>
          {(current) => (
            <View style={{ gap: 8 }}>
              <Image
                testID="pdf-image"
                src={current().src}
                style={{
                  objectFit: "contain",
                  width: "100%",
                  height: Math.max(180, windowSize().height - 142),
                }}
              />

              <Each of={current().links}>
                {(url) => (
                  <View role="link" onPress={() => void openUrl(url()).catch(() => {})}>
                    <Text style={{ fontSize: 13, color: c().accent, numberOfLines: 1 }}>
                      {url()}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          )}
        </If>

        <If when={(rendering() || fetching()) && !error()}>
          <Spinner color={c().accent} trackColor={c().border} />
        </If>

        <If when={clipped()}>
          <Text style={{ fontSize: 13, color: c().muted, marginBottom: 8 }}>
            {t("doc.clipped")}
          </Text>
        </If>

        <If when={content() !== null}>
          <If
            when={!source() && markdown}
            else={
              <View selectable>
                <Text
                  testID="doc-raw"
                  style={{ fontSize: 13, lineHeight: 20, color: c().text }}
                >
                  {content() ?? ""}
                </Text>
              </View>
            }
          >
            <TextView
              markdown={content() ?? ""}
              selectable
              links="report"
              styles={{ root: { fontSize: 14, lineHeight: 22, color: c().text } }}
              onLinkPress={({ url }) => {
                const safe = webLink(url);
                if (safe) {
                  void openUrl(safe).catch(() => {});
                }
              }}
            />
          </If>
        </If>
      </Scroll>

      <If when={saved() || error()}>
        <View
          style={{
            ...row,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderTopColor: c().border,
            backgroundColor: c().panel,
          }}
        >
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              color: error() ? c().accent : c().text,
              numberOfLines: 1,
            }}
          >
            {error() ? noticeText(error()) : t("file.saved", { path: saved() })}
          </Text>

          <If when={saved()}>
            <Action
              label={t("file.open")}
              action={() => void openPath(saved()).catch(() => {})}
            />

            <Action
              label={t("file.reveal")}
              action={() => void revealPath(saved()).catch(() => {})}
            />
          </If>
        </View>
      </If>
    </View>
  );
}
