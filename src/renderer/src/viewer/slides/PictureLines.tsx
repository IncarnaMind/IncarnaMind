import { useContext } from "react";
import { type QuoteRange, QuoteStepContext, quoteClass, quoteIndexProps } from "../quoteSteps";
import { lineBox, type ScannedRun } from "../scannedText";
import { pictureLineKey } from "./pieces";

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
