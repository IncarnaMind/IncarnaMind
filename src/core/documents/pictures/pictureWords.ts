/** The words read on a Document's pictures, as its Units and Passages hold them (#5038). Pure. */
import { hasPictureText, ownPart, pictureTextOf } from "../../../shared/pictureText";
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
): RecognizedLine[] {
  const isOwn = (line: RecognizedLine) => {
    const [x, y] = middleOf(line);
    return ownText.some(
      (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
    );
  };
  return readingOrder(lines)
    .filter((row) => !row.every(isOwn))
    .flat();
}

const squeezed = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

/** What was read on a picture, as its Unit is to hold it: `beside` is the Unit's own text. */
export function wordsOf(
  picture: DocumentPicture & { ownText?: readonly TextBox[] },
  read: { lines: readonly RecognizedLine[]; width: number; height: number },
  reader: string,
  beside: string,
): PictureWords {
  const { source, place, crop = WHOLE } = picture;
  const lines = withoutOwnText(shownLines(read.lines, read, crop), picture.ownText ?? []);
  const { text, anchors, label } = scannedUnit(picture.unit, lines, read, reader);
  const own = squeezed(beside);
  if (text.split("\n").every((row) => own.includes(squeezed(row))))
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

/** Whether a Passage is of its Unit's pictures, not of the text its file has. */
export const isOfPictures = (
  passage: { text: string; pageFrom: number | null; pageTo: number | null },
  unit: PageText | undefined,
): boolean =>
  unit !== undefined &&
  hasPictureText(unit) &&
  passage.pageFrom === unit.page &&
  passage.pageTo === unit.page &&
  pictureTextOf(unit).includes(passage.text) &&
  !ownPart(unit).text.includes(passage.text);
