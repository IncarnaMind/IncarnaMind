import * as Y from "yjs";
import { FiguresNotRead, holdsFigures } from "../../../shared/figures";
import { statesUnitOrScale } from "../../../shared/unitLines";
import type { Verification } from "../../../shared/verification";
import type { JudgedWith } from "../../api";
import { isLeftOut, leftOut } from "../../leftOut";
import { outerListOf, outsideTable, saysOfText } from "./figureOccurrences";
import { isFootnote } from "./footnotes";
import { plainWords, readTextOf, sentenceSpansIn } from "./readText";
import type { SelectedSentence } from "./sentences";
import { unitsDigest } from "./standingDigest";
import { type TableCache, wholeRowOf } from "./verifyTables";

const hasFigure = (text: string): boolean => {
  try {
    return holdsFigures(text);
  } catch (error) {
    if (error instanceof FiguresNotRead) return false;
    throw error;
  }
};

const EMPTY: readonly string[] = [];

/** Per-pass cache of own-section unit lines before each top-level Block so long sections stay O(N). */
export type UnitLinesCache = Map<Y.XmlElement, readonly string[]>;

export const unitLinesCache = (): UnitLinesCache => new Map();

const byTableCache = new WeakMap<TableCache, UnitLinesCache>();

/** Reuses one `UnitLinesCache` per `TableCache` so multi-sentence runs stay O(N) without extra plumbing. */
export function unitsCacheFor(tableCache: TableCache): UnitLinesCache {
  let cache = byTableCache.get(tableCache);
  if (!cache) {
    cache = unitLinesCache();
    byTableCache.set(tableCache, cache);
  }
  return cache;
}

function unitLinesBefore(
  anchor: Y.XmlElement,
  isGiven: boolean,
  cache: UnitLinesCache,
): readonly string[] {
  const hit = cache.get(anchor);
  if (hit !== undefined) return hit;
  const hidden = isGiven ? isLeftOut : leftOut;
  const chain: Y.XmlElement[] = [anchor];
  let base: readonly string[] = EMPTY;
  for (let at = anchor.prevSibling; at; at = at.prevSibling) {
    if (!(at instanceof Y.XmlElement)) continue;
    if (at.nodeName === "heading") break;
    const cached = cache.get(at);
    if (cached !== undefined) {
      base = cached;
      chain.push(at);
      break;
    }
    chain.push(at);
  }
  let current = base;
  for (let i = chain.length - 1; i >= 1; i--) {
    const prev = chain[i];
    const next = chain[i - 1];
    if (!prev || !next) continue;
    if (saysOfText(prev) && !hidden(prev)) {
      const text = plainWords(prev, isGiven).trim();
      if (statesUnitOrScale(text)) current = [...current, text];
    }
    cache.set(next, current);
  }
  if (!cache.has(anchor)) cache.set(anchor, current);
  return current;
}

/**
 * Unit or scale lines standing above `place` in its own section (or before it in a headingless
 * Note/file), in top-to-bottom order. Includes earlier sentences in the same paragraph.
 */
export function ownSectionUnitLines(
  place: { element: Y.XmlElement; from?: number },
  isGiven = false,
  cache: UnitLinesCache = unitLinesCache(),
): readonly string[] {
  if (isFootnote(place.element)) return EMPTY;
  const block = outsideTable(place.element);
  if (block.nodeName === "heading") return EMPTY;
  const anchor = outerListOf(block) ?? block;
  const before = unitLinesBefore(anchor, isGiven, cache);
  if (place.from === undefined || place.from <= 0) return before;
  const extra: string[] = [];
  const read = readTextOf(place.element);
  for (const span of sentenceSpansIn(place.element, read)) {
    if (read.at(span.to) > place.from) break;
    const text = read.text.slice(span.from, span.to).trim();
    if (statesUnitOrScale(text)) extra.push(text);
  }
  return extra.length > 0 ? [...before, ...extra] : before;
}

/**
 * What unit/scale lines in its own section stand above a sentence with a figure; empty when the
 * sentence holds no figure, so non-figure sentences never go stale on unit-line edits.
 */
export function unitsGiven(
  place: { element: Y.XmlElement; from?: number; text: string; figures?: readonly unknown[] },
  said?: string,
  cache?: UnitLinesCache,
): JudgedWith {
  if (!place.figures?.length && !hasFigure(said ?? place.text)) return {};
  return { units: unitsDigest(ownSectionUnitLines(place, false, cache)) };
}

/**
 * What unit/scale lines stand above `place` now, only when the result recorded `units`, so
 * results stored before this field existed stay valid across an update.
 */
export function unitsNow(
  recorded: JudgedWith | undefined,
  place: { element: Y.XmlElement; from?: number },
  cache?: UnitLinesCache,
): JudgedWith {
  if (recorded?.units === undefined) return {};
  return { units: unitsDigest(ownSectionUnitLines(place, false, cache)) };
}

/** Unit-line digest for `carryChecks` on non-slide, non-sheet files; undefined when no figure. */
export function carryUnitsOf(
  place: { element: Y.XmlElement; from?: number },
  text: string,
  verification: Verification | null,
  tableCache: TableCache,
  recorded?: string,
): string | undefined {
  if (recorded !== undefined) return recorded;
  if (verification?.slides || verification?.sheets) return undefined;
  const line =
    (verification && wholeRowOf({ element: place.element, text }, verification, tableCache)) ||
    text;
  return hasFigure(line)
    ? unitsDigest(ownSectionUnitLines(place, false, unitsCacheFor(tableCache)))
    : undefined;
}

/** Appends a unit-line digest to a carry match key when present. */
export const withUnitsKey = (key: string, units: string | undefined): string =>
  units === undefined ? key : `${key}\u0000u:${units}`;

/** Picks the matching sentence in a Block by occurrence, falling back only when unique. */
export function matchSentenceOccurrence(
  sentences: readonly SelectedSentence[],
  blockId: string,
  occurrence: number,
  matches: (sentence: SelectedSentence) => boolean,
): SelectedSentence | undefined {
  const found = sentences.filter((each) => each.blockId === blockId && matches(each));
  return (
    found.find((each) => each.occurrence === occurrence) ??
    (found.length === 1 ? found[0] : undefined)
  );
}

/** `judgedWith` for a watch mark: its framing and optional own-section unit lines. */
export const watchJudgedWith = (
  framing?: string,
  units?: string,
): { judgedWith: JudgedWith } | Record<string, never> =>
  framing !== undefined ? { judgedWith: { framing, ...(units && { units }) } } : {};

export { hasFigure };
