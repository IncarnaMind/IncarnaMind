/**
 * A Canvas's tab header (#4170): who wrote it, and its Check at the right, the file's control and
 * card (`ItemCheckButton`), of the version shown. Its first press reads the text the page shows now, its
 * scripts run, and the check is kept with that version. The card lists the results; a row scrolls
 * the page to its sentence and lights it a moment, and nothing stays drawn on the page.
 */
import type { Canvas, CanvasPageText } from "../../../../core/api";
import { files } from "../../core";
import { useCanvasCheck } from "../../fileCheck";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { ItemCheckButton } from "../../viewer/ItemCheckButton";
import { VersionChip } from "../versions/VersionChip";

/** How long the page has to answer with its text. */
const READ_MS = 5000;

/** The text a Canvas shown in this window shows now; null when it doesn't answer. */
export function readCanvasPage(host: string): Promise<CanvasPageText | null> {
  return new Promise((resolve) => {
    const done = (page: CanvasPageText | null) => {
      clearTimeout(timer);
      off();
      resolve(page);
    };
    const timer = setTimeout(() => done(null), READ_MS);
    const off = files.onCanvasFrame((news) => {
      if (news.host === host && news.kind === "text") {
        done({ lines: news.lines, charts: news.charts });
      }
    });
    files.askCanvas(host, { kind: "read" }).then(
      (asked) => {
        if (!asked) done(null);
      },
      (error: unknown) => {
        useAppStore.getState().reportError(error);
        done(null);
      },
    );
  });
}

export function CanvasCheckHeader({
  canvas,
  version,
  host,
  tabId,
}: {
  canvas: Canvas;
  version: number;
  /** The showing of the page drawn now; null while it isn't. */
  host: string | null;
  tabId?: string;
}) {
  const t = useT();
  const file = useCanvasCheck(canvas.id, version, canvas.folderId);
  const charts = file?.verification?.canvas?.charts ?? 0;
  const readPage = async () => {
    const page = host === null ? null : await readCanvasPage(host);
    if (page === null) useAppStore.getState().reportError(new Error(t("canvas.check.unread")));
    return page;
  };
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-rule px-4 py-1">
      <p data-testid="canvas-unchecked" className="min-w-0 flex-1 text-ui leading-5 text-ink-meta">
        {t(file ? "canvas.written" : "canvas.unchecked", { agent: canvas.agent })}
      </p>
      <span data-testid="canvas-check" data-canvas-id={canvas.id} className="file-check">
        <ItemCheckButton
          place={{
            item: { kind: "canvas", canvasId: canvas.id, version },
            folderId: canvas.folderId,
          }}
          file={file}
          listKind="canvas"
          goTo={(_page, quote) => {
            if (host === null || quote === null) return;
            files.askCanvas(host, { kind: "show", text: quote }).catch((error: unknown) => {
              useAppStore.getState().reportError(error);
            });
          }}
          readPage={readPage}
          note={
            charts > 0 && (
              <p data-testid="canvas-check-charts" className="check-card-note">
                {t("canvas.check.charts")}
              </p>
            )
          }
        />
      </span>
      {tabId && <VersionChip tabId={tabId} target={{ kind: "canvas", id: canvas.id }} />}
    </div>
  );
}
