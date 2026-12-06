import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AskedPictureData, Document } from "../../../core/api";
import {
  extractPptx,
  imageDataUrl,
  type PptxResult,
  type SlideOutline,
} from "../../../core/documents/formats/pptx";
import {
  type DeckDrawing,
  drawPptx,
  type FailedSlide,
  type SlideDrawing,
} from "../../../core/documents/formats/pptxDrawing";
import { withoutArea } from "../../../shared/locations";
import { findQuoteInPieces, type TextRange } from "../../../shared/quoteMatch";
import { useViewerHandle, ViewerTabContext } from "../commands/handles";
import { ChatLineIcon } from "../components/icons";
import { OutlineButton, type OutlineEntry, OutlinePanel } from "../components/OutlinePanel";
import { core, files } from "../core";
import { translateNow, useT } from "../i18n";
import { useNoAiConnected } from "../ownAiPanel";
import { preparePicture } from "../pictureFile";
import { openDocumentPicture, pictureClickHandlers } from "../pictureViewer";
import { useAppStore, type ViewerTarget } from "../store";
import { visiblePartOf } from "./captureRect";
import { useCitedArea } from "./citedArea";
import { citedPlaceGone, quotesOf } from "./citedPlace";
import { FileStates } from "./FileStates";
import { HighlightedText } from "./highlightedText";
import {
  CitationMark,
  marginRoom,
  markTopFor,
  type QuoteMark,
  quoteMarkOf,
  quoteTone,
} from "./quoteMark";
import {
  CURRENT_QUOTE,
  type QuoteRange,
  QuoteStepContext,
  QuoteStepsLine,
  quotesIn,
  useQuoteSteps,
} from "./quoteSteps";
import { domSelection, useSelectionReader } from "./selectedText";
import { putQuoteInComposer } from "./selectionActions";
import {
  DeckAskBox,
  type DeckAskTrigger,
  type DeckShapeTarget,
  type SelectedDeckShape,
} from "./slides/DeckAskBox";
import { DeckLines } from "./slides/DeckLines";
import { clearDeckReceipt, useDeckProposals } from "./slides/DeckProposalBar";
import { type DeckEditing, useDeckEditing } from "./slides/deckEditing";
import { findInDrawing, pictureParts, rangesByKey } from "./slides/pieces";
import { SlideCanvas } from "./slides/SlideCanvas";
import { SlideEditor } from "./slides/SlideEditor";
import { useDocumentFile, useVersionContentHash } from "./useDocumentFile";
import { ViewerHeader } from "./ViewerHeader";

interface Loaded {
  bytes: Uint8Array;
  /** The SHA-256 of `bytes`, as the core names a version: what a hand edit says it was made on. */
  hash: string;
  deck: PptxResult;
  /** The slides as drawings; null when the deck couldn't be drawn, and is shown as an outline. */
  drawing: DeckDrawing | null;
}

type DeckRefusal = "signed" | "final" | "protected" | "unrewritable";

/** Why the deck is never edited by hand, asked once a version: null while it may be, or isn't known yet. */
function useDeckRefusal(document: Document): DeckRefusal | null {
  const [refusal, setRefusal] = useState<{ version: string; why: DeckRefusal | null } | null>(null);
  useEffect(() => {
    if (document.kind !== "pptx" || document.web || document.fileStatus !== "available") return;
    let live = true;
    void core
      .deckRefusal(document.id)
      .then((why) => {
        // A deck that may be edited draws nothing more: no new render under a gesture.
        if (live && why) setRefusal({ version: document.contentHash, why });
      })
      .catch((error: unknown) =>
        console.error("Whether the deck may be edited couldn't be read.", error),
      );
    return () => {
      live = false;
    };
  }, [document.id, document.contentHash, document.kind, document.web, document.fileStatus]);
  return refusal?.version === document.contentHash ? refusal.why : null;
}

/** The SHA-256 of `bytes` in hex, as the core's `hashBytes` gives it. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const read = async (bytes: Uint8Array): Promise<Loaded> => {
  const deck = await extractPptx(bytes);
  let drawing: DeckDrawing | null = null;
  try {
    drawing = await drawPptx(bytes);
  } catch {
    drawing = null;
  }
  if (drawing && drawing.unreadable.length > 0) {
    console.warn("viewer.pptx.partsNotRead", drawing.unreadable.join(", "));
  }
  return { bytes, hash: await sha256Hex(bytes), deck, drawing };
};

/** The backdrop's padding, and the gutter on its right where a Citation's mark and label go. */
const PADDING = 24;
const NARROW_PADDING = 16;
const MARK_GUTTER = 104;
const NARROW_MARK_GUTTER = 48;
/** The gap between a slide's edge and the mark. */
const MARK_GAP = 8;

/**
 * A PowerPoint deck (ADR-0011), drawn slide by slide as PowerPoint lays it
 * out (./slides): each slide at its own aspect ratio, scaled to the viewer's
 * width, with its number above it and its speaker notes folded under it.
 * Text stays text. Opened at a Citation, it goes to the cited slide and
 * highlights the quote in the slide's text, else in its notes (which open),
 * else marks the slide, with the Citation's mark in the gutter beside it.
 * Pictures are `data:` URLs, which the app's Content-Security-Policy allows;
 * nothing is fetched. A slide that can't be drawn, or a deck, is shown as
 * the outline it was before: title, text, tables, chart figures, images.
 */
export function SlidesView({ document, target }: { document: Document; target: ViewerTarget }) {
  const editing = useDeckEditing(document, useContext(ViewerTabContext));
  // A version this window's hand edits wrote is drawn from what they wrote, not read again.
  const { loaded, reload, readOnly } = useDocumentFile(document.id, editing.steady, read);
  editing.read.current = loaded.kind === "ready" ? loaded.value.hash : null;
  editing.loadedBytes.current = loaded.kind === "ready" ? loaded.value.bytes : null;
  const refusal = useDeckRefusal(document);
  const editable =
    document.kind === "pptx" &&
    !document.web &&
    document.fileStatus === "available" &&
    refusal === null;
  const [written, setWritten] = useState<Loaded | null>(null);
  const versionKey = `${document.id}:${document.contentHash}`;
  const [proposed, setProposed] = useState<{ key: string; bytes: Uint8Array } | null>(null);
  const proposedBytes = proposed?.key === versionKey ? proposed.bytes : null;
  // A hand edit supersedes any earlier AI Proposal receipt on this deck (#149 part 2).
  useEffect(() => {
    if (editing.written) clearDeckReceipt(document.id);
  }, [document.id, editing.written]);
  // What a hand edit or accepted AI proposal wrote is drawn at once, until the viewer reads the file again.
  useEffect(() => {
    const bytes = proposedBytes ?? editing.written;
    if (!bytes) return setWritten(null);
    let live = true;
    void read(bytes).then((value) => {
      if (live) setWritten(value);
    });
    return () => {
      live = false;
    };
  }, [editing.written, proposedBytes]);
  // A change that waits keeps its line, and its Save a copy, once the deck can't be edited any more:
  // its file gone or out of reach, or written by another app as a version that is never edited.
  const waitingLine = editing.waiting ? (
    <DeckLines editing={editing} waitingOnly fileGone={document.fileStatus === "missing"} />
  ) : null;
  return (
    <FileStates
      document={document}
      loaded={loaded}
      quote={target.quote}
      reload={reload}
      lines={waitingLine}
      ready={(value) => (
        <Slides
          loaded={readOnly ? value : (written ?? value)}
          document={document}
          target={target}
          editing={editable && !readOnly ? editing : null}
          waitingLine={readOnly ? null : waitingLine}
          refusal={refusal}
          onProposedBytes={(bytes) => {
            setProposed(bytes ? { key: versionKey, bytes } : null);
            if (!bytes) reload();
          }}
        />
      )}
    />
  );
}

/** Where the quote was found: in a drawn slide's text, an outline sheet's, a slide's notes, or nowhere (a slide-level mark). */
type Found =
  | {
      slide: number;
      where: "slide" | "outline" | "notes";
      ranges: Map<string, QuoteRange[]>;
      /** A drawn slide's quotes in its speaker notes, beside those on the slide (one chip's). */
      notes: Map<string, QuoteRange[]>;
    }
  | { slide: number; where: "none" };

const isFailed = (slide: SlideDrawing | FailedSlide): slide is FailedSlide => "failed" in slide;

/** The title an outline shows for a slide: its title, or else its first line of text. */
const outlineTitle = (slide: SlideOutline) =>
  slide.title ?? slide.blocks[0]?.[0] ?? slide.tables[0]?.[0]?.[0] ?? "";

const notesKey = (index: number) => `notes${index}`;

function findInNotes(slide: SlideOutline, quote: string): Map<string, TextRange[]> | null {
  return rangesByKey(
    slide.notes.map((text, index) => ({ key: notesKey(index), text, breakAfter: true })),
    quote,
  );
}

// A slide's speaker notes are part of its Unit (ADR-0011).
const slideOf = (node: Node) => {
  const slide = node.parentElement?.closest<HTMLElement>("[data-slide]")?.dataset.slide;
  return slide ? Number(slide) : null;
};

function Slides({
  loaded,
  document,
  target,
  editing,
  waitingLine,
  refusal,
  onProposedBytes,
}: {
  loaded: Loaded;
  document: Document;
  target: ViewerTarget;
  /** Hand editing of the deck, where its file may be edited. */
  editing: DeckEditing | null;
  /** The line of a change that waits, drawn when the deck can't be edited. */
  waitingLine: ReactNode;
  /** Why the deck is never edited by hand, said once over its slides. */
  refusal: DeckRefusal | null;
  /** Draws bytes written by an accepted/undone AI deck Proposal right away. */
  onProposedBytes(bytes: Uint8Array | null): void;
}) {
  const readOnly = useVersionContentHash() !== null;
  const t = useT();
  // As over words, no Ask with no AI of the User's to take it (#3764).
  const noAi = useNoAiConnected();
  const scroller = useRef<HTMLDivElement>(null);
  const [selectedShape, setSelectedShape] = useState<SelectedDeckShape | null>(null);
  const [clearSelectionTick, setClearSelectionTick] = useState(0);
  const [shortenTrigger, setShortenTrigger] = useState<DeckAskTrigger | null>(null);
  const [previewLoaded, setPreviewLoaded] = useState<{
    proposalId: string;
    loaded: Loaded;
  } | null>(null);
  const proposalsState = useDeckProposals({
    document,
    revision: editing?.written ?? null,
    onAccepted: (accepted) => onProposedBytes(accepted.bytes),
    onUndone: (bytes) => onProposedBytes(bytes),
  });
  const activeProposal = readOnly ? null : proposalsState.activeProposal;
  const activeProposalId = activeProposal?.id ?? null;
  useEffect(() => {
    const bytes = proposalsState.previewBytes;
    if (!bytes || !activeProposalId) {
      setPreviewLoaded(null);
      return;
    }
    let live = true;
    void read(bytes)
      .then((value) => {
        if (live) setPreviewLoaded({ proposalId: activeProposalId, loaded: value });
      })
      .catch((err: unknown) => {
        console.error("Couldn't draw deck proposal preview.", err);
        if (live) setPreviewLoaded(null);
      });
    return () => {
      live = false;
    };
  }, [activeProposalId, proposalsState.previewBytes]);

  const matchedPreview =
    activeProposalId !== null && previewLoaded?.proposalId === activeProposalId
      ? previewLoaded.loaded
      : null;
  const showingProposed =
    activeProposal !== null && proposalsState.previewMode === "after" && matchedPreview !== null;
  const shownLoaded = showingProposed ? matchedPreview : loaded;
  const { slides } = shownLoaded.deck;
  const { drawing } = shownLoaded;

  const { proposedBySlide, proposedNotesSlides, firstProposedSlide } = useMemo(() => {
    const bySlide = new Map<number, Set<string>>();
    const notesSlides = new Set<number>();
    let first: number | null = null;
    if (activeProposal) {
      for (const item of activeProposal.items) {
        if (first === null) first = item.change.slide;
        if (item.change.kind === "notes") {
          notesSlides.add(item.change.slide);
        } else {
          const set = bySlide.get(item.change.slide) ?? new Set<string>();
          set.add(item.change.shape);
          bySlide.set(item.change.slide, set);
        }
      }
    }
    return {
      proposedBySlide: bySlide,
      proposedNotesSlides: notesSlides,
      firstProposedSlide: first,
    };
  }, [activeProposal]);
  useSelectionReader(
    useCallback(
      (range) =>
        scroller.current ? domSelection(range, scroller.current, slideOf) : { parts: [] },
      [],
    ),
  );
  const slideElements = useRef(new Map<number, HTMLElement>());
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const [images, setImages] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [viewWidth, setViewWidth] = useState(0);
  const [notesToggled, setNotesToggled] = useState<ReadonlyMap<number, boolean>>(new Map());
  const appliedRequest = useRef<number | null>(null);

  /** The slide at the top of the viewer: what ⌘K's "Ask about this slide" asks about. */
  const nearestSlide = useCallback(() => {
    const container = scroller.current;
    const numbers = slides.map((slide) => slide.number);
    if (!container) return numbers[0] ?? 1;
    const top = container.getBoundingClientRect().top + 48;
    let number = numbers[0] ?? 1;
    for (const [slide, element] of slideElements.current) {
      if (element.getBoundingClientRect().top <= top) number = Math.max(number, slide);
    }
    return number;
  }, [slides]);

  /**
   * Asks about a whole slide (#118): its own text as the quote, cited to the slide; a slide with
   * no text is its picture, cited to the slide, and that Citation can't be checked.
   */
  const askSlide = useCallback(
    async (number: number) => {
      const unit = loaded.deck.units.find((each) => each.page === number);
      const text = unit?.text ?? "";
      try {
        let picture: AskedPictureData | undefined;
        let area = { x: 0, y: 0, width: 1, height: 1 };
        if (text.trim() === "") {
          const element = slideElements.current.get(number);
          if (!element) throw new Error(translateNow("viewer.area.outOfView"));
          const sheet = element.querySelector<HTMLElement>(".viewer-deck-sheet");
          if (!sheet) throw new Error(translateNow("viewer.area.outOfView"));
          const visible = visiblePartOf(sheet);
          if (visible.width < 8 || visible.height < 8) {
            throw new Error(translateNow("viewer.area.outOfView"));
          }
          const box = element.getBoundingClientRect();
          area = {
            x: (visible.left - box.left) / Math.max(1, box.width),
            y: (visible.top - box.top) / Math.max(1, box.height),
            width: visible.width / Math.max(1, box.width),
            height: visible.height / Math.max(1, box.height),
          };
          // The slide's drawing, not its frame: the number, its shadow and the hover button stay out.
          const ask = element.querySelector<HTMLElement>('[data-testid="viewer-slide-ask"]');
          const was = ask?.style.visibility ?? "";
          if (ask) ask.style.visibility = "hidden";
          try {
            // Let the hidden button be painted before the picture is taken, as the area path waits.
            await new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            );
            const bytes = await files.captureArea({
              x: visible.left,
              y: visible.top,
              width: visible.width,
              height: visible.height,
            });
            const buffer = new ArrayBuffer(bytes.byteLength);
            new Uint8Array(buffer).set(bytes);
            const prepared = await preparePicture(new Blob([buffer], { type: "image/png" }));
            if ("problem" in prepared) throw new Error(translateNow("viewer.area.failed"));
            picture = {
              src: prepared.picture.src,
              width: prepared.picture.width,
              height: prepared.picture.height,
            };
          } catch (error) {
            throw new Error(translateNow("viewer.area.failed"), { cause: error });
          } finally {
            if (ask) ask.style.visibility = was;
          }
        }
        const cited = await core.citeSelection({
          documentId: document.id,
          parts: text.trim() === "" ? [] : [{ unit: number, text }],
          unit: number,
          ...(text.trim() === "" && { area }),
        });
        putQuoteInComposer({
          documentId: document.id,
          documentName: document.name,
          quote: cited.quote,
          pageFrom: cited.pageFrom,
          pageTo: cited.pageTo,
          location: withoutArea(cited.location),
          pick: "slide",
          picture,
          check: cited.check,
          checkReason: cited.checkReason,
        });
      } catch (error) {
        useAppStore.getState().reportError(error);
      }
    },
    [document, loaded.deck.units],
  );
  const slideActions = useMemo<{ ask?: () => void }>(
    () => (slides.length === 0 || noAi ? {} : { ask: () => void askSlide(nearestSlide()) }),
    [slides.length, askSlide, nearestSlide, noAi],
  );
  useViewerHandle("slide", slideActions);

  const drawn = useMemo(
    () => new Map((drawing?.slides ?? []).map((slide) => [slide.number, slide])),
    [drawing],
  );

  const highlight = useMemo((): Found | null => {
    const quotes = quotesOf({ quote: target.quote, quotes: target.quotes });
    if (quotes.length === 0) return null;
    const from = target.pageFrom ?? 1;
    const to = target.pageTo ?? from;
    const cited = slides.filter(
      (slide) => target.pageFrom === undefined || (slide.number >= from && slide.number <= to),
    );
    const findOne = (quote: string): Found | null => {
      for (const slide of cited) {
        const drawnSlide = drawn.get(slide.number);
        if (drawnSlide && !isFailed(drawnSlide)) {
          const ranges = findInDrawing(drawnSlide, quote);
          if (ranges) return { slide: slide.number, where: "slide", ranges, notes: new Map() };
          const notes = findInNotes(slide, quote);
          if (notes)
            return { slide: slide.number, where: "notes", ranges: notes, notes: new Map() };
        } else {
          const ranges = findInOutline(slide, quote);
          if (ranges) return { slide: slide.number, where: "outline", ranges, notes: new Map() };
        }
      }
      return null;
    };
    // The quotes of one chip are of one slide, on it or in its speaker notes (which are part of it).
    let found: Extract<Found, { ranges: unknown }> | null = null;
    for (const [index, quote] of quotes.entries()) {
      const one = findOne(quote);
      if (!one || one.where === "none") continue;
      if (found === null) found = { ...one, ranges: new Map(), notes: new Map() };
      if (one.slide !== found.slide) continue;
      const into =
        one.where === found.where
          ? found.ranges
          : one.where === "notes" && found.where === "slide"
            ? found.notes
            : null;
      if (!into) continue;
      for (const [key, ranges] of one.ranges) {
        const tagged = ranges.map((range) =>
          quotes.length > 1 ? { ...range, quote: index } : range,
        );
        into.set(
          key,
          [...(into.get(key) ?? []), ...tagged].sort((a, b) => a.start - b.start),
        );
      }
    }
    if (found) return found;
    const citedSlide = target.pageFrom;
    return citedSlide !== undefined && slides.some((slide) => slide.number === citedSlide)
      ? { slide: citedSlide, where: "none" }
      : null;
  }, [slides, drawn, target.quote, target.quotes, target.pageFrom, target.pageTo]);
  // The quote isn't in this version, which changed after it was cited: its check isn't of these words.
  const cited = target.citation?.contentHash;
  const quoteChanged = highlight?.where === "none" && !!cited && cited !== document.contentHash;
  const mark = useMemo(() => {
    const made = quoteMarkOf(target.citation);
    return made && quoteChanged
      ? { ...made, tone: "cant-check" as const, changed: true as const }
      : made;
  }, [target.citation, quoteChanged]);
  // The slides draw once the viewer is measured: the quotes found count, not those drawn yet.
  const found = useMemo(
    () =>
      highlight && highlight.where !== "none"
        ? quotesIn([...highlight.ranges.values(), ...highlight.notes.values()].flat())
        : [],
    [highlight],
  );
  const { step, stepper } = useQuoteSteps({ target, root: scroller, drawn: highlight, found });

  // The slides fit the viewer's width, beside a gutter for the Citation's mark when there is one.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setViewWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = viewWidth > 0 && viewWidth < 520;
  const padding = narrow ? NARROW_PADDING : PADDING;
  const gutter =
    drawing && mark && highlight ? (narrow ? NARROW_MARK_GUTTER : MARK_GUTTER) : padding;
  const scale = drawing
    ? Math.min(2, Math.max(0.05, (viewWidth - padding - gutter) / Math.max(drawing.width, 1)))
    : 1;

  // Pictures, read from the package as data: URLs: the cited slide's first, then in order.
  useEffect(() => {
    let cancelled = false;
    const cited = target.pageFrom ?? 1;
    const groups: string[][] = drawing
      ? [...drawing.slides]
          .sort((a, b) => (a.number === cited ? -1 : b.number === cited ? 1 : a.number - b.number))
          .map((slide) => (isFailed(slide) ? [] : pictureParts(slide)))
      : [];
    // Outline sheets (a deck or a slide that couldn't be drawn) show their images too.
    for (const slide of slides) {
      const each = drawn.get(slide.number);
      if (!each || isFailed(each)) groups.push(slide.images.map((image) => image.part));
    }
    void (async () => {
      const urls = new Map<string, string | null>();
      for (const group of groups) {
        let added = false;
        for (const part of group) {
          if (urls.has(part)) continue;
          urls.set(part, await imageDataUrl(shownLoaded.bytes, part));
          added = true;
          if (cancelled) return;
        }
        if (added) setImages(new Map(urls));
      }
      if (!cancelled) setImages(new Map(urls));
    })();
    return () => {
      cancelled = true;
    };
  }, [shownLoaded.bytes, drawing, slides, drawn, target.pageFrom]);

  // A cited page drawn to save it (#133): the cited slides, once their pictures are in.
  const citedFrom = target.pageFrom ?? 1;
  const citedTo = target.pageTo ?? citedFrom;
  const citedPictures = useMemo(
    () =>
      slides
        .filter((slide) => slide.number >= citedFrom && slide.number <= citedTo)
        .flatMap((slide) => {
          const each = drawn.get(slide.number);
          return each && !isFailed(each)
            ? pictureParts(each)
            : slide.images.map((image) => image.part);
        }),
    [slides, drawn, citedFrom, citedTo],
  );
  const citedArea = useCallback(() => {
    const elements: HTMLElement[] = [];
    for (let number = citedFrom; number <= citedTo; number++) {
      const element = slideElements.current.get(number);
      if (element) elements.push(element);
    }
    return elements.length > 0 ? elements : null;
  }, [citedFrom, citedTo]);
  useCitedArea(viewWidth > 0 && citedPictures.every((part) => images.has(part)), citedArea);

  // Each open request goes to its quote, else to its slide, else the top.
  useLayoutEffect(() => {
    const container = scroller.current;
    if (!container || viewWidth === 0 || appliedRequest.current === target.request) return;
    appliedRequest.current = target.request;
    setNotesToggled(new Map());
    const first = container.querySelector<HTMLElement>(CURRENT_QUOTE);
    const slide = slideElements.current.get(highlight?.slide ?? target.pageFrom ?? 0);
    const anchor = first ?? slide;
    if (!anchor) {
      container.scrollTop = 0;
      return;
    }
    const top =
      anchor.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop;
    container.scrollTop = Math.max(0, top - (first ? container.clientHeight / 3 : padding));
    setCurrent(highlight?.slide ?? target.pageFrom ?? null);
  }, [highlight, target.request, target.pageFrom, viewWidth, padding]);

  const onScroll = () => {
    const container = scroller.current;
    if (!container) return;
    const top = container.getBoundingClientRect().top + 48;
    let number: number | null = null;
    for (const [slide, element] of slideElements.current) {
      if (element.getBoundingClientRect().top <= top && (number === null || slide > number)) {
        number = slide;
      }
    }
    setCurrent(number ?? slides[0]?.number ?? null);
  };

  const outline: OutlineEntry[] = slides.map((slide) => ({
    key: slide.number,
    title: outlineTitle(slide) || t("viewer.slide.untitled"),
    depth: 0,
    prefix: String(slide.number),
  }));
  const pictureClick = useMemo(() => pictureClickHandlers(openDocumentPicture), []);
  const goTo = useCallback(
    (number: number) => {
      const container = scroller.current;
      const element = slideElements.current.get(number);
      if (!container || !element) return;
      container.scrollTop =
        element.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop -
        padding;
      setCurrent(number);
    },
    [padding],
  );
  const scrolledProposalId = useRef<string | null>(null);
  useEffect(() => {
    if (!activeProposal || firstProposedSlide === null || viewWidth === 0) return;
    if (scrolledProposalId.current === activeProposal.id) return;
    scrolledProposalId.current = activeProposal.id;
    goTo(firstProposedSlide);
  }, [activeProposal, firstProposedSlide, goTo, viewWidth]);

  const setElement = (number: number) => (element: HTMLElement | null) => {
    if (element) slideElements.current.set(number, element);
    else slideElements.current.delete(number);
  };

  const slideColumnWidth = drawing && viewWidth > 0 ? drawing.width * scale : undefined;

  return (
    <>
      <ViewerHeader
        leading={
          slides.length > 0 && (
            <OutlineButton open={outlineOpen} onToggle={() => setOutlineOpen((open) => !open)} />
          )
        }
        placeGone={citedPlaceGone(target, slides.length)}
      />
      <QuoteStepsLine stepper={stepper} />
      {editing ? <DeckLines editing={editing} /> : waitingLine}
      {refusal && (
        <p className="viewer-deck-refusal" data-testid="viewer-deck-refusal" data-quote-skip="">
          {t(
            refusal === "unrewritable"
              ? "error.deck.unrewritable"
              : `error.deck.protected.${refusal}`,
          )}
        </p>
      )}
      <QuoteStepContext.Provider value={step}>
        <div className="flex min-h-0 flex-1">
          {outlineOpen && <OutlinePanel entries={outline} current={current} onGo={goTo} />}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div
              ref={scroller}
              data-testid="viewer-slides"
              data-drawn={drawing ? "yes" : "no"}
              data-preview-mode={activeProposal ? proposalsState.previewMode : undefined}
              data-quote-tone={quoteTone(target.citation)}
              onScroll={onScroll}
              className={`viewer-backdrop min-w-0 flex-1 overflow-auto select-text ${drawing ? "viewer-deck-backdrop" : "viewer-slides-backdrop"}`}
              style={drawing ? { paddingLeft: padding, paddingRight: gutter } : undefined}
              {...pictureClick}
            >
              {viewWidth > 0 &&
                slides.map((slide) => {
                  const found = highlight?.slide === slide.number ? highlight : null;
                  const drawnSlide = drawn.get(slide.number);
                  if (!drawing || !drawnSlide || isFailed(drawnSlide)) {
                    return (
                      <SlideSheet
                        key={slide.number}
                        slide={slide}
                        images={images}
                        ranges={found && found.where === "outline" ? found.ranges : null}
                        mark={found ? mark : null}
                        width={drawing ? drawing.width * scale : undefined}
                        setElement={setElement(slide.number)}
                      />
                    );
                  }
                  const notesChanged = proposedNotesSlides.has(slide.number);
                  // Open where the quote the viewer is on lies in the speaker notes, or when notes are proposed.
                  const notesOpen =
                    notesToggled.get(slide.number) ??
                    (notesChanged ||
                      found?.where === "notes" ||
                      (found !== null &&
                        found.where === "slide" &&
                        quotesIn([...found.notes.values()].flat()).includes(step)));
                  return (
                    <SlideFrame
                      key={slide.number}
                      outline={slide}
                      slide={drawnSlide}
                      width={drawing.width}
                      height={drawing.height}
                      scale={scale}
                      images={images}
                      found={found}
                      mark={found ? mark : null}
                      markRoom={gutter - MARK_GAP - 8}
                      notesOpen={notesOpen}
                      notesChanged={notesChanged}
                      onNotesToggle={(open) =>
                        setNotesToggled((before) => new Map(before).set(slide.number, open))
                      }
                      {...(!noAi && !readOnly && { onAsk: () => void askSlide(slide.number) })}
                      setElement={setElement(slide.number)}
                      editing={showingProposed ? null : editing}
                      proposedShapeIds={proposedBySlide.get(slide.number) ?? null}
                      selectedElsewhere={
                        selectedShape !== null && selectedShape.slide !== slide.number
                      }
                      clearSelectionTick={clearSelectionTick}
                      onSelectShape={(sel) => {
                        if (sel) setSelectedShape(sel);
                        else
                          setSelectedShape((prev) => (prev?.slide === slide.number ? null : prev));
                      }}
                    />
                  );
                })}
            </div>
            {!readOnly && (
              <div
                className="viewer-deck-foot"
                data-deck-ask-foot=""
                style={drawing ? { paddingLeft: padding, paddingRight: gutter } : undefined}
              >
                <div
                  className="viewer-deck-foot-inner"
                  style={slideColumnWidth !== undefined ? { width: slideColumnWidth } : undefined}
                >
                  <DeckAskBox
                    document={document}
                    slide={current ?? slides[0]?.number ?? 1}
                    selection={selectedShape}
                    onClearSelection={() => {
                      setSelectedShape(null);
                      setClearSelectionTick((n) => n + 1);
                    }}
                    proposalsState={proposalsState}
                    canAsk={refusal === null}
                    externalTrigger={shortenTrigger}
                    {...(!noAi && {
                      onAskShorten: (targetShape: DeckShapeTarget) =>
                        setShortenTrigger({
                          id: Date.now(),
                          ...targetShape,
                          instruction: t("viewer.deck.ask.shortenPrompt"),
                        }),
                    })}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </QuoteStepContext.Provider>
    </>
  );
}

/** A drawn slide: its number, the slide scaled to the column, and its notes folded under it. */
function SlideFrame({
  outline,
  slide,
  width,
  height,
  scale,
  images,
  found,
  mark,
  markRoom,
  notesOpen,
  notesChanged,
  onNotesToggle,
  onAsk,
  setElement,
  editing,
  proposedShapeIds,
  selectedElsewhere,
  clearSelectionTick,
  onSelectShape,
}: {
  outline: SlideOutline;
  slide: SlideDrawing;
  width: number;
  height: number;
  scale: number;
  images: ReadonlyMap<string, string | null>;
  found: Found | null;
  mark: QuoteMark | null;
  markRoom: number;
  notesOpen: boolean;
  notesChanged: boolean;
  onNotesToggle(open: boolean): void;
  onAsk?: () => void;
  setElement(element: HTMLElement | null): void;
  editing: DeckEditing | null;
  proposedShapeIds: ReadonlySet<string> | null;
  selectedElsewhere?: boolean;
  clearSelectionTick?: number;
  onSelectShape?: (selection: SelectedDeckShape | null) => void;
}) {
  const t = useT();
  const frame = useRef<HTMLElement | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const step = useContext(QuoteStepContext);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const slideRanges = found?.where === "slide" ? found.ranges : null;
  const notesRanges =
    found?.where === "notes" ? found.ranges : found?.where === "slide" ? found.notes : null;

  // The mark sits in the gutter, level with the quote's first line, or the slide's top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again as the slide scales or its notes open
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || !mark || !found) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = element.querySelector(CURRENT_QUOTE);
      const top = sheet.current ? sheet.current.offsetTop + 8 : 0;
      setMarkTop(first ? markTopFor(first, element) : top);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mark, found, scale, notesOpen, step]);

  return (
    <article
      ref={(element) => {
        frame.current = element;
        setElement(element);
      }}
      data-testid="viewer-slide"
      data-slide={slide.number}
      data-area-unit={slide.number}
      data-quote-found={found ? found.where : undefined}
      aria-label={t("viewer.slide.label", { number: slide.number })}
      className={`viewer-deck-slide ${outline.hidden ? "viewer-deck-slide--hidden" : ""}`}
      style={{ width: width * scale }}
    >
      <p data-quote-skip="" className="viewer-slide-number">
        {t("viewer.slide.label", { number: slide.number })}
        {outline.hidden && <span> · {t("viewer.slide.hidden")}</span>}
      </p>
      <div
        ref={sheet}
        className="viewer-deck-sheet"
        style={{ width: width * scale, height: height * scale }}
      >
        <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0", width, height }}>
          {editing ? (
            <SlideEditor
              slide={slide}
              width={width}
              height={height}
              images={images}
              ranges={slideRanges}
              scale={scale}
              onEdit={editing.edit}
              onOverflow={editing.setOverflow}
              onOpenPicture={openDocumentPicture}
              onSelectShape={onSelectShape}
              selectedElsewhere={selectedElsewhere}
              clearSelectionTick={clearSelectionTick}
              proposedShapeIds={proposedShapeIds}
            />
          ) : (
            <SlideCanvas
              slide={slide}
              width={width}
              height={height}
              images={images}
              ranges={slideRanges}
              proposedShapeIds={proposedShapeIds}
            />
          )}
        </div>
        {onAsk && (
          <button
            type="button"
            data-testid="viewer-slide-ask"
            data-quote-skip=""
            onClick={onAsk}
            className="viewer-slide-ask"
          >
            <ChatLineIcon />
            {t("viewer.slide.ask")}
          </button>
        )}
      </div>
      {outline.notes.length > 0 && (
        <details
          data-testid="viewer-slide-notes"
          className={`viewer-deck-notes ${notesChanged ? "viewer-deck-notes--proposed" : ""}`}
          open={notesOpen}
          onToggle={(event) => {
            const open = event.currentTarget.open;
            if (open !== notesOpen) onNotesToggle(open);
          }}
        >
          <summary data-quote-skip="">{t("viewer.slide.notes")}</summary>
          <div className="viewer-deck-notes-body">
            {outline.notes.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: notes never reorder
              <p key={index}>
                <HighlightedText text={line} ranges={notesRanges?.get(notesKey(index))} />
              </p>
            ))}
          </div>
        </details>
      )}
      {mark && markTop !== null && (
        <CitationMark
          mark={mark}
          room={markRoom}
          style={{ top: markTop, left: `calc(100% + ${MARK_GAP}px)` }}
        />
      )}
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* The outline: a slide that couldn't be drawn, or a deck              */

/** One string an outline sheet shows, with an id the highlight finds it by. */
interface Shown {
  id: string;
  text: string;
}

/** What an outline sheet shows, in order: the strings a quote is looked for in. */
function shownStrings(slide: SlideOutline): Shown[] {
  const shown: Shown[] = [];
  if (slide.title) shown.push({ id: "title", text: slide.title });
  for (const [block, lines] of slide.blocks.entries()) {
    for (const [line, text] of lines.entries()) shown.push({ id: `block${block}.${line}`, text });
  }
  for (const [table, rows] of slide.tables.entries()) {
    for (const [row, cells] of rows.entries()) {
      for (const [cell, text] of cells.entries()) {
        shown.push({ id: `table${table}.${row}.${cell}`, text });
      }
    }
  }
  for (const [index, chart] of slide.charts.entries()) {
    for (const [line, text] of chart.split("\n").entries()) {
      shown.push({ id: `chart${index}.${line}`, text });
    }
  }
  for (const [line, text] of slide.notes.entries()) shown.push({ id: `notes${line}`, text });
  return shown;
}

/**
 * Where a quote is in an outline sheet: its highlighted parts, by the id of
 * the string they are in. A chart's figures are matched as the check matches
 * a slide's, however their thousands are written when the quote isn't found as it is.
 */
function findInOutline(slide: SlideOutline, quote: string): Map<string, TextRange[]> | null {
  const shown = shownStrings(slide).filter((each) => each.text);
  const found = findQuoteInPieces(
    shown.map((each) => ({ text: each.text, breakAfter: true })),
    quote,
    { numbers: "if-needed" },
  );
  if (!found) return null;
  const byId = new Map<string, TextRange[]>();
  for (const part of found) {
    const id = (shown[part.piece] as Shown).id;
    byId.set(id, [...(byId.get(id) ?? []), { start: part.start, end: part.end }]);
  }
  return byId;
}

/** A slide as an outline sheet: its number, title, text, tables, charts' figures, images and notes. */
function SlideSheet({
  slide,
  images,
  ranges,
  mark,
  width,
  setElement,
}: {
  slide: SlideOutline;
  images: ReadonlyMap<string, string | null>;
  ranges: Map<string, TextRange[]> | null;
  mark: QuoteMark | null;
  /** In a drawn deck, the width of its slides. */
  width: number | undefined;
  setElement(element: HTMLElement | null): void;
}) {
  const t = useT();
  const column = useRef<HTMLDivElement>(null);
  const step = useContext(QuoteStepContext);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const [markRoom, setMarkRoom] = useState(0);
  const text = (id: string, value: string) => (
    <HighlightedText text={value} ranges={ranges?.get(id)} />
  );

  // The mark sits beside the quote's first line, wherever the slide wraps it, or at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again when the highlight moves
  useLayoutEffect(() => {
    const element = column.current;
    if (!element || !mark) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = element.querySelector(CURRENT_QUOTE);
      setMarkTop(first ? markTopFor(first, element) : 0);
      setMarkRoom(marginRoom(element));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mark, ranges, step]);

  return (
    <article
      ref={setElement}
      data-testid="viewer-slide"
      data-slide={slide.number}
      data-outline=""
      aria-label={t("viewer.slide.label", { number: slide.number })}
      className={`viewer-page viewer-slide ${slide.hidden ? "viewer-slide--hidden" : ""}`}
      style={width !== undefined ? { width, maxWidth: "none" } : undefined}
    >
      <div ref={column} className="relative">
        <p data-quote-skip="" className="viewer-slide-number">
          {t("viewer.slide.label", { number: slide.number })}
          {slide.hidden && <span> · {t("viewer.slide.hidden")}</span>}
        </p>
        {slide.title && <h2 className="viewer-slide-title">{text("title", slide.title)}</h2>}
        <div className="viewer-slide-body">
          {slide.blocks.map((lines, block) =>
            lines.length > 1 ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: a slide's blocks never reorder
              <ul key={block}>
                {lines.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: neither do their lines
                  <li key={index}>{text(`block${block}.${index}`, line)}</li>
                ))}
              </ul>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: a slide's blocks never reorder
              <p key={block}>{text(`block${block}.0`, lines[0] ?? "")}</p>
            ),
          )}
          {slide.tables.map((rows, table) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a slide's tables never reorder
            <table key={table} className="viewer-slide-table">
              <tbody>
                {rows.map((cells, row) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: nor their rows
                  <tr key={row} className={row === 0 ? "viewer-slide-row--head" : undefined}>
                    {cells.map((cell, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: nor their cells
                      <td key={index} className="viewer-slide-cell">
                        {text(`table${table}.${row}.${index}`, cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
          {slide.charts.map((chart, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a slide's charts never reorder
            <figure key={index} className="viewer-slide-chart">
              <figcaption>{t("viewer.slide.chart")}</figcaption>
              {chart.split("\n").map((line, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: nor their lines
                <p key={at}>{text(`chart${index}.${at}`, line)}</p>
              ))}
            </figure>
          ))}
          {slide.images.map((image) => {
            const url = images.get(image.part);
            return url ? (
              <button
                key={image.part}
                type="button"
                data-picture-button=""
                aria-label={image.alt || undefined}
                className="my-1 inline-block max-w-full cursor-zoom-in border-0 bg-transparent p-0"
              >
                <img
                  src={url}
                  alt={image.alt}
                  className="viewer-slide-image"
                  data-picture-viewer=""
                  draggable={false}
                />
              </button>
            ) : null;
          })}
        </div>
        {slide.notes.length > 0 && (
          <section data-testid="viewer-slide-notes" className="viewer-slide-notes">
            <h3 data-quote-skip="">{t("viewer.slide.notes")}</h3>
            {slide.notes.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: notes never reorder
              <p key={index}>{text(`notes${index}`, line)}</p>
            ))}
          </section>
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
  );
}
