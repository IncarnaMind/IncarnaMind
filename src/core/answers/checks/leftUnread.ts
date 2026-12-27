/** What a check leaves unread of a file, told to the User beside what it found (#4992). */
import { isPrintedName, type UnitText } from "../../../shared/units";
import type { FilePlaces, FileUnread, UnreadPicture } from "../../../shared/verification";
import type { Document } from "../../api";
import type { SlideOutline } from "../../documents/formats/pptx";
import { couldHoldAChart, type DrawnPage } from "../../documents/largePictures";
import type { FileShapes, WordCheckSource } from "./fileShapes";

const onPages = (pages: readonly number[]): UnreadPicture[] =>
  pages.map((page) => ({ page, words: "" }));

const placesOn = (
  page: number | null,
  counts: Partial<Record<FilePlaces["kind"], number | undefined>>,
): FilePlaces[] =>
  Object.entries(counts).flatMap(([kind, count = 0]) =>
    count > 0 ? [{ kind: kind as FilePlaces["kind"], page, count }] : [],
  );

/** A deck's large pictures, without one that stands on several slides: a logo, a background. */
function unreadOfSlides(
  slides: readonly SlideOutline[],
  unreadParts: Document["unreadParts"],
): FileUnread {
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
    places: [
      ...placesOn(null, { slideFooter: unreadParts?.slideFooters ? 1 : 0 }),
      ...slides.flatMap(({ number, unread }) =>
        placesOn(number, { chart: unread?.charts, textBox: unread?.textBoxes }),
      ),
    ],
  };
}

/** A Word file's, each by the words nearest it. */
const unreadOfWord = (
  pictures: readonly string[],
  unreadParts: Document["unreadParts"],
): FileUnread => ({
  pages: [],
  pictures: pictures.map((words) => ({ page: null, words })),
  ...((unreadParts?.headers || unreadParts?.footers) && {
    places: placesOn(null, {
      header: unreadParts?.headers ? 1 : 0,
      footer: unreadParts?.footers ? 1 : 0,
    }),
  }),
});

/**
 * A PDF's pages with no text to read, a scan that wasn't read among them, and the pictures of the
 * others. A page read from its picture is read, so nothing on it is named; a blank one says nothing.
 */
function unreadOfPdf(
  units: readonly UnitText[],
  drawn: ReadonlyMap<number, DrawnPage> | null,
): FileUnread {
  const pages: number[] = [];
  const printed: Record<string, string> = {};
  const pictures: number[] = [];
  const places: FilePlaces[] = [];
  for (const { page, kind, label, text } of units) {
    if (kind !== "page" || page === null) continue;
    const shown = drawn?.get(page);
    if (label?.scan?.unread || (text.trim() === "" && (label?.pending || shown?.drawn))) {
      pages.push(page);
      const name = label?.printed;
      if (isPrintedName(name) && name !== String(page)) printed[page] = name;
    } else if (shown && !label?.scan) {
      pictures.push(...Array(shown.pictures).fill(page));
      places.push(...placesOn(page, { textBox: shown.textBoxes }));
    }
  }
  return {
    pages,
    ...(Object.keys(printed).length > 0 && { printed }),
    pictures: onPages(pictures),
    places,
    ...(drawn === null && { lookAgain: true }),
  };
}

/**
 * What the reading of a workbook or a CSV file left out, and what stands over the cells of its
 * sheets (#5099). A sheet's page is its Unit's; one with no Unit has nothing to show.
 */
async function unreadOfSheets(
  options: Pick<FileShapes, "readSheetsLeftOut">,
  { id, kind, unreadParts }: UnreadDocument,
  units: readonly UnitText[],
): Promise<FileUnread> {
  const pageOf = (name: string) =>
    units.find(({ label }) => (label?.sheet ?? "") === name)?.page ?? null;
  const {
    hiddenSheets = [],
    chartSheets = [],
    sheetsNotRead = [],
    damagedSheets = [],
    rowsCut = [],
    notWorkedFormulas = 0,
  } = unreadParts ?? {};
  const over = kind === "xlsx" ? await options.readSheetsLeftOut(id, new Set(hiddenSheets)) : [];
  const damaged = new Set([
    ...damagedSheets,
    ...(over ?? []).flatMap(({ sheet, damaged }) => (damaged ? [sheet] : [])),
  ]);
  return {
    pages: [],
    pictures: onPages(
      (over ?? []).flatMap((each) => Array(each.pictures).fill(pageOf(each.sheet))),
    ),
    places: [
      ...placesOn(null, {
        hiddenSheet: hiddenSheets.length,
        chartSheet: chartSheets.length,
        unworkedFormula: notWorkedFormulas,
      }),
      ...sheetsNotRead.flatMap((name) => placesOn(pageOf(name), { sheet: 1 })),
      ...[...damaged].flatMap((name) => placesOn(pageOf(name), { damagedSheet: 1 })),
      ...rowsCut.map(
        ({ sheet, from }): FilePlaces => ({
          kind: "rows",
          page: pageOf(sheet),
          count: 1,
          row: from,
        }),
      ),
      ...(over ?? []).flatMap((each) =>
        placesOn(pageOf(each.sheet), {
          textBox: each.textBoxes,
          chart: each.charts,
          diagram: each.diagrams,
          cellNote: each.cellNotes,
        }),
      ),
    ],
    ...(over === null && { lookAgain: true }),
  };
}

type UnreadDocument = Pick<Document, "id" | "kind" | "unreadParts">;

export async function leftUnreadOf(
  options: Pick<FileShapes, "readDrawnPages" | "readSheetsLeftOut">,
  document: UnreadDocument,
  {
    slides,
    word,
    units = [],
  }: {
    slides?: readonly SlideOutline[] | null;
    word?: WordCheckSource | null;
    units: readonly UnitText[] | undefined;
  },
): Promise<FileUnread> {
  if (slides) return unreadOfSlides(slides, document.unreadParts);
  if (word)
    return unreadOfWord(
      word.pictures.map(({ words }) => words),
      document.unreadParts,
    );
  if (document.kind === "xlsx" || document.kind === "csv")
    return unreadOfSheets(options, document, units);
  const readFromPictures = units.flatMap(({ page, label, text }) =>
    page !== null && label?.scan && !label.scan.unread && text.trim() !== "" ? [page] : [],
  );
  return unreadOfPdf(units, await options.readDrawnPages(document.id, new Set(readFromPictures)));
}
