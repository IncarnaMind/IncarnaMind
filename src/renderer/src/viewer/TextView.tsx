import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Document } from "../../../core/api";
import { decodeDocumentText } from "../../../core/documents/decode";
import { ExtractionError } from "../../../core/documents/formats/errors";
import { htmlMarkdown } from "../../../core/documents/formats/html";
import { obsidianUnits } from "../../../core/documents/formats/obsidianUnits";
import { rtfMarkdown } from "../../../core/documents/formats/rtf";
import { lineUnits, markdownUnits, type SourceUnit } from "../../../core/documents/formats/text";
import { type ObsidianNote, parseObsidianNote, vaultReadableQuote } from "../../../shared/obsidian";
import { applyObsidianMarkup } from "../../../shared/obsidianMarkdown";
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
import { annotationRangesIn } from "./annotationMarks";
import { type CitedArea, useCitedArea, useCitedAreaFailure } from "./citedArea";
import { citedPlaceGone, quotesOf } from "./citedPlace";
import { loadDocumentBytes, MissingDocumentError, TooLargeDocumentError } from "./documentBytes";
import { MarkdownBlocks, MarkdownDocumentContext } from "./MarkdownBlocks";
import { parseMarkdown } from "./markdown";
import { ObsidianLinkContext } from "./ObsidianEmbed";
import { ObsidianProperties } from "./ObsidianProperties";
import { findHeadingIndex, useObsidianLinkContext } from "./obsidianViewer";
import { PlainText } from "./PlainTextBody";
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
import { FileGone, OpeningDocument, ViewerMessage } from "./ViewerMessage";
import { scrollToElement } from "./viewScroll";

type TextFailure = "viewer.textTooLarge" | "viewer.textUnreadable" | "viewer.textLoadFailed";

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; text: string }
  | { kind: "missing" }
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
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [source, setSource] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const find = useDomFind({ active: loaded.kind === "ready" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the file is read again at the User's Retry, or when its version changes.
  useEffect(() => {
    const controller = new AbortController();
    loadDocumentBytes(document.id, controller.signal).then(
      (bytes) => {
        try {
          // Decoded the way processing decodes it, so quotes from its Passages match: an RTF
          // or HTML file as the text it reads as (#762), Markdown and text as written.
          const text =
            document.kind === "rtf"
              ? rtfMarkdown(bytes)
              : document.kind === "html"
                ? htmlMarkdown(bytes, document.textEncoding, document.id)
                : decodeDocumentText(bytes, document.textEncoding, document.id);
          setLoaded(
            text === null
              ? { kind: "failed", key: "viewer.textUnreadable", message: "" }
              : { kind: "ready", text },
          );
        } catch (error) {
          // A reader that refuses a file (too large, or a broken one) says so here, never "loading" forever.
          const tooLarge = error instanceof ExtractionError && error.reason === "too-large";
          setLoaded({
            kind: "failed",
            key: tooLarge ? "viewer.textTooLarge" : "viewer.textUnreadable",
            message: error instanceof Error ? error.message : "",
          });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof MissingDocumentError) {
          setLoaded({ kind: "missing" });
          return;
        }
        if (error instanceof TooLargeDocumentError) {
          setLoaded({
            kind: "failed",
            key: "viewer.textTooLarge",
            message: error.message,
          });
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

  useCitedAreaFailure(
    loaded.kind === "missing"
      ? loaded.kind
      : loaded.kind === "failed"
        ? loaded.message || loaded.kind
        : loaded.kind === "ready" && loaded.text.trim() === ""
          ? "empty"
          : null,
  );
  const markdown = document.kind !== "text";
  const literal = document.kind !== "markdown";
  const written = document.kind === "markdown";
  const obsidian = useMemo(
    () =>
      written && document.obsidianVault && loaded.kind === "ready"
        ? parseObsidianNote(loaded.text)
        : null,
    [written, document.obsidianVault, loaded],
  );
  const viewText =
    loaded.kind === "ready" ? (obsidian && !source ? obsidian.body : loaded.text) : "";
  const markdownHandle = useMemo(
    () =>
      written && loaded.kind === "ready"
        ? { documentId: document.id, source, toggle: () => setSource((shown) => !shown) }
        : null,
    [written, loaded.kind, document.id, source],
  );
  useViewerHandle("markdown", markdownHandle);
  const units = useMemo(
    () =>
      loaded.kind !== "ready"
        ? []
        : markdown
          ? obsidian && !source
            ? obsidianUnits(loaded.text, obsidian)
            : markdownUnits(viewText, { literal })
          : lineUnits(viewText),
    [loaded, markdown, obsidian, source, literal, viewText],
  );
  const outline = useMemo(() => (markdown ? headingsOf(units) : []), [markdown, units]);
  const reload = () => setAttempt((count) => count + 1);
  const hasPropertiesOnly = obsidian !== null && obsidian.properties.kind !== "none";
  const placeGone =
    loaded.kind === "ready" && target.heading === undefined && citedPlaceGone(target, units.length);

  return (
    <>
      <ViewerHeader
        openable={loaded.kind !== "missing"}
        leading={
          outline.length > 0 && (
            <OutlineButton open={outlineOpen} onToggle={() => setOutlineOpen((open) => !open)} />
          )
        }
        placeGone={placeGone}
        find={
          loaded.kind === "ready" && (loaded.text.trim() !== "" || hasPropertiesOnly)
            ? find
            : undefined
        }
      />
      {loaded.kind === "loading" ? (
        <OpeningDocument key={attempt} retry={reload} />
      ) : loaded.kind === "missing" ? (
        <FileGone quote={target.quote} />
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
      ) : loaded.text.trim() === "" && !hasPropertiesOnly ? (
        <ViewerMessage>{t("viewer.textEmpty")}</ViewerMessage>
      ) : (
        <MarkdownDocumentContext.Provider value={document.id}>
          <TextContent
            documentId={document.id}
            text={viewText}
            obsidian={obsidian}
            markdown={markdown}
            literal={literal}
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
  documentId,
  text,
  obsidian,
  markdown,
  literal,
  source,
  units,
  outline,
  target,
  find,
}: {
  documentId: string;
  text: string;
  obsidian: ObsidianNote | null;
  markdown: boolean;
  /** The text is the words it holds: no emphasis, code or links to read (#762). */
  literal: boolean;
  /** A Markdown file's text as written, rather than formatted. */
  source: boolean;
  units: readonly SourceUnit[];
  outline: readonly OutlineEntry[] | null;
  target: ViewerTarget;
  find: DomFind;
}) {
  const { scroller, root: column } = find;
  const stored = useDocumentAnnotations(documentId);
  const loadAnnotations = useAnnotations((state) => state.load);
  useEffect(() => {
    void loadAnnotations(documentId);
  }, [loadAnnotations, documentId]);
  const annotations = useMemo(
    () => annotationRangesIn(text, stored ?? [], units, obsidian !== null && !source),
    [text, stored, units, obsidian, source],
  );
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
  const obsidianLinkCtx = useObsidianLinkContext(documentId, obsidian && !source ? obsidian : null);
  const highlight = useMemo((): readonly QuoteRange[] => {
    const several = quotes.length > 1;
    const isVault = obsidian !== null && !source;
    const matchIn = (haystack: string, quote: string): readonly TextRange[] => {
      const direct = findQuote(haystack, quote);
      if (direct) return direct;
      if (isVault) {
        const alt = vaultReadableQuote(quote);
        if (alt) return findQuote(haystack, alt) ?? [];
      }
      return [];
    };
    const ranges = quotes.flatMap((quote, index) => {
      const at = (range: TextRange, offset: number): QuoteRange => ({
        start: range.start + offset,
        end: range.end + offset,
        ...(several && { quote: index }),
      });
      if (target.pageFrom === undefined) return matchIn(text, quote).map((range) => at(range, 0));
      if (!cited) return [];
      return matchIn(text.slice(cited.start, cited.end), quote).map((range) =>
        at(range, cited.start),
      );
    });
    return ranges.length > 0 ? ranges.sort((a, b) => a.start - b.start) : NO_HIGHLIGHT;
  }, [text, quotes, target.pageFrom, cited, obsidian, source]);
  const blocks = useMemo(() => {
    if (!markdown) return null;
    const parsed = parseMarkdown(text, { literal });
    return obsidian && !source
      ? applyObsidianMarkup(parsed, text, obsidian.spans, obsidian.callouts)
      : parsed;
  }, [text, markdown, literal, obsidian, source]);
  const linkedHeading = useMemo(
    () => findHeadingIndex(units, target.heading),
    [units, target.heading],
  );
  const code = useMemo(() => !markdown && looksLikeCode(text), [text, markdown]);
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
    const headingTarget =
      linkedHeading !== null ? container.querySelector(`[data-heading="${linkedHeading}"]`) : null;
    const unit =
      citedHeading !== null && citedHeading >= 0
        ? container.querySelector(`[data-heading="${citedHeading}"]`)
        : cited
          ? container.querySelector(`[data-unit="${cited.first.page}"]`)
          : null;
    if (quoted) scrollToElement(container, quoted, container.clientHeight / 3);
    else if (headingTarget) scrollToElement(container, headingTarget, 24);
    else if (target.heading !== undefined) container.scrollTop = 0;
    else if (unit) scrollToElement(container, unit, 24);
    else if (target.quote || target.pageFrom !== undefined || first || switched) {
      container.scrollTop = 0;
    }
  }, [
    scroller,
    target.request,
    target.quote,
    target.pageFrom,
    target.heading,
    linkedHeading,
    cited,
    citedHeading,
    source,
  ]);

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
                  <ObsidianLinkContext.Provider value={obsidianLinkCtx}>
                    {obsidian && <ObsidianProperties properties={obsidian.properties} />}
                    <MarkdownBlocks
                      blocks={blocks}
                      source={text}
                      highlight={highlight}
                      annotations={annotations}
                    />
                  </ObsidianLinkContext.Provider>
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
