/** What a check leaves unread of a file, told to the User beside what it found (#4992). */
import type { UnitText } from "../../../shared/units";
import type { FileUnread, UnreadPicture } from "../../../shared/verification";
import type { SlideOutline } from "../../documents/formats/pptx";
import { couldHoldAChart, type DrawnPage } from "../../documents/largePictures";
import type { WordCheckSource } from "./fileShapes";

const onPages = (pages: readonly number[]): UnreadPicture[] =>
  pages.map((page) => ({ page, words: "" }));

/** A deck's large pictures, without one that stands on several slides: a logo, a background. */
function unreadOfSlides(slides: readonly SlideOutline[]): FileUnread {
  const slidesOf = new Map<string, Set<number>>();
  for (const { number, images } of slides)
    for (const { part } of images)
      slidesOf.set(part, (slidesOf.get(part) ?? new Set<number>()).add(number));
  return {
    pages: [],
    pictures: onPages(
      slides.flatMap(({ number, images }) =>
        images
          .filter(
            ({ part, place }) =>
              slidesOf.get(part)?.size === 1 && (place === null || couldHoldAChart(place)),
          )
          .map(() => number),
      ),
    ),
  };
}

/** A Word file's, each by the words nearest it. */
const unreadOfWord = (pictures: readonly string[]): FileUnread => ({
  pages: [],
  pictures: pictures.map((words) => ({ page: null, words })),
});

/**
 * A PDF's pages with no text to read, a scan that wasn't read among them, and the pictures of the
 * others. A page read from its picture is read, so nothing on it is named; a blank one says nothing.
 */
function unreadOfPdf(
  units: readonly UnitText[],
  drawn: ReadonlyMap<number, DrawnPage>,
): FileUnread {
  const pages: number[] = [];
  const pictures: number[] = [];
  for (const { page, kind, label, text } of units) {
    if (kind !== "page" || page === null) continue;
    const shown = drawn.get(page);
    if (label?.pending || label?.scan?.unread || (text.trim() === "" && shown?.drawn))
      pages.push(page);
    else if (shown && !label?.scan) pictures.push(...Array(shown.pictures).fill(page));
  }
  return { pages, pictures: onPages(pictures) };
}

export interface LeftUnreadOptions {
  /** What a PDF's pages draw besides their text; none for another kind of file, or when it can't be read again. */
  readDrawnPages(documentId: string): Promise<ReadonlyMap<number, DrawnPage>>;
}

export async function leftUnreadOf(
  options: LeftUnreadOptions,
  documentId: string,
  {
    slides,
    word,
    units = [],
  }: {
    slides: readonly SlideOutline[] | null;
    word: WordCheckSource | null;
    units: readonly UnitText[] | undefined;
  },
): Promise<FileUnread> {
  if (slides) return unreadOfSlides(slides);
  if (word) return unreadOfWord(word.pictures);
  return unreadOfPdf(units, await options.readDrawnPages(documentId));
}
