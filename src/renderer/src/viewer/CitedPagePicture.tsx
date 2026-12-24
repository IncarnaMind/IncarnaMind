import {
  type CSSProperties,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type DrawnPage, quoteBoxes } from "../../../shared/citedPage";
import { useT } from "../i18n";
import type { ViewerTarget } from "../store";
import { quotesOf } from "./citedPlace";
import { QuoteStepContext, quoteClass, quoteIndexProps } from "./quoteSteps";
import { type ScannedPage, scannedTextLayer } from "./scannedText";

/** A picture as a data URL the image shows. */
function dataUrlOf(page: DrawnPage): string {
  let binary = "";
  const chunk = 0x8000;
  for (let at = 0; at < page.data.length; at += chunk) {
    binary += String.fromCharCode(...page.data.subarray(at, at + chunk));
  }
  return `data:${page.type};base64,${btoa(binary)}`;
}

/** The words drawn on a saved page, as runs of a text layer over its picture. */
function drawnRuns(page: DrawnPage): ScannedPage {
  const runs = page.text.map(({ text, box }, index) => {
    const left = box.x / page.width;
    const right = (box.x + box.width) / page.width;
    const top = box.y / page.height;
    const bottom = (box.y + box.height) / page.height;
    const next = page.text[index + 1]?.box;
    const breakAfter = !next || next.y >= box.y + box.height / 2 || next.x < box.x;
    return { text, quad: [left, top, right, top, right, bottom, left, bottom], breakAfter };
  });
  return { runs, pieces: page.text, beside: false };
}

/**
 * The page saved when the Citation was made (#133), as it looked in the version
 * it quotes, with its quote washed where it was drawn. Its words are beside the
 * picture for a reader who can't see it (see `viewer-cited-says`).
 */
export function CitedPagePicture({
  page,
  target,
  name,
  textLayer,
}: {
  page: DrawnPage;
  target: ViewerTarget;
  name: string;
  /** Where its words are laid, transparent over the picture, for Find and copying. */
  textLayer: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const step = useContext(QuoteStepContext);
  const boxes = useMemo(() => {
    const quotes = quotesOf({ quote: target.quote, quotes: target.quotes });
    return quotes.flatMap((quote, index) =>
      (quoteBoxes(page, quote, target.citation?.location ?? null) ?? []).map((box) => ({
        ...box,
        quote: quotes.length > 1 ? index : undefined,
      })),
    );
  }, [page, target.quote, target.quotes, target.citation?.location]);
  const source = useMemo(() => dataUrlOf(page), [page]);
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setScale(element.clientWidth / page.width || 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page.width]);
  useLayoutEffect(() => {
    textLayer.current?.replaceChildren(
      scannedTextLayer(drawnRuns(page), page.width, page.height).container,
    );
  }, [page, textLayer]);
  return (
    <div
      ref={frame}
      data-testid="viewer-cited-picture"
      className="relative w-full"
      style={{ maxWidth: `${page.width}px` }}
    >
      <img
        data-testid="viewer-cited-page"
        src={source}
        alt={t("viewer.cited.picture", { name })}
        className="block h-auto w-full"
        draggable={false}
      />
      <div
        ref={textLayer}
        aria-hidden
        className="pdf-page-text absolute top-0 left-0 origin-top-left"
        style={
          {
            width: page.width * scale,
            height: page.height * scale,
            "--scale-factor": scale,
          } as CSSProperties
        }
      />
      {boxes.map((box, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: one box for each line of the quote, in order.
          key={index}
          data-quote-highlight=""
          {...quoteIndexProps(box.quote)}
          aria-hidden
          className={`quote-highlight quote-highlight--picture${quoteClass(box.quote, step)}`}
          style={{
            left: `${(box.x / page.width) * 100}%`,
            top: `${(box.y / page.height) * 100}%`,
            width: `${(box.width / page.width) * 100}%`,
            height: `${(box.height / page.height) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
