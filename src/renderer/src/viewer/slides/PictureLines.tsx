import { Fragment, useContext } from "react";
import { type QuoteRange, QuoteStepContext, quoteClass, quoteIndexProps } from "../quoteSteps";
import { lineBox, runShape, type ScannedRun } from "../scannedText";
import { pictureLineKey } from "./pieces";

/**
 * The words read from the pictures on a slide, unseen over their lines, so that Find finds them
 * where they are drawn. They aren't selected with the slide's own text, which a quote is of.
 */
export function PictureWords({
  runs,
  width,
  height,
}: {
  runs: readonly ScannedRun[];
  /** The slide's size as drawn. */
  width: number;
  height: number;
}) {
  return (
    <div className="slide-picture-words" data-picture-words="" data-quote-skip="" aria-hidden>
      {runs.map((run, index) => {
        const { left, top, lineHeight, scaleX, angle } = runShape(run, width, height);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a picture's lines never reorder
          <Fragment key={index}>
            <span
              style={{
                left,
                top,
                fontSize: lineHeight,
                transform: `rotate(${angle}rad) scaleX(${scaleX})`,
              }}
            >
              {run.text}
            </span>
            {run.breakAfter && <br />}
          </Fragment>
        );
      })}
    </div>
  );
}

/** A quote read from a picture on a slide, washed over its lines in the picture (#5038). */
export function PictureLines({
  runs,
  ranges,
}: {
  runs: readonly ScannedRun[];
  ranges: ReadonlyMap<string, QuoteRange[]>;
}) {
  const step = useContext(QuoteStepContext);
  return runs.flatMap((run, index) =>
    (ranges.get(pictureLineKey(index)) ?? []).map((range) => {
      const line = { start: 0, end: run.text.trimEnd().length, quad: run.quad };
      const box = lineBox(line, range.start, range.end);
      return (
        box && (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a picture's lines never reorder
            key={`${index}:${range.start}:${range.quote ?? 0}`}
            data-testid="viewer-slide-picture-line"
            data-quote-highlight=""
            {...quoteIndexProps(range.quote)}
            aria-hidden
            className={`quote-highlight quote-highlight--picture${quoteClass(range.quote, step)}`}
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
          />
        )
      );
    }),
  );
}
