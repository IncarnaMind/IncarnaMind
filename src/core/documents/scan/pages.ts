/**
 * Which pages of a PDF are scans, and their pictures (#397). Runs in the
 * processing worker, on the PDF pdf.js has open for its text.
 *
 * A page is read from its picture when it has too little text for its size
 * and pictures cover most of it: a scan, or a scan with a stamp or a page
 * number on it. A page of text is left as it is; so is a blank page, or a
 * drawing with no picture in it. A scan that already has a text layer
 * (scanned and recognised by the scanner) is a page of text.
 */
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { PagePicture } from "../../adapters";
import type { PdfJs } from "../pdfjs";
import { type ColouredInk, colouredInkOf } from "./inkedWords";

/**
 * Fewer characters than this on an A4 page is too little text; a smaller page needs fewer, in
 * proportion, but a larger one no more: a slide's size in points is a screen's, not paper's, and a
 * scan's stamp or page number is no longer on a larger page (#3289).
 */
export const MIN_PAGE_TEXT = 100;
/** Pictures must cover at least this share of a page for it to be read as a scan. */
export const MIN_PICTURE_SHARE = 0.5;
/** Pages are drawn for reading at this resolution, in dots per inch… */
export const READING_DPI = 200;
/** …but no larger than this on their longer side, in pixels. */
export const MAX_PICTURE_SIDE = 3000;

/** An A4 page's area, in PDF points. */
const A4_AREA = 595 * 842;

type Matrix = [number, number, number, number, number, number];

const multiply = (m: Matrix, n: readonly number[]): Matrix => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = n;
  return [
    a * m[0] + b * m[2],
    a * m[1] + b * m[3],
    c * m[0] + d * m[2],
    c * m[1] + d * m[3],
    e * m[0] + f * m[2] + m[4],
    e * m[1] + f * m[3] + m[5],
  ];
};

/** The area a picture covers, drawn through this matrix: it fills the unit square. */
const area = (m: Matrix) => Math.abs(m[0] * m[3] - m[1] * m[2]);

/** The transforms of a grouped picture's entries, each drawn as its own picture. */
const entryTransforms = (entries: unknown): number[][] =>
  Array.isArray(entries)
    ? entries.flatMap((entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        "transform" in entry &&
        Array.isArray(entry.transform)
          ? [entry.transform as number[]]
          : [],
      )
    : [];

/** The placements of a repeated picture: its matrix at each position (x, y pairs). */
const placements = (scale: number[], positions: unknown): number[][] => {
  if (!positions || typeof positions !== "object" || !("length" in positions)) return [];
  const xy = Array.from(positions as ArrayLike<number>);
  const out: number[][] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) out.push([...scale, xy[i] ?? 0, xy[i + 1] ?? 0]);
  return out;
};

/** A picture as a page draws it. */
export interface DrawnPicture {
  /** What tells it from the file's others (see `pictureObjects`). */
  object: string;
  /** Its sides as it shows on the page, as shares of the page's. */
  width: number;
  height: number;
}

/** Calls `picture` with each picture of the page, where it is drawn; returns how many shapes it draws. */
export async function eachPicture(
  page: Pick<PDFPageProxy, "getOperatorList">,
  ops: PdfJs["OPS"],
  picture: (matrix: Matrix, args: readonly unknown[]) => void,
): Promise<number> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const stack: Matrix[] = [];
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  let shapes = 0;
  const pictures = new Set<number>([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintImageMaskXObject,
  ]);
  fnArray.forEach((op, index) => {
    const args = argsArray[index] as unknown[] | null;
    // pdf.js draws runs of small pictures as one group, and one picture drawn again and
    // again as a repeat: a scan in strips comes this way, so each is counted where it's drawn.
    let drawn: number[][] = [];
    if (op === ops.save) stack.push(matrix);
    else if (op === ops.restore) matrix = stack.pop() ?? matrix;
    else if (op === ops.transform && Array.isArray(args))
      matrix = multiply(matrix, args as number[]);
    else if (op === ops.paintFormXObjectBegin) {
      stack.push(matrix);
      const formMatrix = Array.isArray(args) ? args[0] : null;
      if (Array.isArray(formMatrix)) matrix = multiply(matrix, formMatrix as number[]);
    } else if (op === ops.paintFormXObjectEnd) matrix = stack.pop() ?? matrix;
    else if (pictures.has(op)) picture(matrix, args ?? []);
    else if (op === ops.constructPath) shapes++;
    else if (op === ops.paintInlineImageXObjectGroup && Array.isArray(args))
      drawn = entryTransforms(args[1]);
    else if (op === ops.paintImageMaskXObjectGroup && Array.isArray(args))
      drawn = entryTransforms(args[0]);
    else if (op === ops.paintImageXObjectRepeat && Array.isArray(args)) {
      const [, scaleX = 1, scaleY = 1, positions] = args as [unknown, number, number, unknown];
      drawn = placements([scaleX, 0, 0, scaleY], positions);
    } else if (op === ops.paintImageMaskXObjectRepeat && Array.isArray(args)) {
      const [, a = 1, b = 0, c = 0, d = 1, positions] = args as [
        unknown,
        number,
        number,
        number,
        number,
        unknown,
      ];
      drawn = placements([a, b, c, d], positions);
    }
    for (const transform of drawn) picture(multiply(matrix, transform), args ?? []);
  });
  return shapes;
}

const sidesOf = ({ view: [x0 = 0, y0 = 0, x1 = 0, y1 = 0] }: Pick<PDFPageProxy, "view">) => ({
  left: Math.min(x0, x1),
  bottom: Math.min(y0, y1),
  width: Math.abs(x1 - x0),
  height: Math.abs(y1 - y0),
});

/** How much of the page its pictures cover, from 0 to 1, as they are drawn (overlaps counted twice). */
export async function pictureShare(
  page: Pick<PDFPageProxy, "view" | "getOperatorList">,
  ops: PdfJs["OPS"],
): Promise<number> {
  const { width, height } = sidesOf(page);
  if (width * height === 0) return 0;
  let covered = 0;
  await eachPicture(page, ops, (matrix) => {
    covered += area(matrix);
  });
  return Math.min(1, covered / (width * height));
}

/**
 * The object of the file each of a page's pictures is, by what pdf.js calls it there: one picture
 * on several pages is one object, whatever pdf.js calls it on each. "" for a picture that stands in
 * the page's own instructions.
 */
export async function pictureObjects(
  page: Pick<PDFPageProxy, "objs" | "commonObjs">,
  names: Iterable<string>,
): Promise<(name: string) => string> {
  const objects = new Map<string, string>();
  for (const name of new Set(names)) {
    if (name === "") continue;
    // pdf.js keeps one it has met on several pages with the document, by one name from there on.
    const shared = name.startsWith("g_");
    const picture = await new Promise<{ ref?: unknown } | null>((resolve) => {
      (shared ? page.commonObjs : page.objs).get(name, resolve);
    });
    const ref = picture?.ref;
    objects.set(name, typeof ref === "string" ? ref : shared ? name : "");
  }
  return (name) => objects.get(name) ?? "";
}

/** The page's pictures, each by what of it stands on the page, and how many shapes the page draws. */
export async function drawnOn(
  page: Pick<PDFPageProxy, "view" | "getOperatorList" | "objs" | "commonObjs">,
  ops: PdfJs["OPS"],
): Promise<{ pictures: DrawnPicture[]; shapes: number }> {
  const sheet = sidesOf(page);
  const pictures: (Omit<DrawnPicture, "object"> & { name: string })[] = [];
  const within = (corners: readonly number[], from: number, size: number) => {
    const inside = corners.map((each) => Math.min(Math.max(each - from, 0), size));
    return size === 0 ? 0 : (Math.max(...inside) - Math.min(...inside)) / size;
  };
  const shapes = await eachPicture(page, ops, ([a, b, c, d, e, f], [name]) => {
    pictures.push({
      name: typeof name === "string" ? name : "",
      width: within([e, e + a, e + c, e + a + c], sheet.left, sheet.width),
      height: within([f, f + b, f + d, f + b + d], sheet.bottom, sheet.height),
    });
  });
  const objectOf = await pictureObjects(
    page,
    pictures.map(({ name }) => name),
  );
  return {
    pictures: pictures.map(({ name, ...at }) => ({ ...at, object: objectOf(name) })),
    shapes,
  };
}

/** How many characters of text a page has, spaces aside. */
const characters = (text: string) => text.replace(/\s+/g, "").length;

/** Whether a page is a scan to read (see the module comment). */
export async function isScanned(
  page: PDFPageProxy,
  text: string,
  ops: PdfJs["OPS"],
): Promise<boolean> {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
  const size = Math.abs((x1 - x0) * (y1 - y0));
  if (characters(text) >= MIN_PAGE_TEXT * Math.min(Math.max(size / A4_AREA, 0.25), 1)) return false;
  return (await pictureShare(page, ops)) >= MIN_PICTURE_SHARE;
}

/** How many characters a page shows, spaces aside, and how many it draws invisibly (mode 3). */
export async function shownCharacters(
  page: Pick<PDFPageProxy, "getOperatorList">,
  ops: PdfJs["OPS"],
): Promise<{ hidden: number; visible: number }> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const shows = new Set([
    ops.showText,
    ops.showSpacedText,
    ops.nextLineShowText,
    ops.nextLineSetSpacingShowText,
  ]);
  const count = { hidden: 0, visible: 0 };
  const kept: number[] = [];
  let mode = 0;
  fnArray.forEach((op, index) => {
    const args = argsArray[index] as unknown[] | null;
    if (op === ops.save || op === ops.paintFormXObjectBegin) kept.push(mode);
    else if (op === ops.restore || op === ops.paintFormXObjectEnd) mode = kept.pop() ?? mode;
    else if (op === ops.setTextRenderingMode && Array.isArray(args)) mode = Number(args[0]);
    else if (shows.has(op)) count[mode === 3 ? "hidden" : "visible"] += glyphsOf(args);
  });
  return count;
}

/** pdf.js gives shown text as its glyphs, with the gaps between them as numbers. */
const glyphsOf = (args: readonly unknown[] | null): number =>
  (args ?? [])
    .flat()
    .filter(
      (glyph) =>
        typeof glyph === "object" &&
        glyph !== null &&
        !("isSpace" in glyph && glyph.isSpace === true),
    ).length;

/** Whether the page draws text invisibly, as a recognizer's searchable layer does. */
export const invisibleText = async (
  page: Pick<PDFPageProxy, "getOperatorList">,
  ops: PdfJs["OPS"],
): Promise<boolean> => (await shownCharacters(page, ops)).hidden > 0;

/** pdf.js's Node canvas (@napi-rs/canvas), as much of it as reading needs. */
type Canvas = NonNullable<Parameters<PDFPageProxy["render"]>[0]["canvas"]> & {
  getContext(kind: "2d"): {
    getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
  };
};

/** The PDF document's own canvas factory (`PDFDocumentProxy.canvasFactory`). */
export interface CanvasFactory {
  create(width: number, height: number): { canvas: Canvas };
  destroy(surface: { canvas: Canvas }): void;
}

/** A picture as the model reads it, and what coloured ink it has, if any (see ./colouredInk). */
export interface ReadingPicture {
  picture: PagePicture;
  colouredInk: ColouredInk | null;
}

export function readingPicture(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): ReadingPicture {
  const picture = { width, height, pixels: greys(data) };
  return { picture, colouredInk: colouredInkOf(data, picture) };
}

/** A page drawn as it shows, turned as the PDF says, in shades of grey, for reading. */
export async function pagePicture(
  page: PDFPageProxy,
  factory: CanvasFactory,
): Promise<ReadingPicture> {
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(
    READING_DPI / 72,
    MAX_PICTURE_SIDE / Math.max(natural.width, natural.height, 1),
  );
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const surface = factory.create(width, height);
  try {
    await page.render({ canvas: surface.canvas, viewport, background: "white" }).promise;
    const context = surface.canvas.getContext("2d");
    if (!context) throw new Error("The page couldn't be drawn.");
    const { data } = context.getImageData(0, 0, width, height);
    return readingPicture(data, width, height);
  } finally {
    factory.destroy(surface);
  }
}

function greys(data: Uint8ClampedArray): Uint8Array {
  const pixels = new Uint8Array(data.length / 4);
  for (let index = 0; index < pixels.length; index++) {
    pixels[index] = Math.round(
      0.299 * (data[index * 4] as number) +
        0.587 * (data[index * 4 + 1] as number) +
        0.114 * (data[index * 4 + 2] as number),
    );
  }
  return pixels;
}
