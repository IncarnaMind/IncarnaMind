import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Document } from "../../../core/api";
import { ExtractionError } from "../../../core/documents/formats/errors";
import { lineUnits, markdownUnits, type SourceUnit } from "../../../core/documents/formats/text";
import { findQuote, type TextRange } from "../../../shared/quoteMatch";
import { useAnnotations, useDocumentAnnotations } from "../annotations";
import { useViewerHandle } from "../commands/handles";
import { DocumentFix } from "../components/DocumentFix";
import { OutlineButton, type OutlineEntry, OutlinePanel } from "../components/OutlinePanel";
import { logCaught } from "../errorLog";
import { useT } from "../i18n";
import { openDocumentPicture, pictureClickHandlers } from "../pictureViewer";
import type { ViewerTarget } from "../store";
import { AnnotationNoteLayer } from "./AnnotationNoteLayer";
import { type AnnotationRange, annotationRangesIn } from "./annotationMarks";
import { type CitedArea, useCitedArea, useCitedAreaFailure } from "./citedArea";
import { citedPlaceGone, quotesOf } from "./citedPlace";
import { loadDocumentBytes, MissingDocumentError, TooLargeDocumentError } from "./documentBytes";
import { type DocumentText, readDocumentText, shownTextOf } from "./documentText";
import { blockCount, MOST_BLOCKS } from "./drawLimits";
import { MarkdownBlocks, MarkdownDocumentContext, Slice } from "./MarkdownBlocks";
import { type Block, parseMarkdown } from "./markdown";
import { scrollToTextTarget, useVaultLinks, VaultViewContext } from "./ObsidianBlocks";
import { looksLikeCode } from "./plainText";
import { CitationMark, marginRoom, markTopFor, quoteMarkOf, quoteTone } from "./quoteMark";
import {
  CURRENT_QUOTE,
  type QuoteRange,
  QuoteStepContext,
  QuoteStepsLine,
  quotesIn,
  useQuoteSteps,
} from "./quoteSteps";
import { sourceSelection, useSelectionReader } from "./selectedText";
import { headingIndexes, headingsOf } from "./textHeadings";
import { type DomFind, useDomFind } from "./useDomFind";
import { ViewerHeader } from "./ViewerHeader";
import { FileGone, OpeningDocument, TooLargeToDraw, ViewerMessage } from "./ViewerMessage";
import { scrollToElement } from "./viewScroll";

type TextFailure = "viewer.textUnreadable" | "viewer.textLoadFailed";

type Loaded =
  | { kind: "loading" }
  | ({ kind: "ready" } & DocumentText)
  | { kind: "missing" }
  | { kind: "too-large"; message: string }
  /** `retry`: the file could be read a second time; a refusal's couldn't. */
  | { kind: "failed"; key: TextFailure; message: string; retry?: boolean };

/** Nothing to highlight. */
const NO_HIGHLIGHT: readonly TextRange[] = [];

/**
 * A TXT or Markdown Document, readable in the viewer on a page, like a PDF's.
 * Markdown is shown formatted, as it reads on GitHub: headings, lists,
 * tables, code, links, and the pictures beside the file; "Source" shows its
 * text as written. Plain text is set in the Mind's serif, or in a monospaced
 * font when it looks like code. Opened at a Citation, it highlights the quote
 * in the cited section (Markdown) or lines (TXT), each part of a quote with
 * an ellipsis, and scrolls to it. Only a target without a place searches the
 * whole file. Without a quote, it opens at the cited Unit, or the top. A
 * Markdown file's headings form an outline.
 */
export function TextView({ document, target }: { document: Document; target: ViewerTarget }) {
  const t = useT();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const text = useMemo(
    () => (loaded.kind === "ready" ? shownTextOf(loaded, target) : ""),
    [loaded, target],
  );
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [source, setSource] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const find = useDomFind({ active: loaded.kind === "ready" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the file is read again at the User's Retry, or when its version changes.
  useEffect(() => {
    const controller = new AbortController();
    loadDocumentBytes(document.id, controller.signal).then(
      async (bytes) => {
        try {
          const read = await readDocumentText(document, bytes);
          if (controller.signal.aborted) return;
          setLoaded(
            read === null
              ? { kind: "failed", key: "viewer.textUnreadable", message: "" }
              : { kind: "ready", ...read },
          );
        } catch (error) {
          // A reader that refuses a file (too large, or a broken one) says so here, never "loading" forever.
          const tooLarge = error instanceof ExtractionError && error.reason === "too-large";
          const message = error instanceof Error ? error.message : "";
          setLoaded(
            tooLarge
              ? { kind: "too-large", message }
              : { kind: "failed", key: "viewer.textUnreadable", message },
          );
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof MissingDocumentError) {
          setLoaded({ kind: "missing" });
          return;
        }
        if (error instanceof TooLargeDocumentError) {
          setLoaded({ kind: "too-large", message: error.message });
          return;
        }
        logCaught(error);
        setLoaded({
          kind: "failed",
          key: "viewer.textLoadFailed",
          message: error instanceof Error ? error.message : "",
          retry: true,
        });
      },
    );
    return () => controller.abort();
  }, [document.id, document.contentHash, document.textEncoding, attempt]);

  const markdown = document.kind !== "text";
  const literal = document.kind !== "markdown";
  const vault = document.obsidianVault === true;
  const blocks = useMemo(
    () => (loaded.kind === "ready" && markdown ? parseMarkdown(text, { literal, vault }) : null),
    [loaded.kind, text, markdown, literal, vault],
  );
  const tooLarge = useMemo(
    () => loaded.kind === "too-large" || (blocks !== null && blockCount(blocks) > MOST_BLOCKS),
    [loaded.kind, blocks],
  );
  const drawn = loaded.kind === "ready" && !tooLarge;

  useCitedAreaFailure(
    loaded.kind === "missing" || tooLarge
      ? `${loaded.kind}: not drawn`
      : loaded.kind === "failed"
        ? loaded.message || loaded.kind
        : loaded.kind === "ready" && text.trim() === ""
          ? "empty"
          : null,
  );
  const written = document.kind === "markdown";
  const markdownHandle = useMemo(
    () =>
      written && drawn
        ? { documentId: document.id, source, toggle: () => setSource((shown) => !shown) }
        : null,
    [written, drawn, document.id, source],
  );
  useViewerHandle("markdown", markdownHandle);
  const units = useMemo(
    () => (!drawn ? [] : markdown ? markdownUnits(text, { literal }) : lineUnits(text)),
    [drawn, text, markdown, literal],
  );
  const outline = useMemo(() => (markdown ? headingsOf(units) : []), [markdown, units]);
  const reload = () => setAttempt((count) => count + 1);

  return (
    <>
      <ViewerHeader
        openable={loaded.kind !== "missing"}
        leading={
          outline.length > 0 && (
            <OutlineButton open={outlineOpen} onToggle={() => setOutlineOpen((open) => !open)} />
          )
        }
        placeGone={drawn && citedPlaceGone(target, units.length)}
        find={drawn && text.trim() !== "" ? find : undefined}
      />
      {loaded.kind === "loading" ? (
        <OpeningDocument key={attempt} retry={reload} />
      ) : loaded.kind === "missing" ? (
        <FileGone quote={target.quote} />
      ) : tooLarge ? (
        <DocumentFix
          document={document}
          message={loaded.kind === "too-large" ? loaded.message : ""}
          reload={reload}
          fallback={<TooLargeToDraw />}
        />
      ) : loaded.kind === "failed" ? (
        <DocumentFix
          document={document}
          message={loaded.message}
          reload={reload}
          fallback={
            <ViewerMessage
              tone="error"
              action={
                loaded.retry
                  ? { label: t("library.fix.retry"), testId: "viewer-retry", onClick: reload }
                  : undefined
              }
            >
              {t(loaded.key)}
            </ViewerMessage>
          }
        />
      ) : text.trim() === "" ? (
        <ViewerMessage>{t("viewer.textEmpty")}</ViewerMessage>
      ) : (
        <MarkdownDocumentContext.Provider value={document.id}>
          <TextContent
            document={document}
            text={text}
            blocks={blocks}
            source={source}
            units={units}
            outline={outlineOpen ? outline : null}
            target={target}
            find={find}
          />
        </MarkdownDocumentContext.Provider>
      )}
    </>
  );
}

function TextContent({
  document,
  text,
  blocks,
  source,
  units,
  outline,
  target,
  find,
}: {
  document: Document;
  text: string;
  /** Null for a plain text file. */
  blocks: readonly Block[] | null;
  /** A Markdown file's text as written, rather than formatted. */
  source: boolean;
  units: readonly SourceUnit[];
  outline: readonly OutlineEntry[] | null;
  target: ViewerTarget;
  find: DomFind;
}) {
  const { id: documentId, obsidianVault } = document;
  const { scroller, root: column } = find;
  const stored = useDocumentAnnotations(documentId);
  const loadAnnotations = useAnnotations((state) => state.load);
  useEffect(() => {
    void loadAnnotations(documentId);
  }, [loadAnnotations, documentId]);
  const annotations = useMemo(() => annotationRangesIn(text, stored ?? []), [text, stored]);
  useSelectionReader(
    useCallback(
      (range) =>
        column.current ? sourceSelection(range, column.current, text, units) : { parts: [] },
      [column, text, units],
    ),
  );
  const appliedRequest = useRef<number | null>(null);
  const appliedMode = useRef(source);
  const [current, setCurrent] = useState<number | null>(null);

  // The cited Units' span of the file, when it has those Units.
  const cited = useMemo(() => {
    if (target.pageFrom === undefined) return null;
    const to = target.pageTo ?? target.pageFrom;
    const span = units.filter((unit) => unit.page >= (target.pageFrom ?? 0) && unit.page <= to);
    const first = span[0];
    const last = span.at(-1);
    return first && last ? { start: first.start, end: last.end, first } : null;
  }, [units, target.pageFrom, target.pageTo]);

  const quotes = useMemo(
    () => quotesOf({ quote: target.quote, quotes: target.quotes }),
    [target.quote, target.quotes],
  );
  const highlight = useMemo((): readonly QuoteRange[] => {
    const several = quotes.length > 1;
    const ranges = quotes.flatMap((quote, index) => {
      const at = (range: TextRange, offset: number): QuoteRange => ({
        start: range.start + offset,
        end: range.end + offset,
        ...(several && { quote: index }),
      });
      if (target.pageFrom === undefined)
        return (findQuote(text, quote) ?? []).map((range) => at(range, 0));
      if (!cited) return [];
      const inside = findQuote(text.slice(cited.start, cited.end), quote) ?? [];
      return inside.map((range) => at(range, cited.start));
    });
    return ranges.length > 0 ? ranges.sort((a, b) => a.start - b.start) : NO_HIGHLIGHT;
  }, [text, quotes, target.pageFrom, cited]);
  const vaultView = useVaultLinks(documentId, obsidianVault === true, blocks);
  const code = useMemo(() => blocks === null && looksLikeCode(text), [text, blocks]);
  const citedHeading = useMemo(() => {
    if (!cited) return null;
    let heading: number | null = null;
    for (const [unit, index] of headingIndexes(units)) {
      if (unit.page <= cited.first.page) heading = index;
    }
    return heading;
  }, [cited, units]);
  const sectionStarts = useMemo(() => {
    const starts = new Map<number, number>();
    for (const [unit, index] of headingIndexes(units)) if (index >= 0) starts.set(unit.page, index);
    return starts;
  }, [units]);
  const found = useMemo(() => quotesIn(highlight), [highlight]);
  const { step, stepper } = useQuoteSteps({ target, root: column, drawn: highlight, found });
  const mark = quoteMarkOf(target.citation);
  const pictureClick = useMemo(() => pictureClickHandlers(openDocumentPicture), []);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const [markRoom, setMarkRoom] = useState(0);

  // A cited page drawn to save it (#133): the cited lines, or the cited sections from the
  // heading the first is under to the one after the last.
  const formatted = blocks !== null && !source;
  const citedArea = useCallback((): CitedArea | null => {
    const element = column.current;
    if (!element || !cited || target.pageFrom === undefined) return null;
    const last = target.pageTo ?? target.pageFrom;
    if (!formatted) {
      const spans = [...element.querySelectorAll("[data-unit]")].filter((span) => {
        const unit = Number(span.getAttribute("data-unit"));
        return unit >= cited.first.page && unit <= last;
      });
      return spans.length > 0 ? spans : null;
    }
    const range = element.ownerDocument.createRange();
    const start =
      citedHeading !== null && citedHeading >= 0
        ? element.querySelector(`[data-heading="${citedHeading}"]`)
        : null;
    if (start) range.setStartBefore(start);
    else range.setStart(element, 0);
    const after = [...sectionStarts].filter(([unit]) => unit > last).sort((a, b) => a[0] - b[0]);
    const next = after[0] && element.querySelector(`[data-heading="${after[0][1]}"]`);
    if (next) range.setEndBefore(next);
    else range.setEnd(element, element.childNodes.length);
    return range;
  }, [column, formatted, cited, citedHeading, sectionStarts, target.pageFrom, target.pageTo]);
  useCitedArea(true, citedArea);

  // The Citation's mark sits beside the quote's first line, wherever the text wraps it.
  const showMark = mark !== null && highlight.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-placed for each new highlight and mode
  useLayoutEffect(() => {
    const element = column.current;
    if (!element || !showMark) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = element.querySelector(CURRENT_QUOTE);
      setMarkTop(first ? markTopFor(first, element) : null);
      setMarkRoom(marginRoom(element));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showMark, highlight, source, step]);

  // Each open request goes to its quote, else to its cited Unit, else the top; so does
  // switching between the formatted file and its source. Opening the Document again
  // without either leaves the reader where they were.
  useLayoutEffect(() => {
    const container = scroller.current;
    const switched = appliedMode.current !== source;
    if (!container || (appliedRequest.current === target.request && !switched)) return;
    const first = appliedRequest.current === null;
    appliedRequest.current = target.request;
    appliedMode.current = source;
    const quoted = container.querySelector<HTMLElement>(CURRENT_QUOTE);
    const unit =
      citedHeading !== null && citedHeading >= 0
        ? container.querySelector(`[data-heading="${citedHeading}"]`)
        : cited
          ? container.querySelector(`[data-unit="${cited.first.page}"]`)
          : null;
    scrollToTextTarget(container, quoted, unit, target, first || switched);
  }, [scroller, target, cited, citedHeading, source]);

  const onScroll = () => {
    const container = scroller.current;
    if (!container || !outline) return;
    const top = container.getBoundingClientRect().top + 48;
    let heading: number | null = null;
    for (const element of container.querySelectorAll<HTMLElement>("[data-heading]")) {
      if (element.getBoundingClientRect().top <= top) heading = Number(element.dataset.heading);
    }
    setCurrent(heading);
  };

  return (
    <QuoteStepContext.Provider value={step}>
      <div className="flex min-h-0 flex-1 flex-col">
        <QuoteStepsLine stepper={stepper} />
        <div className="relative flex min-h-0 flex-1">
          {find.bar}
          {outline && (
            <OutlinePanel
              entries={outline}
              current={current}
              onGo={(heading) => {
                const container = scroller.current;
                const element = container?.querySelector(`[data-heading="${heading}"]`);
                if (container && element) scrollToElement(container, element, 24);
                setCurrent(heading);
              }}
            />
          )}
          <div
            ref={scroller}
            data-testid="viewer-text"
            data-view={blocks ? (source ? "source" : "formatted") : code ? "code" : "plain"}
            data-quote-tone={quoteTone(target.citation)}
            onScroll={onScroll}
            className="viewer-backdrop viewer-text-backdrop min-h-0 min-w-0 flex-1 overflow-auto select-text"
          >
            <article className="viewer-page viewer-text-page" data-area-unit="">
              <div ref={column} className="relative" {...pictureClick}>
                {blocks && !source ? (
                  <VaultViewContext.Provider value={vaultView}>
                    <MarkdownBlocks
                      blocks={blocks}
                      source={text}
                      highlight={highlight}
                      annotations={annotations}
                    />
                  </VaultViewContext.Provider>
                ) : (
                  <pre className={`document-plain ${blocks || code ? "document-plain--code" : ""}`}>
                    <PlainText
                      source={text}
                      units={units}
                      highlight={highlight}
                      annotations={annotations}
                      headings={blocks ? sectionStarts : null}
                    />
                  </pre>
                )}
                {mark && markTop !== null && (
                  <CitationMark
                    mark={mark}
                    room={markRoom}
                    style={{ top: markTop, left: "calc(100% + 12px)" }}
                  />
                )}
              </div>
            </article>
            <AnnotationNoteLayer
              container={scroller}
              documentId={documentId}
              annotations={stored ?? []}
            />
          </div>
        </div>
      </div>
    </QuoteStepContext.Provider>
  );
}

/**
 * A file's text as written, each Unit in a span the viewer can scroll to; a
 * Markdown file's sections also carry their heading's index, for the outline.
 */
function PlainText({
  source,
  units,
  highlight,
  annotations,
  headings,
}: {
  source: string;
  units: readonly SourceUnit[];
  highlight: readonly TextRange[];
  annotations: readonly AnnotationRange[];
  headings: ReadonlyMap<number, number> | null;
}) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const unit of units) {
    if (unit.start > at) {
      parts.push(
        <Slice
          key={`gap${at}`}
          source={source}
          start={at}
          end={unit.start}
          highlight={highlight}
          annotations={annotations}
        />,
      );
    }
    parts.push(
      <span
        key={unit.page}
        data-unit={unit.page}
        data-area-unit={unit.page}
        data-heading={headings?.get(unit.page)}
      >
        <Slice
          source={source}
          start={unit.start}
          end={unit.end}
          highlight={highlight}
          annotations={annotations}
        />
      </span>,
    );
    at = unit.end;
  }
  parts.push(
    <Slice
      key={`gap${at}`}
      source={source}
      start={at}
      end={source.length}
      highlight={highlight}
      annotations={annotations}
    />,
  );
  return <>{parts}</>;
}
