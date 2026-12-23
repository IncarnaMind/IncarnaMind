/**
 * A page with red ink on it, a company's stamp over a contract's figure, is looked at twice: as it
 * shows, and without its red (the picture's red channel, where red ink is as light as paper). The
 * second look only adds: the lines the ink hid, and a doubt about each word it reads otherwise.
 * Nothing the first look read goes away: in accounts a red figure is a negative one. Pure.
 */
import { isCjk } from "../../../shared/text";
import type { PagePicture, RecognizedLine } from "../../adapters";
import type { Point } from "./detect";
import { lineFrame } from "./recognize";

/** A page's picture without its red ink, and where that ink is (1, elsewhere 0). */
export interface RedInk {
  without: PagePicture;
  ink: PagePicture;
}

/** How much lighter than its grey a pixel's red is for it to be red ink: warm paper is up to 20. */
const RED_ENOUGH = 50;
/** Less of a page than this in red ink hides no line: a stamp 4 cm across is 0.5% of A4. */
const LEAST_INK = 0.0005;
/** Without its red a red word leaves a faint trace, which the second look can read: no ink is as dark. */
const DARK = 140;
/** A word in black ink darkens at least this share of its box. */
const DARK_SHARE = 0.02;
/** A line has ink on it when at least this share of its box is ink. */
const INK_ON_LINE = 0.002;

export function redInkOf(data: Uint8ClampedArray, picture: PagePicture): RedInk | null {
  const { width, height, pixels } = picture;
  const without = new Uint8Array(pixels.length);
  const ink = new Uint8Array(pixels.length);
  let count = 0;
  for (let index = 0; index < pixels.length; index++) {
    const red = data[index * 4] as number;
    without[index] = red;
    if (red - (pixels[index] as number) >= RED_ENOUGH) {
      ink[index] = 1;
      count++;
    }
  }
  if (count < pixels.length * LEAST_INK) return null;
  return { without: { width, height, pixels: without }, ink: { width, height, pixels: ink } };
}

/** How much of a line's box has the pixels `counts` looks for. */
function shareOf(
  { quad }: Pick<RecognizedLine, "quad">,
  { width, height, pixels }: PagePicture,
  counts: (pixel: number) => boolean,
): number {
  const xs = quad.map(([x]) => x);
  const ys = quad.map(([, y]) => y);
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const right = Math.min(width, Math.ceil(Math.max(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const bottom = Math.min(height, Math.ceil(Math.max(...ys)));
  let count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) if (counts(pixels[y * width + x] as number)) count++;
  }
  return count / Math.max(1, (right - left) * (bottom - top));
}

const hasInk = (line: Pick<RecognizedLine, "quad">, { ink }: RedInk): boolean =>
  shareOf(line, ink, (pixel) => pixel === 1) >= INK_ON_LINE;

const isTrace = (line: Pick<RecognizedLine, "quad">, { without }: RedInk): boolean =>
  shareOf(line, without, (pixel) => pixel < DARK) < DARK_SHARE;

/** The way a line's text runs: the middles of its first and last side. */
function runOf(line: RecognizedLine): { from: Point; to: Point; breadth: number } {
  const { quad, breadth } = lineFrame(line.quad);
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  const middle = (a: readonly number[], b: readonly number[]): Point => [
    ((a[0] as number) + (b[0] as number)) / 2,
    ((a[1] as number) + (b[1] as number)) / 2,
  ];
  return { from: middle(topLeft, bottomLeft), to: middle(topRight, bottomRight), breadth };
}

const between = (a: Point, b: Point, at: number): [number, number] => [
  a[0] + (b[0] - a[0]) * at,
  a[1] + (b[1] - a[1]) * at,
];

/** How far along a line a point is, from 0 to 1, or null when it isn't on it. */
function alongLine(line: RecognizedLine, [x, y]: Point): number | null {
  const { from, to, breadth } = runOf(line);
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const along = ((x - from[0]) * dx + (y - from[1]) * dy) / length;
  const aside = Math.abs((x - from[0]) * dy - (y - from[1]) * dx) / length;
  const margin = breadth / 4;
  return aside <= breadth / 2 && along >= -margin && along <= length + margin
    ? along / length
    : null;
}

/** A word of a line, or one Chinese or Japanese character: from one of its characters to another. */
interface Word {
  start: number;
  end: number;
}

function wordsOf(line: RecognizedLine): Word[] {
  const words: Word[] = [];
  let open: Word | null = null;
  line.characters.forEach(({ text }, index) => {
    if (text.trim() === "") open = null;
    else if (isCjk(text)) {
      words.push({ start: index, end: index + 1 });
      open = null;
    } else if (open) open.end = index + 1;
    else {
      open = { start: index, end: index + 1 };
      words.push(open);
    }
  });
  return words;
}

/** A character as two looks are compared by, with its place in the line it is from. */
interface Compared {
  text: string;
  index: number;
}

const DIGIT = /^\p{Nd}$/u;
const MARK = /^[,.;:'"“”‘’，。、；：·]$/u;

/** Without spaces, which the model often drops, and a number's grouping commas. */
function compared(characters: readonly { text: string }[]): Compared[] {
  const solid = characters.flatMap(({ text }, index) =>
    text.trim() === "" ? [] : [{ text: text.normalize("NFKC"), index }],
  );
  const digit = (at: number) => DIGIT.test(solid[at]?.text ?? "");
  return solid.filter(
    ({ text }, at) =>
      !(
        text === "," &&
        digit(at - 1) &&
        digit(at + 1) &&
        digit(at + 2) &&
        digit(at + 3) &&
        !digit(at + 4)
      ),
  );
}

/** Where two readings of a line part: what stands in each between what they share. */
function partings(
  a: readonly Compared[],
  b: readonly Compared[],
): { a: [number, number]; b: [number, number] }[] {
  const wide = b.length + 1;
  const shared = new Uint16Array((a.length + 1) * wide);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      shared[i * wide + j] =
        a[i]?.text === b[j]?.text
          ? (shared[(i + 1) * wide + j + 1] as number) + 1
          : Math.max(shared[(i + 1) * wide + j] as number, shared[i * wide + j + 1] as number);
    }
  }
  const found: { a: [number, number]; b: [number, number] }[] = [];
  let [i, j, fromA, fromB] = [0, 0, 0, 0];
  const close = () => {
    if (i > fromA || j > fromB) found.push({ a: [fromA, i], b: [fromB, j] });
  };
  while (i < a.length && j < b.length) {
    if (a[i]?.text === b[j]?.text) {
      close();
      i++;
      j++;
      fromA = i;
      fromB = j;
    } else if ((shared[(i + 1) * wide + j] as number) >= (shared[i * wide + j + 1] as number)) i++;
    else j++;
  }
  i = a.length;
  j = b.length;
  close();
  return found;
}

/** The first look's line, each word the second look reads otherwise marked as one to doubt. */
function doubted(line: RecognizedLine, otherwise: readonly { text: string }[]): RecognizedLine {
  const a = compared(line.characters);
  const b = compared(otherwise);
  const words = wordsOf(line);
  const doubts = new Set<Word>();
  const doubtAt = (at: number) => {
    const index = a[at]?.index;
    const word =
      index === undefined
        ? undefined
        : words.find((each) => index >= each.start && index < each.end);
    if (word) doubts.add(word);
  };
  for (const { a: here, b: there } of partings(a, b)) {
    const said = [...a.slice(...here), ...b.slice(...there)];
    const inNumber = (list: readonly Compared[], at: number) =>
      DIGIT.test(list[at - 1]?.text ?? "") && DIGIT.test(list[at]?.text ?? "");
    const splitsNumber = here[0] === here[1] ? inNumber(a, here[0]) : inNumber(b, there[0]);
    if (said.every(({ text }) => MARK.test(text)) && !splitsNumber) continue;
    if (here[0] === here[1]) {
      doubtAt(here[0] - 1);
      doubtAt(here[0]);
    } else if (there[0] === there[1]) {
      // A whole word only the first look sees is red itself: a stamp's own, or a red figure.
      const gone = new Set(a.slice(...here).map(({ index }) => index));
      for (let at = here[0]; at < here[1]; at++) {
        const index = a[at]?.index ?? -1;
        const word = words.find((each) => index >= each.start && index < each.end);
        if (
          word &&
          a.some(
            (each) => each.index >= word.start && each.index < word.end && !gone.has(each.index),
          )
        )
          doubts.add(word);
      }
    } else for (let at = here[0]; at < here[1]; at++) doubtAt(at);
  }
  if (doubts.size === 0) return line;
  return {
    ...line,
    characters: line.characters.map((character, index) =>
      [...doubts].some(({ start, end }) => index >= start && index < end)
        ? { ...character, confidence: 0 }
        : character,
    ),
  };
}

/** Part of a line as a line of its own. */
function partOf(line: RecognizedLine, first: Word, last: Word): RecognizedLine {
  const middle = (index: number) => line.characters[index]?.at ?? 0;
  const before = first.start === 0 ? 0 : (middle(first.start - 1) + middle(first.start)) / 2;
  const after =
    last.end === line.characters.length ? 1 : (middle(last.end - 1) + middle(last.end)) / 2;
  const characters = line.characters.slice(first.start, last.end);
  const { quad } = lineFrame(line.quad);
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  return {
    text: characters.map(({ text }) => text).join(""),
    quad: [
      between(topLeft, topRight, before),
      between(topLeft, topRight, after),
      between(bottomLeft, bottomRight, after),
      between(bottomLeft, bottomRight, before),
    ],
    confidence: characters.reduce((sum, { confidence }) => sum + confidence, 0) / characters.length,
    characters: characters.map((each) => ({
      ...each,
      at: after > before ? (each.at - before) / (after - before) : 0,
    })),
  };
}

/** What two looks at one picture read: `first` as it shows, `second` without its red ink. */
export function readTwice(
  first: readonly RecognizedLine[],
  second: readonly RecognizedLine[],
  redInk: RedInk,
): RecognizedLine[] {
  const again = new Map<RecognizedLine, { along: number; characters: { text: string }[] }[]>();
  const added: RecognizedLine[] = [];
  for (const line of second) {
    if (!hasInk(line, redInk)) continue;
    const { from, to } = runOf(line);
    let run: Word[] = [];
    const add = () => {
      const [start, end] = [run[0], run.at(-1)];
      run = [];
      if (!start || !end) return;
      const part =
        start.start === 0 && end.end === line.characters.length ? line : partOf(line, start, end);
      if (/[\p{L}\p{N}]/u.test(part.text) && hasInk(part, redInk)) added.push(part);
    };
    for (const word of wordsOf(line)) {
      if (isTrace(partOf(line, word, word), redInk)) {
        add();
        continue;
      }
      const characters = line.characters.slice(word.start, word.end);
      const at = ((characters[0]?.at ?? 0) + (characters.at(-1)?.at ?? 0)) / 2;
      const middle = between(from, to, at);
      const read = first
        .map((each) => ({ line: each, along: alongLine(each, middle) }))
        .find((each) => each.along !== null);
      if (read) {
        add();
        again.set(read.line, [
          ...(again.get(read.line) ?? []),
          { along: read.along ?? 0, characters },
        ]);
      } else run.push(word);
    }
    add();
  }
  return [
    ...first.map((line) => {
      const words = again.get(line);
      if (!words || !hasInk(line, redInk)) return line;
      const otherwise = words
        .sort((a, b) => a.along - b.along)
        .flatMap(({ characters }) => characters);
      return doubted(line, otherwise);
    }),
    ...added,
  ];
}
