/** What a check leaves unread of a file, told to the User beside what it found (#4992). */
import { isPrintedName, type UnitText } from "../../../shared/units";
import type { FileUnread, UnreadPicture } from "../../../shared/verification";
import type { SlideOutline } from "../../documents/formats/pptx";
import { couldHoldAChart, type DrawnPage } from "../../documents/largePictures";
import type { FileShapes, WordCheckSource } from "./fileShapes";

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
  const printed: Record<string, string> = {};
  const pictures: number[] = [];
  for (const { page, kind, label, text } of units) {
    if (kind !== "page" || page === null) continue;
    const shown = drawn.get(page);
    if (label?.scan?.unread || (text.trim() === "" && (label?.pending || shown?.drawn))) {
      pages.push(page);
      const name = label?.printed;
      if (isPrintedName(name) && name !== String(page)) printed[page] = name;
    } else if (shown && !label?.scan) pictures.push(...Array(shown.pictures).fill(page));
  }
  return {
    pages,
    ...(Object.keys(printed).length > 0 && { printed }),
    pictures: onPages(pictures),
  };
}

export async function leftUnreadOf(
  options: Pick<FileShapes, "readDrawnPages">,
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
  const readFromPictures = units.flatMap(({ page, label, text }) =>
    page !== null && label?.scan && !label.scan.unread && text.trim() !== "" ? [page] : [],
  );
  return unreadOfPdf(units, await options.readDrawnPages(documentId, new Set(readFromPictures)));
}
