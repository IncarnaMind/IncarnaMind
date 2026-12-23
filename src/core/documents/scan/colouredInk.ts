/**
 * A page with red ink on it, a company's stamp over a contract's figure, is looked at twice: as it
 * shows, and without its red (the picture's red channel, where red ink is as light as paper). The
 * second look only adds: the lines the ink hid, and a doubt about each word it reads otherwise.
 * Nothing the first look read goes away: in accounts a red figure is a negative one. A word a red
 * pen may have struck out is one to doubt, whichever look read it: one the second look adds that
 * has ink on it, and one in black with a red line through its middle. Pure.
 */
import type { PagePicture, RecognizedLine } from "../../adapters";
import {
  alongLine,
  between,
  doubtedUnderInk,
  hasInk,
  isTrace,
  partOf,
  type RedInk,
  runOf,
  type Word,
  withDoubts,
  withStruckDoubted,
  wordsOf,
} from "./inkedWords";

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
  return withDoubts(line, [...doubts]);
}

/** What two looks at one picture read: `first` as it shows, `second` without its red ink. */
function readTwice(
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
      if (/[\p{L}\p{N}]/u.test(part.text) && hasInk(part, redInk))
        added.push(doubtedUnderInk(part, redInk));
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
    ...withStruckDoubted(first, redInk).map((line, index) => {
      const words = again.get(first[index] as RecognizedLine);
      if (!words || !hasInk(line, redInk)) return line;
      const otherwise = words
        .sort((a, b) => a.along - b.along)
        .flatMap(({ characters }) => characters);
      return doubted(line, otherwise);
    }),
    ...added,
  ];
}

/**
 * What a picture's `first` look read, with what its red ink hid or struck out: `again` reads the
 * picture without the ink, and is asked only when there is enough of it to hide a line.
 */
export async function throughRedInk(
  first: RecognizedLine[],
  redInk: RedInk | null,
  again: (without: PagePicture) => Promise<RecognizedLine[]>,
): Promise<RecognizedLine[]> {
  if (!redInk) return first;
  return redInk.hidesLines
    ? readTwice(first, await again(redInk.without), redInk)
    : withStruckDoubted(first, redInk);
}
