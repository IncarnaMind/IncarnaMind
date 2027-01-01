/**
 * A PDF's scanned pages in the viewer (#397): the text read from each page's
 * picture, laid over the picture line by line as a text layer of transparent
 * runs, as pdf.js lays a page's own text, so the text can be selected and a
 * quote washed where it is on the page. The words read from the pictures of a
 * page or slide with text of its own (#5038) are laid the same way.
 */
import { useEffect, useRef, useState } from "react";
import type { Document } from "../../../core/api";
import type { TextPiece } from "../../../shared/quoteMatch";
import { core } from "../core";
import { logCaught } from "../errorLog";

/** One run of a scanned page's text layer: a line read, and where its box is on the page. */
export interface ScannedRun {
  /** Its text, with the space or tab that follows it in the line's row. */
  text: string;
  /** Its box's corners as fractions of the page: top-left, top-right, bottom-right, bottom-left (x, y). */
  quad: readonly number[];
  breakAfter: boolean;
}

export interface ScannedPage {
  runs: ScannedRun[];
  /** The runs as pieces of text, for finding a quote across them (see `findQuoteInPages`). */
  pieces: TextPiece[];
  /** Read from pictures on a page or slide that has text of its own, not from the page as a whole. */
  beside: boolean;
}

/** A page's stored text and its lines' anchors as runs and pieces, in reading order. */
export function scannedPage(
  text: string,
  anchors: readonly { start: number; end: number; quad?: number[] }[],
  beside = false,
): ScannedPage {
  const runs: ScannedRun[] = [];
  const pieces: TextPiece[] = [];
  const lines = anchors.filter((anchor) => anchor.quad && anchor.quad.length === 8);
  lines.forEach((anchor, index) => {
    const next = lines[index + 1];
    const gap = text.slice(anchor.end, next ? next.start : text.length);
    const breakAfter = !next || gap.includes("\n");
    const run = text.slice(anchor.start, anchor.end) + (breakAfter ? "" : gap);
    runs.push({ text: run, quad: anchor.quad ?? [], breakAfter });
    pieces.push({ text: run, breakAfter });
  });
  return { runs, pieces, beside };
}

/**
 * The scanned pages of the Document's current version, by page number:
 * read again when its version or status changes, as once its pages are read, and when the core
 * tells of it again, as once its pictures are read (#5038).
 */
export function useScannedPages(document: Document | null): ReadonlyMap<number, ScannedPage> {
  const [pages, setPages] = useState<ReadonlyMap<number, ScannedPage>>(() => new Map());
  const id = document?.id ?? null;
  const contentHash = document?.contentHash ?? null;
  const told = document?.status === "ready" ? document : (document?.status ?? null);
  const shown = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as the core tells of it, as when its pages have been read
  useEffect(() => {
    if (!id) {
      shown.current = "";
      setPages((before) => (before.size === 0 ? before : new Map()));
      return;
    }
    let current = true;
    core.readScannedText(id).then(
      (scanned) => {
        if (!current) return;
        // The same pages again, or none, as in a PDF of text: nothing to draw again.
        const read = scanned.pages.length === 0 ? "" : JSON.stringify(scanned.pages);
        if (read === shown.current) return;
        shown.current = read;
        setPages(
          new Map(
            scanned.pages.map(
              ({ page, text, anchors, label }) =>
                [page, scannedPage(text, anchors, label?.picturesFrom !== undefined)] as const,
            ),
          ),
        );
      },
      // Without its scanned text, a page shows its picture, as before it was read.
      logCaught,
    );
    return () => {
      current = false;
    };
  }, [id, contentHash, told]);
  return pages;
}

/** A box on a page, as fractions of its width and height. */
export interface PageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The box around the part of a scanned line `from` to `to` of it covers, from the line's quad. */
export function lineBox(
  anchor: { start: number; end: number; quad?: readonly number[] },
  from: number,
  to: number,
): PageBox | null {
  const quad = anchor.quad;
  const length = anchor.end - anchor.start;
  if (!quad || quad.length < 8 || length <= 0) return null;
  const [topLeftX, topLeftY, topRightX, topRightY, , , bottomLeftX, bottomLeftY] = quad;
  if (
    topLeftX === undefined ||
    topLeftY === undefined ||
    topRightX === undefined ||
    topRightY === undefined ||
    bottomLeftX === undefined ||
    bottomLeftY === undefined
  )
    return null;
  const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction));
  const [start, end] = [clamp((from - anchor.start) / length), clamp((to - anchor.start) / length)];
  if (end <= start) return null;
  // The line's top and bottom edges run from its left corner to its right one.
  const corners: [number, number][] = [];
  for (const fraction of [start, end]) {
    corners.push([
      topLeftX + (topRightX - topLeftX) * fraction,
      topLeftY + (topRightY - topLeftY) * fraction,
    ]);
    corners.push([
      bottomLeftX + (topRightX - topLeftX) * fraction,
      bottomLeftY + (topRightY - topLeftY) * fraction,
    ]);
  }
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

let measuring: CanvasRenderingContext2D | null = null;

/** How wide `text` is at 100px in the sans-serif the runs are set in. */
function widthAt100(text: string): number {
  measuring ??= document.createElement("canvas").getContext("2d");
  if (!measuring) return text.length * 50;
  measuring.font = "100px sans-serif";
  return measuring.measureText(text).width || 1;
}

/**
 * How a run is laid over its line's box, on a page `width` by `height`: the height of its line, how
 * far it is stretched to the line's length in the sans-serif it is set in, and turned with it.
 */
export function runShape({ text, quad }: ScannedRun, width: number, height: number) {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, , , x3 = 0, y3 = 0] = quad;
  const length = Math.hypot((x1 - x0) * width, (y1 - y0) * height);
  const lineHeight = Math.max(1, Math.hypot((x3 - x0) * width, (y3 - y0) * height));
  return {
    left: `${x0 * 100}%`,
    top: `${y0 * 100}%`,
    lineHeight,
    scaleX: length / ((widthAt100(text.trimEnd()) * lineHeight) / 100),
    angle: Math.atan2((y1 - y0) * height, (x1 - x0) * width),
  };
}

/**
 * The page's text layer for its scanned text: a `textLayer` of transparent
 * runs, each over its line's box, sized as pdf.js sizes its own (in the
 * page's units, scaled by the layer's `--scale-factor`), turned with the line.
 * `width` and `height` are the page's size at scale 1.
 */
export function scannedTextLayer(
  page: ScannedPage,
  width: number,
  height: number,
): { container: HTMLDivElement; divs: HTMLElement[]; strings: string[] } {
  const container = document.createElement("div");
  container.className = "textLayer";
  const divs: HTMLElement[] = [];
  const strings: string[] = [];
  for (const run of page.runs) {
    const { left, top, lineHeight, scaleX, angle } = runShape(run, width, height);
    const span = document.createElement("span");
    span.textContent = run.text;
    span.style.left = left;
    span.style.top = top;
    span.style.fontFamily = "sans-serif";
    span.style.setProperty("--font-height", `${lineHeight}px`);
    span.style.setProperty("--rotate", `${angle}rad`);
    span.style.setProperty("--scale-x", String(scaleX));
    container.append(span);
    // A line's end, as pdf.js marks it in its own layer: what the User selects reads as the page's text.
    if (run.breakAfter) container.append(document.createElement("br"));
    divs.push(span);
    strings.push(run.text);
  }
  return { container, divs, strings };
}
