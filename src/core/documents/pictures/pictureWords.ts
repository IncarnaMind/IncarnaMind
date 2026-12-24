/** The words read on a Document's pictures, as its Units and Passages hold them (#5038). Pure. */
import { FiguresNotRead, readFigures } from "../../../shared/figures";
import { ownPart, pictureTextOf } from "../../../shared/pictureText";
import type { Anchor, UnitFigure } from "../../../shared/units";
import type { RecognizedLine } from "../../adapters";
import type { PictureCrop } from "../formats/drawnPicture";
import { buildPassagesWithKeywords } from "../ownText";
import type { PageText } from "../passages";
import type { ProcessedPassage } from "../processing";
import { readingOrder, scannedUnit } from "../scan/layout";
import type { DocumentPicture, TextBox } from "./found";

/** A picture's words, each line with its box on the page or slide where that is known. */
export interface PictureWords {
  source: string;
  reader: string;
  text: string;
  lines: Omit<Anchor, "target">[];
  unsure: [number, number][];
}

const middleOf = ({ quad }: RecognizedLine): [number, number] => [
  quad.reduce((sum, [x]) => sum + x, 0) / quad.length,
  quad.reduce((sum, [, y]) => sum + y, 0) / quad.length,
];

const WHOLE: PictureCrop = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * In a line lower than this, in the picture's own pixels, the reader takes a digit for another and
 * is sure of it in 1 of 14 figures; from here up in 1 of 230, in tables at falling sizes (#5038).
 */
const LEAST_SURE_HEIGHT = 16;

const isTooLow = ({ quad }: RecognizedLine, detail: number): boolean => {
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  const side = (from: readonly number[], to: readonly number[]) =>
    Math.hypot((to[0] ?? 0) - (from[0] ?? 0), (to[1] ?? 0) - (from[1] ?? 0));
  const height = (side(topLeft, bottomLeft) + side(topRight, bottomRight)) / 2;
  return height * detail < LEAST_SURE_HEIGHT;
};

/** What stands after a number and doesn't say what it is of, beside the units `readFigures` reads. */
const UNIT_AFTER =
  /(?<=\p{Nd})\s*(?:\p{Script=Latin}|(?:second|minute|hour|day|week|month|year)s?|[年月日号时分秒天周岁]|分钟|小时|个月)(?!\p{L})/giu;

/** The figures of a row with their units; none where they can't be read, so that its letters count. */
function figuresOf(text: string): { start: number; end: number }[] {
  try {
    return readFigures(text, { dates: true });
  } catch (error) {
    if (error instanceof FiguresNotRead) return [];
    throw error;
  }
}

/** Whether a row is figures alone: a chart's, with their labels on other rows. */
function hasNoLabel(row: readonly RecognizedLine[]): boolean {
  const text = row.map((line) => line.text.replace(UNIT_AFTER, "")).join("\t");
  const inFigure = figuresOf(text);
  return ![...text.matchAll(/\p{L}/gu)].some(
    ({ index }) => !inFigure.some(({ start, end }) => index >= start && index < end),
  );
}

const withFiguresUnsure = (line: RecognizedLine): RecognizedLine => ({
  ...line,
  characters: line.characters.map((character) =>
    /\p{Nd}/u.test(character.text) ? { ...character, confidence: 0 } : character,
  ),
});

/**
 * With every figure to be compared with the picture marked unsure: one in a line too low to be sure
 * of, or with no word on its row to say what it is of. `detail`: the picture's own pixels to one read.
 */
const withDoubtfulFigures = (
  rows: readonly (readonly RecognizedLine[])[],
  detail: number,
): RecognizedLine[] =>
  rows.flatMap((row) => {
    const unlabelled = hasNoLabel(row);
    return row.map((line) =>
      unlabelled || isTooLow(line, detail) ? withFiguresUnsure(line) : line,
    );
  });

/** The lines its file shows of a picture: those in a part it cuts off are left out. */
function shownLines(
  lines: readonly RecognizedLine[],
  { width, height }: { width: number; height: number },
  { left, top, right, bottom }: PictureCrop,
): RecognizedLine[] {
  return lines.filter((line) => {
    const [x, y] = middleOf(line);
    return (
      x >= left * width &&
      x <= (1 - right) * width &&
      y >= top * height &&
      y <= (1 - bottom) * height
    );
  });
}

/** Without the rows that are the page's own text over or beside the picture, which it has already. */
function withoutOwnText(
  lines: readonly RecognizedLine[],
  ownText: readonly TextBox[],
): RecognizedLine[][] {
  const isOwn = (line: RecognizedLine) => {
    const [x, y] = middleOf(line);
    return ownText.some(
      (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
    );
  };
  return readingOrder(lines).filter((row) => !row.every(isOwn));
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase();

const IN_WORD = /[\p{L}\p{N}]/u;

/**
 * Tells whether words stand in `text`, however it is spaced, and whole: "Crane hire $31" isn't in
 * "Crane hire $315", nor "fee" in "coffee".
 */
function wordsIn(text: string): (words: string) => boolean {
  const own = plain(text);
  const figures = figuresOf(own);
  const isInside = (at: number) =>
    (IN_WORD.test(own.charAt(at - 1)) && IN_WORD.test(own.charAt(at))) ||
    figures.some(({ start, end }) => at > start && at < end);
  const places = [...own.matchAll(/\S/g)].map(({ index }) => index);
  const unspaced = own.replace(/\s+/g, "");
  return (words) => {
    const sought = plain(words).replace(/\s+/g, "");
    if (sought === "") return true;
    for (let at = unspaced.indexOf(sought); at !== -1; at = unspaced.indexOf(sought, at + 1)) {
      const start = places[at] ?? 0;
      const last = places[at + sought.length - 1] ?? start;
      if (!isInside(start) && !isInside(last + 1)) return true;
    }
    return false;
  };
}

/** What was read on a picture, as its Unit is to hold it: `beside` is the Unit's own text. */
export function wordsOf(
  picture: DocumentPicture & { ownText?: readonly TextBox[]; ownPixels?: number },
  read: { lines: readonly RecognizedLine[]; width: number; height: number },
  reader: string,
  beside: string,
): PictureWords {
  const { source, place, crop = WHOLE, ownPixels = Infinity } = picture;
  const detail = Math.min(1, Math.sqrt(ownPixels / (read.width * read.height)));
  const rows = withoutOwnText(shownLines(read.lines, read, crop), picture.ownText ?? []);
  const lines = withDoubtfulFigures(rows, detail);
  const { text, anchors, label } = scannedUnit(picture.unit, lines, read, reader);
  const isBeside = wordsIn(beside);
  // As a whole too: a paragraph's rows break off in the middle of its words, in Chinese always.
  if (isBeside(text) || text.split("\n").every(isBeside))
    return { source, reader, text: "", lines: [], unsure: [] };
  const along = (share: number, from: number, to: number) =>
    Math.min(Math.max((share - from) / (1 - from - to), 0), 1);
  const onPage = (quad: readonly number[]) =>
    place &&
    quad.map((share, index) =>
      index % 2 === 0
        ? place.left + along(share, crop.left, crop.right) * place.width
        : place.top + along(share, crop.top, crop.bottom) * place.height,
    );
  return {
    source,
    reader,
    text,
    lines: (anchors ?? []).map(({ start, end, quad }) => {
      const placed = quad && onPage(quad);
      return { start, end, ...(placed && { quad: placed.map((each) => Number(each.toFixed(4))) }) };
    }),
    unsure: label?.scan?.unsure ?? [],
  };
}

/** A Unit with the words of its pictures after its own text, in place of any it had. */
export function withPictures<Unit extends PageText>(
  unit: Unit,
  pictures: readonly PictureWords[],
): Unit {
  const own = ownPart(unit);
  const anchors: Anchor[] = [...(own.anchors ?? [])];
  let { text } = own;
  const figures = pictures.map(({ source, reader, text: words, lines, unsure }, index) => {
    const number = index + 1;
    if (words !== "") {
      if (text !== "") text += "\n";
      const start = text.length;
      text += words;
      anchors.push({ start, end: text.length, target: `figure${number}` });
      for (const [at, line] of lines.entries()) {
        anchors.push({
          ...line,
          start: start + line.start,
          end: start + line.end,
          target: `figure${number}.line${at + 1}`,
        });
      }
      unsure = unsure.map(([from, to]) => [start + from, start + to]);
    }
    const figure: UnitFigure = { number, source, reader, ...(unsure.length > 0 && { unsure }) };
    return figure;
  });
  return {
    ...own,
    text,
    label: { ...own.label, figures, picturesFrom: own.text.length },
    anchors: anchors.length > 0 ? anchors : null,
  };
}

/** The words a Unit holds of its pictures, as `withPictures` takes them. */
export function picturesOf(unit: PageText): PictureWords[] {
  return (unit.label?.figures ?? []).map(({ number, source = "", reader, unsure = [] }) => {
    const whole = unit.anchors?.find(({ target }) => target === `figure${number}`);
    const start = whole?.start ?? 0;
    const inside = `figure${number}.line`;
    return {
      source,
      reader,
      text: whole ? unit.text.slice(start, whole.end) : "",
      lines: (unit.anchors ?? [])
        .filter(({ target }) => target.startsWith(inside))
        .map(({ target: _, ...line }) => ({
          ...line,
          start: line.start - start,
          end: line.end - start,
        })),
      unsure: unsure.map(([from, to]) => [from - start, to - start]),
    };
  });
}

/** The Passages of a Unit's pictures, their own: `position` is that of the first. */
export function picturePassages(unit: PageText, position: number): ProcessedPassage[] {
  const text = pictureTextOf(unit);
  if (text === "") return [];
  return buildPassagesWithKeywords([{ page: unit.page, text }]).map((passage) => ({
    ...passage,
    position: position + passage.position,
    windowFrom: position + passage.windowFrom,
    windowTo: position + passage.windowTo,
  }));
}
