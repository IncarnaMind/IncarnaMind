import { SIMPLIFIED } from "../../shared/hanVariants";
import { joinUnits, locationOf, quoteInUnits } from "../../shared/locations";
import { hasPictureText, ownPart } from "../../shared/pictureText";
import {
  findQuote,
  type MatchOptions,
  type TextRange,
  withoutLigatures,
} from "../../shared/quoteMatch";
import { foldRadicals } from "../../shared/text";
import { sameRun } from "../../shared/units";
import { MAX_CITED_PAGES, type SelectedPart } from "../api";
import { BOILERPLATE_PARAMETERS } from "../documents/boilerplate";
import type { PageText } from "../documents/passages";
import type { Matching } from "./citations";

export const CONTEXT_LENGTHS = [60, 24, 8] as const;
export const MOST_PLACES = 50;
const PLACES_WINDOW = 20_000;
const HAS_CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

export interface MatchPlace {
  covered: PageText[];
  found: TextRange[];
  locationKey: string;
  pageFrom: number | null;
  pageTo: number | null;
}

export function contextOf(text: string, length: number, side: "before" | "after"): string {
  if (length === 0) return "";
  if (side === "before") {
    const tail = text.slice(-length);
    return tail.length < text.length ? tail.replace(/^\S+(?=\s)/u, "") : tail;
  }
  const head = text.slice(0, length);
  return head.length < text.length ? head.replace(/(?<=\s)\S+$/u, "") : head;
}

export function keyOf(text: string, lostLigatures: boolean): string {
  let out = foldRadicals(text).normalize("NFKC").toLowerCase().replaceAll("ς", "σ");
  if (HAS_CJK.test(out)) {
    let mapped = "";
    for (const ch of out) mapped += SIMPLIFIED.get(ch) ?? ch;
    out = mapped;
  }
  out = out.replace(NON_WORD, "");
  return lostLigatures ? withoutLigatures(out) : out;
}

export const isShortQuote = (text: string): boolean => {
  const k = keyOf(text, false);
  return k.length < (HAS_CJK.test(k) ? 10 : 24);
};

export const isStrongSide = (text: string): boolean => {
  const k = keyOf(text, false);
  return k.length >= (HAS_CJK.test(k) ? 6 : 16);
};

export function uniquePlace(places: readonly MatchPlace[]): MatchPlace | null {
  const [one] = places;
  if (!one || places.length > MOST_PLACES) return null;
  return places.every((each) => each.locationKey === one.locationKey) ? one : null;
}

export function shortOnOldUnits(
  covered: readonly PageText[],
  text: string,
  around: { before: string; after: string },
  options: MatchOptions,
): MatchPlace | null {
  if (covered.length === 0) return null;
  for (const length of CONTEXT_LENGTHS) {
    const before = contextOf(around.before, length, "before");
    const after = contextOf(around.after, length, "after");
    const byBefore =
      keyOf(before, false) !== ""
        ? uniquePlace(matchesInSlice(covered, text, before, "", options))
        : null;
    const byAfter =
      keyOf(after, false) !== ""
        ? uniquePlace(matchesInSlice(covered, text, "", after, options))
        : null;
    if (byBefore && (!byAfter || byAfter.locationKey === byBefore.locationKey)) return byBefore;
    if (byAfter && !byBefore) return byAfter;
  }
  return null;
}

function indexFlat(units: readonly PageText[], lostLigatures: boolean) {
  const starts: number[] = [];
  let flat = "";
  for (const unit of units) {
    starts.push(flat.length);
    flat += keyOf(unit.text, lostLigatures);
  }
  const unitAt = (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  return (probe: string): [number, number][] | null => {
    if (probe.length < 4) return null;
    const ranges: [number, number][] = [];
    let from = 0;
    for (let hits = 0; hits <= MOST_PLACES; hits++) {
      const at = flat.indexOf(probe, from);
      if (at < 0) break;
      const first = unitAt(at);
      const last = unitAt(at + probe.length - 1);
      const prev = ranges.at(-1);
      if (prev && first <= prev[1] + 1) prev[1] = Math.max(prev[1], last);
      else ranges.push([first, last]);
      from = at + 1;
    }
    return ranges;
  };
}

/** Pre-indexed flat word key over all units so whole-document re-anchoring only parses candidate windows. */
export function buildFlatIndex(units: readonly PageText[], lostLigatures: boolean) {
  const full = indexFlat(units, lostLigatures);
  if (!units.some(hasPictureText)) return full;
  const own = indexFlat(units.map(ownPart), lostLigatures);
  return (probe: string): [number, number][] | null => {
    const a = own(probe);
    const b = full(probe);
    return a && b ? [...a, ...b] : null;
  };
}

function placesOf(text: string, quote: string, options: MatchOptions): TextRange[][] {
  const places: TextRange[][] = [];
  const overlap = quote.length * 2 + 200;
  for (let from = 0; from < text.length && places.length <= MOST_PLACES; ) {
    const found = findQuote(text.slice(from, from + PLACES_WINDOW + overlap), quote, options);
    const first = found?.[0];
    if (!found || !first || first.start >= PLACES_WINDOW) {
      from += PLACES_WINDOW;
      continue;
    }
    places.push(found.map((range) => ({ start: range.start + from, end: range.end + from })));
    from += first.start + 1;
  }
  return places;
}

function matchesInJoined(
  searched: readonly PageText[],
  original: readonly PageText[],
  text: string,
  before: string,
  after: string,
  options: MatchOptions,
): MatchPlace[] {
  const { text: joined, starts } = joinUnits(searched);
  const spans = placesOf(joined, `${before}${text}${after}`, options);
  const results: MatchPlace[] = [];
  for (const span of spans) {
    let place: TextRange[];
    if (before === "" && after === "") {
      place = span;
    } else {
      const start = span[0]?.start ?? 0;
      const end = span.at(-1)?.end ?? 0;
      const inSpan = joined.slice(start, end);
      const from =
        before.trim() === "" ? 0 : (findQuote(inSpan, before, options)?.at(-1)?.end ?? 0);
      const inner = findQuote(inSpan.slice(from), text, options);
      if (!inner) continue;
      place = inner.map((range) => ({
        start: range.start + start + from,
        end: range.end + start + from,
      }));
    }
    const pStart = place[0]?.start ?? 0;
    const pEnd = place.at(-1)?.end ?? 0;
    const first = searched.findIndex(
      (unit, index) => (starts[index] ?? 0) + unit.text.length > pStart,
    );
    const last = searched.findLastIndex((_, index) => (starts[index] ?? 0) < pEnd);
    if (first < 0 || last < first) continue;
    const covered = original.slice(first, last + 1);
    const whole = covered[0]?.kind === "text";
    if (!whole) {
      if (covered.length > MAX_CITED_PAGES) continue;
      const [u0, u1] = covered;
      if (u0 && u1 && (u0.page === null || u1.page !== u0.page + 1 || !sameRun(u0, u1))) continue;
    }
    const { starts: origStarts } = joinUnits(covered);
    const found =
      searched === original
        ? place.map((r) => ({
            start: r.start - (starts[first] ?? 0),
            end: r.end - (starts[first] ?? 0),
          }))
        : place.flatMap((range) =>
            covered.flatMap((_, k) => {
              const base = starts[first + k] ?? 0;
              const from = Math.max(range.start, base);
              const to = Math.min(range.end, base + (searched[first + k]?.text.length ?? 0));
              const shift = (origStarts[k] ?? 0) - base;
              return from < to ? [{ start: from + shift, end: to + shift }] : [];
            }),
          );
    results.push({
      covered,
      found,
      locationKey: JSON.stringify(locationOf(covered, found)),
      pageFrom: whole ? null : (covered[0]?.page ?? null),
      pageTo: whole ? null : (covered.at(-1)?.page ?? null),
    });
  }
  return results;
}

export function matchesInSlice(
  among: readonly PageText[],
  text: string,
  before: string,
  after: string,
  options: MatchOptions,
): MatchPlace[] {
  if (among.some(hasPictureText)) {
    const own = matchesInJoined(among.map(ownPart), among, text, before, after, options);
    if (own.length > 0) return own;
  }
  return matchesInJoined(among, among, text, before, after, options);
}

export function withoutRunningLines(
  part: SelectedPart,
  unit: PageText,
  matching: Matching,
): string {
  const lines = part.text.split("\n").filter((line) => line.trim() !== "");
  const { edgeLines } = BOILERPLATE_PARAMETERS;
  const top = part.linesBefore === undefined ? 0 : Math.max(0, edgeLines - part.linesBefore);
  const foot = part.linesAfter === undefined ? 0 : Math.max(0, edgeLines - part.linesAfter);
  const pageStart = unit.text.length - unit.text.trimStart().length;
  const pageEnd = unit.text.trimEnd().length;
  for (let cut = 0; cut <= top + foot; cut++) {
    for (let fromTop = Math.min(cut, top); fromTop >= 0 && cut - fromTop <= foot; fromTop--) {
      const fromFoot = cut - fromTop;
      const kept = lines.slice(fromTop, lines.length - fromFoot);
      if (kept.length === 0) return "";
      const found = quoteInUnits([unit], kept.join("\n"), matching);
      if (!found) continue;
      if (fromTop > 0 && (found[0]?.start ?? 0) > pageStart) continue;
      if (fromFoot > 0 && (found.at(-1)?.end ?? 0) < pageEnd) continue;
      return kept.join("\n");
    }
  }
  return part.text;
}

export function unitAround(
  units: readonly PageText[],
  around: { before?: string; after?: string } | undefined,
  matching: Matching,
): PageText | undefined {
  if (!around) return undefined;
  const before = (around.before ?? "").trim();
  const after = (around.after ?? "").trim();
  const probes = [
    before.slice(-60).replace(/^\S+\s/, ""),
    before.slice(-30).replace(/^\S+\s/, ""),
    after.slice(0, 60).replace(/\s\S+$/, ""),
    after.slice(0, 30),
  ].filter((probe) => probe.trim() !== "");
  for (const probe of probes) {
    const on = units.filter((unit) => quoteInUnits([unit], probe, matching));
    if (on.length === 1) return on[0];
  }
  return undefined;
}
