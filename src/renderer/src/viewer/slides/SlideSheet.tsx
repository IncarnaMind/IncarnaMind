import { useContext, useLayoutEffect, useMemo, useState } from "react";
import type { SlideOutline } from "../../../../core/documents/formats/pptx";
import { findQuoteInPieces, type TextRange } from "../../../../shared/quoteMatch";
import { useT } from "../../i18n";
import { HighlightedText } from "../highlightedText";
import { CitationMark, marginRoom, markTopFor, type QuoteMark } from "../quoteMark";
import { CURRENT_QUOTE, type QuoteRange, QuoteStepContext } from "../quoteSteps";
import { type DeckCheck, SlideCheckMarks } from "./slideCheck";
import { withCheckRanges } from "./slidePlaces";
import { shownStrings } from "./slideStrings";

/**
 * Where a quote is in an outline sheet: its highlighted parts, by the id of
 * the string they are in. A chart's figures are matched as the check matches
 * a slide's, however their thousands are written when the quote isn't found as it is.
 */
export function findInOutline(slide: SlideOutline, quote: string): Map<string, TextRange[]> | null {
  const shown = shownStrings(slide).filter((each) => each.text);
  const found = findQuoteInPieces(
    shown.map((each) => ({ text: each.text, breakAfter: true })),
    quote,
    { numbers: "if-needed" },
  );
  if (!found) return null;
  const byId = new Map<string, TextRange[]>();
  for (const part of found) {
    const id = shown[part.piece]?.id;
    if (id === undefined) continue;
    byId.set(id, [...(byId.get(id) ?? []), { start: part.start, end: part.end }]);
  }
  return byId;
}

/** A slide as an outline sheet: its number, title, text, tables, charts' figures, images and notes. */
export function SlideSheet({
  slide,
  images,
  ranges: found,
  mark,
  width,
  setElement,
  check,
  checkEdge,
  typing,
}: {
  slide: SlideOutline;
  images: ReadonlyMap<string, string | null>;
  ranges: Map<string, QuoteRange[]> | null;
  mark: QuoteMark | null;
  /** In a drawn deck, the width of its slides. */
  width: number | undefined;
  setElement(element: HTMLElement | null): void;
  check: DeckCheck | null;
  /** The furthest left a check's mark goes. */
  checkEdge: number;
  /** A text of the deck is being typed in, on any slide. */
  typing: boolean;
}) {
  const t = useT();
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const step = useContext(QuoteStepContext);
  const [markTop, setMarkTop] = useState<number | null>(null);
  const [markRoom, setMarkRoom] = useState(0);
  const checked = check?.slides.get(slide.number);
  const ranges = useMemo(() => withCheckRanges(found, checked?.text), [found, checked]);
  const text = (id: string, value: string) => (
    <HighlightedText text={value} ranges={ranges?.get(id)} />
  );

  // The mark sits beside the quote's first line, wherever the slide wraps it, or at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again when the highlight moves
  useLayoutEffect(() => {
    if (!column || !mark) {
      setMarkTop(null);
      return;
    }
    const place = () => {
      const first = column.querySelector(CURRENT_QUOTE);
      setMarkTop(first ? markTopFor(first, column) : 0);
      setMarkRoom(marginRoom(column));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(column);
    return () => observer.disconnect();
  }, [column, mark, ranges, step]);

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
      <div ref={setColumn} className="relative">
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
                aria-label={image.alt || t("editor.picture.open")}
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
        {check && checked && (
          <SlideCheckMarks
            check={check}
            slide={checked}
            frame={column}
            drawn={width}
            edge={checkEdge}
            editable={false}
            inert={typing}
          />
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
