/**
 * One window of a long text and the places of needles in it, as `findQuoteInWindows` reads them
 * (#4392): a window owns the matches that start in it, and reads text on each side of what it owns.
 */
import {
  type Accept,
  matchAt,
  matches,
  matchUnits,
  type TextRange,
  textUnits,
  type Units,
  unitsWithoutLigatures,
  wholeNumbers,
} from "./quoteMatch";

/** About how many characters of a text one window owns. */
export const QUOTE_WINDOW = 30_000;
/** Text a window reads beyond what it relies on, on each side: more than a word or number. */
export const PAD = 500;
/**
 * Text a window reads past what it owns for matches that start in it, doubled for a longer needle.
 * Windows are cut on fixed lines with this reach, so the next quote reads the units kept for the last.
 */
export const REACH = 1_000;
/** How far past what it owns a window reads, for a quote no longer than half `REACH`. */
export const WINDOW_READS_PAST = REACH + 2 * PAD;

/** A text's last window owns no less than this: a shorter end is the window before's. */
const LAST_SHORTEST = QUOTE_WINDOW / 4;

export const windowsIn = (length: number) =>
  Math.max(1, Math.floor(length / QUOTE_WINDOW) + (length % QUOTE_WINDOW >= LAST_SHORTEST ? 1 : 0));

/**
 * A unit's place in the whole text: its start, and which of the units read from one character it
 * is ("ﬁ" reads as two). NFKC makes at most 18 of one character.
 */
export const placeOf = (start: number, nth: number) => start * PER_CHARACTER + nth;
const PER_CHARACTER = 32;

/** Where one needle matched, by its units' places in the whole text (`placeOf`). */
export interface Occurrence {
  first: number;
  last: number;
  /** What `findNeedle` gives for it: with numbers, the formatting around its figures taken in. */
  range: TextRange;
}

export interface Needle {
  text: string;
  /** Numbers are matched whole (`wholeNumbers`). */
  numbers: boolean;
}

export interface Reading {
  numbers: boolean;
  ligatures: boolean;
  /** Units of a window kept for the next quote, as `textUnits` keeps a text's. */
  kept: boolean;
}

/** A window's read reached text it reads otherwise than the whole text may. */
class Unsure extends Error {}

export type Steps<T> = Generator<void, T, void>;

/**
 * Hands each place of each needle from unit `from` on to `found`, window by window in the text's
 * order, until `done` or the window that owns character `until`.
 */
export function* eachWindow(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
  from: number,
  found: (needle: number, place: Occurrence) => void,
  done: () => boolean,
  until = text.length,
): Steps<void> {
  const longest = Math.max(...needles.map((needle) => needle.text.length));
  let reachFor = REACH;
  while (reachFor < 2 * longest) reachFor *= 2;
  let next = from;
  while (next < placeOf(Math.min(until, text.length), 0) && !done()) {
    const owned = Math.floor(next / PER_CHARACTER / QUOTE_WINDOW) * QUOTE_WINDOW;
    const ownedTo =
      owned + QUOTE_WINDOW + LAST_SHORTEST > text.length ? text.length : owned + QUOTE_WINDOW;
    let pad = PAD;
    let reach = reachFor;
    for (;;) {
      // A wider read is one quote's own: kept, it would push out the windows every quote reads.
      const kept = reading.kept && pad === PAD && reach === REACH;
      const window = windowOf(
        text,
        { ...reading, kept },
        owned - 2 * pad,
        ownedTo + reach + 2 * pad,
        pad,
      );
      const unsureAt = placesIn(window, needles, next, ownedTo, found, done);
      if (unsureAt === null) break;
      next = unsureAt;
      pad *= 2;
      reach *= 2;
    }
    next = placeOf(ownedTo, 0);
    yield;
  }
}

interface Window {
  /** Where its text starts in the whole text. */
  at: number;
  units: Units;
  /** The span of the whole text it reads as the whole text does. */
  sureFrom: number;
  sureTo: number;
  /** It starts or ends where the whole text does. */
  atStart: boolean;
  atEnd: boolean;
}

const ligaturesTaken = new WeakMap<Units, Units>();

/** `unitsWithoutLigatures` of units, kept with them while they are kept. */
function withoutLigaturesOf(read: Units): Units {
  const known = ligaturesTaken.get(read);
  if (known) return known;
  const units = unitsWithoutLigatures(read);
  ligaturesTaken.set(read, units);
  return units;
}

function windowOf(text: string, reading: Reading, from: number, to: number, pad: number): Window {
  const at = Math.max(0, from);
  const end = Math.min(text.length, to);
  const part = text.slice(at, end);
  const numbers = reading.numbers ? "text" : undefined;
  const read = reading.kept ? textUnits(part, numbers) : matchUnits(part, numbers);
  return {
    at,
    units: reading.ligatures ? withoutLigaturesOf(read) : read,
    sureFrom: at === 0 ? 0 : at + pad,
    sureTo: end === text.length ? end : end - pad,
    atStart: at === 0,
    atEnd: end === text.length,
  };
}

/**
 * Hands `found` the places in `window` of each needle from unit `from` on, starting before
 * `ownedTo`; null once done, or the unit where a place needed text the window can't vouch for, to
 * read again from.
 */
function placesIn(
  window: Window,
  needles: readonly Needle[],
  from: number,
  ownedTo: number,
  found: (needle: number, place: Occurrence) => void,
  done: () => boolean,
): number | null {
  const { units, at } = window;
  const inspect = (index: number) => {
    const unit = units[index];
    const sure =
      index === -1
        ? window.atStart
        : unit === undefined
          ? window.atEnd
          : at + unit.start >= window.sureFrom && at + unit.end <= window.sureTo;
    if (!sure) throw new Unsure();
  };
  const accept = wholeNumbers(units, inspect);
  const fromCharacter = Math.floor(from / PER_CHARACTER);
  const heads = needles.map((needle) => needle.text[0] as string);
  for (let first = 0; first < units.length; first++) {
    const unit = units[first] as Units[number];
    if (at + unit.start < fromCharacter) continue;
    if (at + unit.start >= ownedTo) return null;
    if (unit.removed || !heads.some((head) => matches(unit.char, head))) continue;
    const place = placeIn(window, first);
    if (place < from) continue;
    if (done()) return null;
    try {
      inspect(first);
      const here: [number, Occurrence][] = [];
      for (const [index, needle] of needles.entries()) {
        const match = matchFrom(window, needle, first, accept, inspect);
        if (match) here.push([index, match]);
      }
      for (const [index, match] of here) found(index, match);
    } catch (error) {
      if (error instanceof Unsure) return place;
      throw error;
    }
  }
  return null;
}

/** The place in the whole text (`placeOf`) of a window's unit. */
function placeIn({ units, at }: Window, index: number): number {
  const start = (units[index] as Units[number]).start;
  let nth = 0;
  while (index - nth > 0 && units[index - nth - 1]?.start === start) nth++;
  return placeOf(at + start, nth);
}

/** `needle`'s match starting at unit `first`, as `findFrom` and `findNeedle`'s range read it. */
function matchFrom(
  window: Window,
  needle: Needle,
  first: number,
  accept: Accept,
  inspect: (index: number) => void,
): Occurrence | null {
  const { units, at } = window;
  const unit = units[first] as Units[number];
  if (unit.removed || !matches(unit.char, needle.text[0] as string)) return null;
  const last = matchAt(units, needle.text, first, inspect);
  if (last < 0 || (needle.numbers && !accept(needle.text, first, last))) return null;
  let from = first;
  let to = last;
  const formatting = (index: number) => {
    inspect(index);
    const each = units[index];
    return each !== undefined && each.removed === true && each.optional !== true;
  };
  while (needle.numbers && from > 0 && formatting(from - 1)) from--;
  if (needle.numbers && from === 0) inspect(-1);
  while (needle.numbers && formatting(to + 1)) to++;
  return {
    first: placeIn(window, first),
    last: placeIn(window, last),
    range: {
      start: at + (units[from] as Units[number]).start,
      end: at + (units[to] as Units[number]).end,
    },
  };
}
