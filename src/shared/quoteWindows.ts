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
  UNITS_A_READING,
  withoutLigatures,
} from "./quoteMatch";
import {
  eachWindow,
  type Needle,
  type Occurrence,
  PAD,
  placeOf,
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
 * Whether `quoteInText` searches a text whole, as `findQuote` does: when `textUnits` keeps its
 * reading for the next quote. Its windows, with the text each reads on either side, would not fit.
 */
export const searchedWhole = (text: string) => text.length + UNITS_A_READING <= KEPT_UNITS;

/**
 * `findQuote(text, quote, options)`, a window at a time: the generator yields between windows and
 * returns what `findQuote` returns. With `near`, only places that start in it are looked for, past
 * its end no further than the window that holds it: a place found is one the whole text holds
 * there, not always its first, and none found says nothing of the rest of the text.
 */
export function* findQuoteInWindows(
  text: string,
  quote: string,
  options: MatchOptions = {},
  near?: TextRange,
): Steps<TextRange[] | null> {
  if (options.unique && (options.acceptMatch || near)) {
    throw new RangeError("A unique match is looked for in all of the text, with no acceptMatch.");
  }
  if (text.length <= WHOLE_TEXT) return findQuote(text, quote, options);
  const readings = options.numbers === "if-needed" ? [false, true] : [options.numbers === true];
  const aReading = text.length + windowsIn(text.length) * (4 * PAD + REACH);
  // Only as many readings are kept as fit, or each one's windows push out the other's.
  const keptReadings = Math.floor(KEPT_UNITS / aReading);
  const scope: Scope = {
    from: near ? placeOf(near.start, 0) : 0,
    until: near?.end ?? text.length,
    unique: options.unique === true,
    acceptMatch: options.acceptMatch,
  };
  for (const [index, numbers] of readings.entries()) {
    const kept = index < keptReadings;
    for (const ligatures of options.lostLigatures ? [false, true] : [false]) {
      const shape = ligatures ? withoutLigatures : (needle: string) => needle;
      const grouped = shape(needleOf(quote, numbers ? "all" : undefined));
      const spaced = numbers ? shape(needleOf(quote, "none")) : grouped;
      const needles = (spaced === grouped ? [grouped] : [grouped, spaced])
        .filter((each) => each !== "")
        .map((each) => ({ text: each, numbers }));
      const found = yield* findNeedles(text, needles, { numbers, ligatures, kept }, scope);
      if (found === "ambiguous") return null;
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

/**
 * `findQuote(text, quote, options)`, a window at a time for a text too long to be `searchedWhole`,
 * never all of it at once (#4595); first `near`, for a caller to whom any place of the quote is as
 * good as its first. Null for no quote, or a blank text.
 */
export function quoteInText(
  text: string,
  quote: string,
  { near, ...options }: MatchOptions & { near?: TextRange },
): TextRange[] | null {
  if (!quote || text.trim() === "") return null;
  if (searchedWhole(text)) return findQuote(text, quote, options);
  const found = near && runSteps(findQuoteInWindows(text, quote, options, near));
  return found || runSteps(findQuoteInWindows(text, quote, options));
}

/** Where a search looks: from which place, to which character, and how it takes a match. */
interface Scope {
  from: number;
  until: number;
  unique: boolean;
  acceptMatch: MatchOptions["acceptMatch"];
}

type Found = TextRange[] | "ambiguous" | null;

/** `findNeedle` for each needle in turn, as `findRead` tries them; the first found. */
function* findNeedles(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
  scope: Scope,
): Steps<Found> {
  if (needles.length === 0) return null;
  const firsts = yield* firstOccurrences(text, needles, reading, scope.from, scope);
  for (const [index, needle] of needles.entries()) {
    const first = firsts[index];
    if (first?.accepted) {
      if (!scope.unique) return [first.accepted.range];
      const again = yield* firstOccurrences(text, [needle], reading, first.accepted.first + 1);
      return again[0]?.seen ? "ambiguous" : [first.accepted.range];
    }
    // Found whole, but nowhere accepted: `findNeedle` reads no parts then.
    if (first?.seen) continue;
    const parts = yield* inParts(text, needle, reading, scope);
    if (parts) return parts;
  }
  return null;
}

/** A needle not found whole, part by part across its ellipses, as `findNeedle` reads it. */
function* inParts(text: string, needle: Needle, reading: Reading, scope: Scope): Steps<Found> {
  if (!ELLIPSIS.test(needle.text)) return null;
  const parts = needle.text.split(ELLIPSIS).filter((part) => part !== "");
  if (parts.length === 0) return null;
  if (parts.length > 1 && !parts.every(longEnough)) return null;
  const asNeedles = parts.map((part) => ({ text: part, numbers: needle.numbers }));
  if (scope.acceptMatch) {
    const all = yield* everyOccurrence(text, asNeedles, reading);
    return chainOf(all, scope.acceptMatch);
  }
  const chain = yield* chainFrom(text, asNeedles, reading, scope.from, scope);
  if (!chain || !scope.unique) return chain && chain.map((part) => part.range);
  for (const [index, part] of chain.entries()) {
    const later = yield* chainFrom(text, asNeedles.slice(index), reading, part.first + 1);
    if (later) return "ambiguous";
  }
  return chain.map((each) => each.range);
}

/** Each part's first place from `from` on, each after the one before; null when one isn't found. */
function* chainFrom(
  text: string,
  parts: readonly Needle[],
  reading: Reading,
  from: number,
  scope?: Scope,
): Steps<Occurrence[] | null> {
  const chain: Occurrence[] = [];
  let next = from;
  for (const part of parts) {
    const [first] = yield* firstOccurrences(text, [part], reading, next, scope);
    if (!first?.accepted) return null;
    chain.push(first.accepted);
    next = first.accepted.last + 1;
  }
  return chain;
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
 * A `scope` ends it at its `until`.
 */
function* firstOccurrences(
  text: string,
  needles: readonly Needle[],
  reading: Reading,
  from: number,
  scope?: Scope,
): Steps<First[]> {
  const acceptMatch = scope?.acceptMatch;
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
    scope?.until,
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
