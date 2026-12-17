/**
 * `findQuote` over a long text a window at a time, with a turn between windows, so finding a quote
 * in a large Document never holds the main process for the whole text, nor normalises all of it
 * at once (#4392). The result is `findQuote`'s, place for place:
 *
 * - Every reading and needle is tried in `findQuote`'s order, each through every window before the
 *   next, and a quote with an ellipsis is read part by part as `findNeedle` reads it.
 * - A window owns the matches that start in it, and normalises text on each side of what it owns.
 *   A match counts only when every unit it was decided by lies where the window reads the text as
 *   the whole text does: past `PAD` of its edges, a text's start and end excepted. The normaliser
 *   looks no further than a run of whitespace or one word or number, so a unit there is the whole
 *   text's own. Where a match needs a unit nearer an edge, the window is read again, wider.
 */
import {
  ELLIPSIS,
  findQuote,
  KEPT_UNITS,
  longEnough,
  type MatchOptions,
  needleOf,
  type TextRange,
  withoutLigatures,
} from "./quoteMatch";
import {
  eachWindow,
  type Needle,
  type Occurrence,
  PAD,
  QUOTE_WINDOW,
  REACH,
  type Reading,
  type Steps,
  windowsIn,
} from "./quoteWindowScan";

export { QUOTE_WINDOW, WINDOW_READS_PAST } from "./quoteWindowScan";

/** A text no longer than this is searched whole, as `findQuote` searches it. */
export const WHOLE_TEXT = 2 * QUOTE_WINDOW;

/**
 * `findQuote(text, quote, options)`, a window at a time: the generator yields between windows and
 * returns what `findQuote` returns. Matching for uniqueness (`unique`) is not done in windows.
 */
export function* findQuoteInWindows(
  text: string,
  quote: string,
  options: MatchOptions = {},
): Steps<TextRange[] | null> {
  if (options.unique) throw new RangeError("A unique match is not looked for in windows.");
  if (text.length <= WHOLE_TEXT) return findQuote(text, quote, options);
  const readings = options.numbers === "if-needed" ? [false, true] : [options.numbers === true];
  const aReading = text.length + windowsIn(text.length) * (4 * PAD + REACH);
  // Only as many readings are kept as fit, or each one's windows push out the other's.
  const keptReadings = Math.floor(KEPT_UNITS / aReading);
  for (const [index, numbers] of readings.entries()) {
    const kept = index < keptReadings;
    for (const ligatures of options.lostLigatures ? [false, true] : [false]) {
      const shape = ligatures ? withoutLigatures : (needle: string) => needle;
      const grouped = shape(needleOf(quote, numbers ? "all" : undefined));
      const spaced = numbers ? shape(needleOf(quote, "none")) : grouped;
      const needles = (spaced === grouped ? [grouped] : [grouped, spaced])
        .filter((each) => each !== "")
        .map((each) => ({ text: each, numbers }));
      const found = yield* findNeedles(text, needles, { numbers, ligatures, kept }, options);
      if (found) return found;
    }
  }
  return null;
}

/** Whether `quote`, found at `found` in `text`, is found in no other place, a window at a time. */
export function* foundOnce(
  text: string,
  quote: string,
  found: readonly TextRange[],
  options: Pick<MatchOptions, "lostLigatures" | "numbers">,
): Steps<boolean> {
  const first = found[0]?.start;
  const acceptMatch = (ranges: readonly TextRange[]) => ranges[0]?.start !== first;
  return (yield* findQuoteInWindows(text, quote, { ...options, acceptMatch })) === null;
}

/** `findNeedle` for each needle in turn, as `findRead` tries them; the first found. */
function* findNeedles(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
  options: MatchOptions,
): Steps<TextRange[] | null> {
  if (needles.length === 0) return null;
  const firsts = yield* firstOccurrences(text, needles, reading, 0, options.acceptMatch);
  for (const [index, needle] of needles.entries()) {
    const first = firsts[index];
    if (first?.accepted) return [first.accepted.range];
    // Found whole, but nowhere accepted: `findNeedle` reads no parts then.
    if (first?.seen) continue;
    const parts = yield* inParts(text, needle, reading, options.acceptMatch);
    if (parts) return parts;
  }
  return null;
}

/** A needle not found whole, part by part across its ellipses, as `findNeedle` reads it. */
function* inParts(
  text: string,
  needle: Needle,
  reading: Reading,
  acceptMatch: MatchOptions["acceptMatch"],
): Steps<TextRange[] | null> {
  if (!ELLIPSIS.test(needle.text)) return null;
  const parts = needle.text.split(ELLIPSIS).filter((part) => part !== "");
  if (parts.length === 0) return null;
  if (parts.length > 1 && !parts.every(longEnough)) return null;
  const asNeedles = parts.map((part) => ({ text: part, numbers: needle.numbers }));
  if (!acceptMatch) {
    const found: TextRange[] = [];
    let from = 0;
    for (const part of asNeedles) {
      const [first] = yield* firstOccurrences(text, [part], reading, from, undefined);
      if (!first?.accepted) return null;
      found.push(first.accepted.range);
      from = first.accepted.last + 1;
    }
    return found;
  }
  const all = yield* everyOccurrence(text, asNeedles, reading);
  return chainOf(all, acceptMatch);
}

/**
 * `findNeedle`'s search of parts with `acceptMatch` over every place of each part: each part from
 * the end of the one before, trying the next place of the part before when a part is not found.
 */
function chainOf(
  all: readonly (readonly Occurrence[])[],
  acceptMatch: NonNullable<MatchOptions["acceptMatch"]>,
): TextRange[] | null {
  const chosen: Occurrence[] = [];
  let index = 0;
  let from = 0;
  while (index >= 0) {
    const places = all[index];
    if (places === undefined) break;
    const match = firstFrom(places, from);
    if (!match) {
      index--;
      const previous = chosen[index];
      if (!previous) break;
      from = previous.first + 1;
      continue;
    }
    chosen[index] = match;
    if (index < all.length - 1) {
      index++;
      from = match.last + 1;
      continue;
    }
    const candidate = chosen.map((each) => each.range);
    if (acceptMatch(candidate)) return candidate;
    from = match.first + 1;
  }
  return null;
}

/** The first of `places` whose first unit is at or after `from`. */
function firstFrom(places: readonly Occurrence[], from: number): Occurrence | undefined {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((places[middle] as Occurrence).first < from) low = middle + 1;
    else high = middle;
  }
  return places[low];
}

interface First {
  /** A place was found, accepted or not. */
  seen: boolean;
  accepted?: Occurrence;
}

/**
 * Each needle's first place from unit `from` on that `acceptMatch` accepts, and whether it
 * has any place: one pass over the windows for all of them, ended once the first needle is found.
 */
function* firstOccurrences(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
  from: number,
  acceptMatch: MatchOptions["acceptMatch"],
): Steps<First[]> {
  const firsts: First[] = needles.map(() => ({ seen: false }));
  yield* eachWindow(
    text,
    needles,
    reading,
    from,
    (index, place) => {
      const first = firsts[index] as First;
      if (first.accepted) return;
      first.seen = true;
      if (!acceptMatch || acceptMatch([place.range])) first.accepted = place;
    },
    () => firsts[0]?.accepted !== undefined || firsts.every((each) => each.accepted),
  );
  return firsts;
}

/** Every place of each needle, in order. */
function* everyOccurrence(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
): Steps<Occurrence[][]> {
  const all: Occurrence[][] = needles.map(() => []);
  yield* eachWindow(
    text,
    needles,
    reading,
    0,
    (index, place) => {
      all[index]?.push(place);
    },
    () => false,
  );
  return all;
}

/** Runs `steps` to their end at once, as a caller with no turns to give runs them. */
export function runSteps<T>(steps: Generator<unknown, T, void>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
