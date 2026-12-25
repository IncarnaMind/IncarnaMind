/** Matching a needle at one place of a text's units, as `quoteMatch` finds a quote with it. */
import { FOOTNOTE_MARK_CHAR } from "./figures";
import type { NormalisedUnit } from "./text";

/** A text's normalised unit; one of the number Word draws before a paragraph, or the space after it, says so. */
export interface MatchUnit extends NormalisedUnit {
  listNumber?: true;
}

/** A text's units as they are read: some are kept and shared, so nothing writes to them. */
export type Units = readonly Readonly<MatchUnit>[];

/** Told each unit index a match reads: -1 before the first unit, `units.length` past the last. */
export type Inspect = (index: number) => void;

const DIGIT = /^[0-9]$/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Whether the text's `unit` is the `wanted` character: a footnote's mark in the
 * quote is a digit where the drawn page keeps it one, as a Word page draws a
 * superscript ("1,240.50¹" in "1,240.501"), so its highlight is found (#2474).
 */
export const matches = (unit: string, wanted: string): boolean =>
  unit === wanted || (wanted === FOOTNOTE_MARK_CHAR && DIGIT.test(unit));

/**
 * Whether the unit `at` is formatting of the number at its neighbour `beside`. A space dropped
 * beside Chinese parts the two: a match from "合计" on doesn't take in the last zero of the
 * "4.50" that ends the row above (#5198).
 */
export function joined(units: Units, at: number, beside: number): boolean {
  const [unit, next] = [units[at], units[beside]];
  if (!unit?.removed || unit.optional) return false;
  return unit.end === next?.start || next?.end === unit.start;
}

/** Whether `first` is past the start of a paragraph's number: "5.2" is no quote of clause 15.2. */
function cutsNumber(units: Units, first: number, inspect?: Inspect): boolean {
  if (!units[first]?.listNumber || units[first]?.char === " ") return false;
  for (let at = first - 1; ; at--) {
    inspect?.(at);
    const unit = units[at];
    if (!unit?.listNumber) return false;
    if (LETTER_OR_DIGIT.test(unit.char)) return true;
  }
}

/**
 * The index of the last unit of a match of `needle` starting at `first`, or -1. `inspect` is told
 * each unit index read, and `units.length` when the units end first.
 *
 * A paragraph's number inside the match may be in the needle or not (#5023): it is read first, and
 * where that fails, passed over with the spaces around it.
 */
export function matchAt(units: Units, needle: string, first: number, inspect?: Inspect): number {
  if (matches(units[first]?.char ?? "", needle[0] ?? "") && cutsNumber(units, first, inspect))
    return -1;
  let at = first;
  let last = -1;
  let index = 0;
  const passed = new Set<string>();
  const without: { at: number; index: number; last: number }[] = [];
  const mayPassNumber = () => {
    let from = at;
    const step = () => {
      from++;
      inspect?.(from);
    };
    if (units[from]?.char === " " && !units[from]?.listNumber) step();
    if (!units[from]?.listNumber || units[from - 1]?.listNumber) return;
    while (units[from]?.listNumber) step();
    const next = needle[index] === " " ? index + 1 : index;
    if (passed.has(`${from} ${next}`)) return;
    passed.add(`${from} ${next}`);
    without.push({ at: from, index: next, last });
  };
  while (index < needle.length) {
    inspect?.(at);
    if (at > first) mayPassNumber();
    const unit = units[at];
    at++;
    if (unit?.optional && needle[index] !== "-") continue; // skip a line-end hyphen
    if (unit && !unit.optional && unit.removed) continue;
    if (!unit || !matches(unit.char, needle[index] as string)) {
      const back = without.pop();
      if (!back) return -1;
      ({ at, index, last } = back);
      continue;
    }
    last = at - 1;
    index++;
    // The line break after a line-end hyphen, copied as a space ("inter- national").
    if (unit.optional && needle[index] === " ") index++;
  }
  return last;
}
