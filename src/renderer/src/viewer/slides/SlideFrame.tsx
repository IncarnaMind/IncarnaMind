import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SlideOutline } from "../../../../core/documents/formats/pptx";
import type { SlideDrawing } from "../../../../core/documents/formats/pptxDrawing";
import { ChatLineIcon } from "../../components/icons";
import { useT } from "../../i18n";
import { openDocumentPicture } from "../../pictureViewer";
import { HighlightedText } from "../highlightedText";
import { CitationMark, markTopFor, type QuoteMark } from "../quoteMark";
import { CURRENT_QUOTE, type QuoteRange, QuoteStepContext } from "../quoteSteps";
import type { ScannedRun } from "../scannedText";
import type { SelectedDeckShape } from "./DeckAskBox";
import type { DeckEditing } from "./deckEditing";
import { PictureLines, PictureWords } from "./PictureLines";
import { notesKey } from "./pieces";
import { SlideCanvas } from "./SlideCanvas";
import { SlideEditor } from "./SlideEditor";
import { type DeckCheck, SlideCheckMarks } from "./slideCheck";
import { withCheckRanges } from "./slidePlaces";

/** The gap between a slide's edge and the mark. */
export const MARK_GAP = 8;

/** Where the quote was found: in a drawn slide's text, an outline sheet's, a slide's notes, or nowhere (a slide-level mark). */
export type Found =
  | {
      slide: number;
      where: "slide" | "outline" | "notes";
      ranges: Map<string, QuoteRange[]>;
      /** A drawn slide's quotes in its speaker notes, beside those on the slide (one chip's). */
      notes: Map<string, QuoteRange[]>;
    }
  | { slide: number; where: "none" };

/** A drawn slide: its number, the slide scaled to the column, and its notes folded under it. */
export function SlideFrame({
  outline,
  slide,
  width,
  height,
  scale,
  images,
  found,
  pictureRuns,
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
  check,
  checkEdge,
  typing,
  onTyping,
}: {
  outline: SlideOutline;
  slide: SlideDrawing;
  width: number;
  height: number;
  scale: number;
  images: ReadonlyMap<string, string | null>;
  found: Found | null;
  /** The lines read from the pictures on it (#5038). */
  pictureRuns?: readonly ScannedRun[];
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
  check: DeckCheck | null;
  /** The furthest left a check's mark goes. */
  checkEdge: number;
  /** A text of the deck is being typed in, on any slide. */
  typing: boolean;
  onTyping?: (typing: boolean) => void;
}) {
  const t = useT();
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const given = useRef(setElement);
  given.current = setElement;
  const attach = useCallback((element: HTMLElement | null) => {
    given.current(element);
    setFrame(element);
  }, []);
  const sheet = useRef<HTMLDivElement>(null);
  const step = useContext(QuoteStepContext);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const checked = check?.slides.get(slide.number);
  const slideRanges = useMemo(
    () => withCheckRanges(found?.where === "slide" ? found.ranges : null, checked?.text),
    [found, checked],
  );
  const notesRanges = useMemo(
    () =>
      withCheckRanges(
        found?.where === "notes" ? found.ranges : found?.where === "slide" ? found.notes : null,
        checked?.notes,
      ),
    [found, checked],
  );

  // The mark sits in the gutter, level with the quote's first line, or the slide's top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again as the slide scales or its notes open
  useLayoutEffect(() => {
    if (!frame || !mark || !found) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = frame.querySelector(CURRENT_QUOTE);
      const top = sheet.current ? sheet.current.offsetTop + 8 : 0;
      setMarkTop(first ? markTopFor(first, frame) : top);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, mark, found, scale, notesOpen, step]);

  return (
    <article
      ref={attach}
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
        data-slide-sheet=""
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
              onTyping={onTyping}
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
        {pictureRuns && (
          <PictureWords runs={pictureRuns} width={width * scale} height={height * scale} />
        )}
        {pictureRuns && found?.where === "slide" && (
          <PictureLines runs={pictureRuns} ranges={found.ranges} />
        )}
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
      {check && checked && (
        <SlideCheckMarks
          check={check}
          slide={checked}
          frame={frame}
          drawn={`${scale}:${notesOpen}`}
          edge={checkEdge}
          editable={editing !== null}
          inert={typing}
        />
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
