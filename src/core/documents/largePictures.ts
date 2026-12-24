/**
 * What a file's pages show that no check reads (#4992): the pictures large enough to hold a chart
 * and drawn once, and a PDF's pages that are drawn and hold no text.
 */
import { createSliceYielder } from "../sliceYielder";
import { loadPdfJs, pdfjsDataUrls } from "./pdfjs";
import { typedOnto } from "./pdfTypedText";
import { type DrawnPicture, drawnOn } from "./scan/pages";

/** A picture's sides, as shares of its page's or slide's. */
export interface PictureShares {
  width: number;
  height: number;
}

// Measured on reports in both languages: their charts take 7% to 13% of a page, their logos, rules
// and formulas 3% at most.
const MIN_AREA = 1 / 20;
const MIN_SIDE = 1 / 10;
/** A PDF's picture that fills its page is the page's background, or a scan under its own text. */
export const FILLS = 0.9;
/** A page with no text and this many lines or shapes is drawn, not blank. */
const DRAWN_SHAPES = 20;

export const couldHoldAChart = ({ width, height }: PictureShares): boolean =>
  width * height >= MIN_AREA && width >= MIN_SIDE && height >= MIN_SIDE;

/** What a PDF's page draws besides its text. */
export interface DrawnPage {
  /** Its pictures that could hold a chart, without one that other pages show too. */
  pictures: number;
  /** Whether it draws enough to say something with no text on it. */
  drawn: boolean;
  /** The text boxes and stamps put on it, without one that other pages show too (#5099). */
  textBoxes: number;
}

/**
 * A PDF's pages by what they draw, without those `leftOut`: pdf.js decodes each picture of a page
 * to list them, which takes seconds over a long scan. Throws if it can't be opened.
 */
export async function pdfDrawnPages(
  bytes: Uint8Array,
  leftOut: ReadonlySet<number>,
  password?: string,
): Promise<Map<number, DrawnPage>> {
  const { getDocument, OPS } = await loadPdfJs();
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    ...pdfjsDataUrls(),
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const pages = new Map<number, { large: DrawnPicture[]; shapes: number; typed: string[] }>();
    const yieldNow = createSliceYielder();
    for (let number = 1; number <= document.numPages; number++) {
      if (leftOut.has(number)) continue;
      await yieldNow();
      const page = await document.getPage(number);
      const { pictures, shapes } = await drawnOn(page, OPS);
      const typed = await typedOnto(page, OPS);
      page.cleanup();
      pages.set(number, { large: pictures.filter(couldHoldAChart), shapes, typed });
    }
    const repeated = repeatedPictures([...pages.values()].map(({ large }) => large));
    const typedOn = new Map<string, number>();
    for (const { typed } of pages.values())
      for (const words of new Set(typed)) typedOn.set(words, (typedOn.get(words) ?? 0) + 1);
    return new Map(
      [...pages].map(([number, { large, shapes, typed }]) => [
        number,
        {
          pictures: large.filter(
            (picture) => !repeated(picture) && picture.width * picture.height < FILLS,
          ).length,
          drawn: large.length > 0 || shapes >= DRAWN_SHAPES,
          textBoxes: typed.filter((words) => typedOn.get(words) === 1).length,
        },
      ]),
    );
  } finally {
    await task.destroy();
  }
}

/**
 * Whether a picture stands on more than one page. pdf.js names a picture anew on each page until
 * it has met it a few times, and only then keeps one name for it ("g_…"), so the pages before are
 * told by the picture's own size in pixels.
 */
export function repeatedPictures(
  pages: readonly (readonly Pick<DrawnPicture, "name" | "pixels">[])[],
): (picture: Pick<DrawnPicture, "name" | "pixels">) => boolean {
  const shared = new Set(
    pages
      .flat()
      .filter(({ name }) => name.startsWith("g_"))
      .map(({ pixels }) => pixels),
  );
  return ({ name, pixels }) => name.startsWith("g_") || (pixels !== "" && shared.has(pixels));
}
