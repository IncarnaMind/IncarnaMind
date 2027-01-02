import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasFrame } from "../../../../core/api";
import { CANVAS_PARTITION, type CanvasKey, canvasHostOf } from "../../../../shared/canvases";
import { drawnCanvas, useCanvases } from "../../canvases";
import { core, files } from "../../core";
import { useT } from "../../i18n";
import { openCited } from "../../openCited";
import { useAppStore } from "../../store";
import { siteOf } from "../../webPages";
import { ProblemLine } from "../ProblemLine";
import { CanvasCheckHeader } from "./CanvasCheckHeader";

/**
 * Draws a Canvas inside the app's guarded `<webview>` sandbox (`src/main/canvases.ts`,
 * `CANVAS_PARTITION`): no network access, citations open their Passage, external links are offered
 * to the User, and window keys pass through. Shared by `CanvasTab` and the preview drawer.
 */
export function CanvasSandbox({
  canvasId,
  version,
  titleOverride,
  groupId,
  tabId,
  bottomPaddingClass = "",
  trackDrawn = false,
  checks = false,
  hideHeader = false,
  testId = "canvas-view",
}: {
  canvasId: string;
  /** Specific version to render (read-only); omitted renders the Canvas's newest version. */
  version?: number;
  titleOverride?: string;
  groupId?: string;
  tabId?: string;
  bottomPaddingClass?: string;
  trackDrawn?: boolean;
  /** Its header has the version's Check (#4170). */
  checks?: boolean;
  hideHeader?: boolean;
  testId?: string;
}) {
  const t = useT();
  const report = useAppStore((state) => state.reportError);
  const canvas = useCanvases(
    (state) => state.canvases.find((each) => each.id === canvasId) ?? null,
  );
  const newest = canvas?.version ?? null;
  const shownVersion = version ?? newest;
  const [frame, setFrame] = useState<CanvasFrame | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [stopped, setStopped] = useState<"memory" | "crashed" | null>(null);
  const view = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (shownVersion === null) return;
    let current = true;
    core.showCanvas(canvasId, version).then((shown) => {
      if (!current) return;
      setFrame(shown);
      setStopped(null);
    }, report);
    return () => {
      current = false;
    };
  }, [canvasId, version, shownVersion, report]);

  const frameUrl = frame?.url ?? null;
  const frameVersion = frame?.version;
  useEffect(
    () =>
      trackDrawn && frameUrl
        ? drawnCanvas(canvasId, frameUrl, {
            ...(frameVersion !== undefined && { version: frameVersion }),
            ...(tabId !== undefined && { tabId }),
          })
        : undefined,
    [trackDrawn, canvasId, frameUrl, frameVersion, tabId],
  );

  const host = frameUrl ? canvasHostOf(frameUrl) : null;
  useEffect(
    () =>
      files.onCanvasFrame((news) => {
        if (news.host !== host || !frameUrl) return;
        if (news.kind === "link") setLink(news.url);
        else if (news.kind === "stopped") setStopped(news.reason);
        else if (news.kind === "key") pressHere(view.current, news);
        else if (news.kind === "cite") {
          core.canvasCitation(frameUrl, news.token).then((cited) => {
            if (!cited) return;
            const { check, checkReason, number, ...citation } = cited;
            openCited(citation, {
              origin: "note",
              check,
              ...(checkReason && { checkReason }),
              withQuote: true,
              number,
              ...(groupId && { from: groupId }),
            });
          }, report);
        }
      }),
    [host, frameUrl, groupId, report],
  );

  if (!canvas) {
    return (
      <div data-testid={testId} className="flex min-h-0 flex-1 flex-col bg-sheet p-6">
        <ProblemLine role="status" testId="canvas-deleted">
          {t("canvas.deleted")}
        </ProblemLine>
      </div>
    );
  }
  return (
    <div
      data-testid={testId}
      data-canvas-id={canvasId}
      data-canvas-version={frame?.version}
      className="relative flex min-h-0 min-w-0 flex-1 bg-sheet"
    >
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${bottomPaddingClass}`}>
        {hideHeader ? null : checks && frame ? (
          <CanvasCheckHeader canvas={canvas} version={frame.version} host={host} tabId={tabId} />
        ) : (
          <p
            data-testid="canvas-unchecked"
            className="shrink-0 border-b border-rule px-4 py-2 text-ui leading-5 text-ink-meta"
          >
            {t("canvas.unchecked", { agent: canvas.agent })}
          </p>
        )}
        {link && (
          <ProblemLine
            role="status"
            testId="canvas-link"
            className="shrink-0 border-b border-rule px-4 py-2"
            action={{
              label: t("canvas.link.open"),
              testId: "canvas-link-open",
              onClick: () => {
                window.open(link, "_blank", "noopener,noreferrer");
                setLink(null);
              },
            }}
            also={{ label: t("canvas.link.dismiss"), onClick: () => setLink(null) }}
          >
            {t("canvas.link", { site: siteOf(link) || link })}
          </ProblemLine>
        )}
        {stopped ? (
          <ProblemLine
            testId="canvas-stopped"
            className="px-6 py-6"
            action={{
              label: t("canvas.stopped.again"),
              testId: "canvas-show-again",
              onClick: () => {
                core.showCanvas(canvasId, version).then((shown) => {
                  setFrame(shown);
                  setStopped(null);
                }, report);
              },
            }}
          >
            {t(stopped === "memory" ? "canvas.stopped.memory" : "canvas.stopped.crashed")}
          </ProblemLine>
        ) : (
          frame && (
            <CanvasFrameView
              key={frame.url}
              url={frame.url}
              title={t("canvas.frame", {
                title: titleOverride || canvas.title,
                agent: canvas.agent,
              })}
              view={view}
            />
          )
        )}
      </div>
    </div>
  );
}

/** Presses a key here that the User pressed in the Canvas: the window's own keymap takes it. */
function pressHere(element: HTMLElement | null, key: CanvasKey): void {
  (element ?? window).dispatchEvent(
    new KeyboardEvent("keydown", {
      key: key.key,
      code: key.code,
      metaKey: key.meta,
      ctrlKey: key.ctrl,
      altKey: key.alt,
      shiftKey: key.shift,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/**
 * The `<webview>` itself, made by hand: its initial attributes are all in place before it is
 * attached (`title` updates in place on language changes without remounting), and `allowpopups`
 * is one React would leave out. It lets a page's new window reach the main process, which refuses
 * it and offers its address to the User.
 */
function CanvasFrameView({
  url,
  title,
  view,
}: {
  url: string;
  title: string;
  view: { current: HTMLElement | null };
}) {
  const holder = useRef<HTMLDivElement>(null);
  const frameElement = useRef<HTMLElement | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  useLayoutEffect(() => {
    const element = document.createElement("webview");
    element.setAttribute("partition", CANVAS_PARTITION);
    element.setAttribute("allowpopups", "");
    element.setAttribute("title", titleRef.current);
    element.dataset.testid = "canvas-frame";
    element.className = "flex h-full w-full";
    element.setAttribute("src", url);
    holder.current?.append(element);
    frameElement.current = element;
    view.current = element;
    return () => {
      element.remove();
      frameElement.current = null;
      if (view.current === element) view.current = null;
    };
  }, [url, view]);
  useLayoutEffect(() => {
    frameElement.current?.setAttribute("title", title);
  }, [title]);
  return <div ref={holder} className="flex min-h-0 min-w-0 flex-1" />;
}
