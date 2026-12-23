/**
 * A page's red and blue ink, and which of a line's words it lies on or strikes out: what the two looks at
 * such a page (`colouredInk.ts`) are put together by. Pure.
 */
import { isCjk } from "../../../shared/text";
import type { PagePicture, RecognizedLine } from "../../adapters";
import type { Point } from "./detect";
import { lineFrame } from "./recognize";

/** A page's picture without its red and blue ink, and what lies where on it. */
export interface ColouredInk {
  without: PagePicture;
  /** Where the coloured ink is: 1 for red, 2 for blue, elsewhere 0. */
  ink: PagePicture;
  /** Where black print is (1, elsewhere 0). */
  print: PagePicture;
  /** Whether there is enough of it to hide a line, so the page is looked at again. */
  hidesLines: boolean;
}

/** How much lighter than its grey a pixel's red or blue is for ink of that colour: warm paper is up to 20. */
const COLOURED_ENOUGH = 50;
/** Print is no bluer than this; the edges of blue letters are. */
const NEUTRAL = 20;
const [RED, BLUE] = [1, 2];
/** The side of the squares blue ink and print are looked for together in: 4 mm of a page. */
const TILE = 32;
/** Less of a page than this in red ink hides no line: a stamp 4 cm across is 0.5% of A4. */
const LEAST_INK = 0.0005;
/** Less than this, about 200 pixels, strikes out no word. */
const LEAST_STROKE = 0.00005;
/** Without its colour a red word leaves a faint trace, which the second look can read: no print is as light. */
const DARK = 140;
/** A word in black ink darkens at least this share of its box. */
const DARK_SHARE = 0.02;
/** A line has ink on it when at least this share of its box is ink. */
const INK_ON_LINE = 0.002;
/** A line through a word stands in the middle of its height, unlike one under it… */
const MIDDLE = [0.3, 0.7] as const;
/** …and through most of its width… */
const STRUCK_WIDTH = 0.6;
/** …while a stamp's ring and a row's shade reach both over and under it, at least this far along. */
const BEYOND_WIDTH = 0.1;

/** The share of the page that is blue ink among print, which it may hide: a letterhead is alone. */
function blueAmongPrint(ink: Uint8Array, print: Uint8Array, width: number): number {
  const across = Math.ceil(width / TILE);
  const [blue, black] = [new Map<number, number>(), new Map<number, number>()];
  for (let index = 0; index < ink.length; index++) {
    const of = ink[index] === BLUE ? blue : print[index] === 1 ? black : null;
    if (!of) continue;
    const tile =
      Math.floor(Math.floor(index / width) / TILE) * across + Math.floor((index % width) / TILE);
    of.set(tile, (of.get(tile) ?? 0) + 1);
  }
  let count = 0;
  for (const [tile, pixels] of blue)
    if ((black.get(tile) ?? 0) >= TILE * TILE * DARK_SHARE) count += pixels;
  return count / ink.length;
}

export function colouredInkOf(data: Uint8ClampedArray, picture: PagePicture): ColouredInk | null {
  const { width, height, pixels } = picture;
  const colours = new Uint8Array(pixels.length);
  const print = new Uint8Array(pixels.length);
  let [reds, redness, blues, blueness] = [0, 0, 0, 0];
  for (let index = 0; index < pixels.length; index++) {
    const grey = pixels[index] as number;
    const red = data[index * 4] as number;
    const blue = data[index * 4 + 2] as number;
    if (red - grey >= COLOURED_ENOUGH) {
      colours[index] = RED;
      reds++;
      redness += red;
    } else if (blue - grey >= COLOURED_ENOUGH && blue >= DARK) {
      colours[index] = BLUE;
      blues++;
      blueness += blue;
    } else if (grey < DARK && blue - grey <= NEUTRAL) print[index] = 1;
  }
  if (reds + blues < pixels.length * LEAST_STROKE) return null;
  // An ink darker than paper in its own channel is lifted to it, or its letters stay over the print.
  const lift = (count: number, light: number) =>
    count < pixels.length * LEAST_STROKE ? 0 : (255 * count) / light;
  const [ofRed, ofBlue] = [lift(reds, redness), lift(blues, blueness)];
  const without = pixels.map((_, index) =>
    Math.min(
      255,
      Math.max((data[index * 4] as number) * ofRed, (data[index * 4 + 2] as number) * ofBlue),
    ),
  );
  return {
    without: { width, height, pixels: without },
    ink: { width, height, pixels: colours },
    print: { width, height, pixels: print },
    hidesLines:
      reds >= pixels.length * LEAST_INK || blueAmongPrint(colours, print, width) >= LEAST_INK,
  };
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

export const hasInk = (line: Pick<RecognizedLine, "quad">, { ink }: ColouredInk): boolean =>
  shareOf(line, ink, (pixel) => pixel !== 0) >= INK_ON_LINE;

export const isTrace = (line: Pick<RecognizedLine, "quad">, { without }: ColouredInk): boolean =>
  shareOf(line, without, (pixel) => pixel < DARK) < DARK_SHARE;

/** The way a line's text runs: the middles of its first and last side. */
export function runOf(line: RecognizedLine): { from: Point; to: Point; breadth: number } {
  const { quad, breadth } = lineFrame(line.quad);
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  const middle = (a: readonly number[], b: readonly number[]): Point => [
    ((a[0] as number) + (b[0] as number)) / 2,
    ((a[1] as number) + (b[1] as number)) / 2,
  ];
  return { from: middle(topLeft, bottomLeft), to: middle(topRight, bottomRight), breadth };
}

export const between = (a: Point, b: Point, at: number): [number, number] => [
  a[0] + (b[0] - a[0]) * at,
  a[1] + (b[1] - a[1]) * at,
];

/** How far along a line a point is, from 0 to 1, or null when it isn't on it. */
export function alongLine(line: RecognizedLine, [x, y]: Point): number | null {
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

/** The line a point is on and how far along it: of two that meet there, the one it is further into. */
export function lineAt(
  lines: readonly RecognizedLine[],
  point: Point,
): { line: RecognizedLine; along: number } | null {
  let best: { line: RecognizedLine; along: number; into: number } | null = null;
  for (const line of lines) {
    const along = alongLine(line, point);
    if (along === null) continue;
    const { from, to } = runOf(line);
    const into = Math.min(along, 1 - along) * Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (!best || into > best.into) best = { line, along, into };
  }
  return best;
}

/** A word of a line, or one Chinese or Japanese character: from one of its characters to another. */
export interface Word {
  start: number;
  end: number;
}

export function wordsOf(line: RecognizedLine): Word[] {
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

export function withDoubts(line: RecognizedLine, doubts: readonly Word[]): RecognizedLine {
  if (doubts.length === 0) return line;
  return {
    ...line,
    characters: line.characters.map((character, index) =>
      doubts.some(({ start, end }) => index >= start && index < end)
        ? { ...character, confidence: 0 }
        : character,
    ),
  };
}

/** Part of a line as a line of its own. */
export function partOf(line: RecognizedLine, first: Word, last: Word): RecognizedLine {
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

/** An added line, each of its words that has ink on it marked as one to doubt. */
export function doubtedUnderInk(line: RecognizedLine, colouredInk: ColouredInk): RecognizedLine {
  const under = wordsOf(line).filter((word) => hasInk(partOf(line, word, word), colouredInk));
  return withDoubts(line, under);
}

/** Whether a red or blue line runs through the middle of a word written in another ink. */
function isStruck(word: RecognizedLine, colouredInk: ColouredInk): boolean {
  if (isTrace(word, colouredInk)) return false;
  const { quad, breadth } = lineFrame(word.quad);
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  const across = Math.max(
    1,
    Math.round(Math.hypot(topRight[0] - topLeft[0], topRight[1] - topLeft[1])),
  );
  const down = Math.max(1, Math.round(breadth));
  const { width, pixels } = colouredInk.ink;
  // A heading in dark blue has blue through its middle and no print under it.
  const printed = shareOf(word, colouredInk.print, (pixel) => pixel === 1) >= DARK_SHARE;
  let [through, over, under] = [0, 0, 0];
  for (let x = 0; x < across; x++) {
    const top = between(topLeft, topRight, (x + 0.5) / across);
    const bottom = between(bottomLeft, bottomRight, (x + 0.5) / across);
    const inked = (y: number) => {
      const [px, py] = between(top, bottom, (y + 0.5) / down);
      const colour = pixels[Math.floor(py) * width + Math.floor(px)];
      return colour === RED || (colour === BLUE && printed);
    };
    if (inked(0)) over++;
    if (inked(down - 1)) under++;
    for (let y = Math.floor(down * MIDDLE[0]); y < down * MIDDLE[1]; y++) {
      if (!inked(y)) continue;
      through++;
      break;
    }
  }
  const beyond = across * BEYOND_WIDTH;
  return through >= across * STRUCK_WIDTH && !(over >= beyond && under >= beyond);
}

/** What the first look read, each word struck out in red or blue marked as one to doubt. */
export const withStruckDoubted = (
  lines: readonly RecognizedLine[],
  colouredInk: ColouredInk,
): RecognizedLine[] =>
  lines.map((line) =>
    hasInk(line, colouredInk)
      ? withDoubts(
          line,
          wordsOf(line).filter((word) => isStruck(partOf(line, word, word), colouredInk)),
        )
      : line,
  );
