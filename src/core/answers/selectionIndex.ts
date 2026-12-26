import { SIMPLIFIED } from "../../shared/hanVariants";
import { joinUnits, locationOf, quoteInUnits } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import {
  findQuote,
  type MatchOptions,
  type TextRange,
  withoutLigatures,
} from "../../shared/quoteMatch";
import { foldRadicals } from "../../shared/text";
import { sameRun } from "../../shared/units";
import {
  type AnnotationAnchor,
  type CitedSelection,
  MAX_CITED_PAGES,
  type SelectedPart,
} from "../api";
import { BOILERPLATE_PARAMETERS } from "../documents/boilerplate";
import type { PageText } from "../documents/passages";
import { type Matching, matchingOf } from "./citations";
import type { RecheckDocuments } from "./recheckDocuments";

export const CONTEXT_LENGTHS = [60, 24, 8] as const;
export const MOST_PLACES = 50;
const PLACES_WINDOW = 20_000;
const AROUND = 80;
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

export const isStrongSide = (text: string, fullEdge = false): boolean => {
  const k = keyOf(text, false);
  const cjk = HAS_CJK.test(k);
  return k.length >= (fullEdge ? (cjk ? 3 : 6) : cjk ? 6 : 16);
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

/** Pre-indexed flat word key over all units so whole-document re-anchoring only parses candidate windows. */
export function buildFlatIndex(units: readonly PageText[], lostLigatures: boolean) {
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

export function matchesInSlice(
  among: readonly PageText[],
  text: string,
  before: string,
  after: string,
  options: MatchOptions,
): MatchPlace[] {
  const { text: joined, starts } = joinUnits(among);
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
    const first = among.findIndex(
      (unit, index) => (starts[index] ?? 0) + unit.text.length > pStart,
    );
    const last = among.findLastIndex((_, index) => (starts[index] ?? 0) < pEnd);
    if (first < 0 || last < first) continue;
    const covered = among.slice(first, last + 1);
    const whole = covered[0]?.kind === "text";
    if (!whole) {
      if (covered.length > MAX_CITED_PAGES) continue;
      const [u0, u1] = covered;
      if (u0 && u1 && (u0.page === null || u1.page !== u0.page + 1 || !sameRun(u0, u1))) continue;
    }
    const offset = starts[first] ?? 0;
    const found = place.map((range) => ({ start: range.start - offset, end: range.end - offset }));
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

/** Shifts a moved highlight's stored anchor onto its new unit(s), leaving unfound anchors untouched. */
export function movedAnchor(
  anchor: AnnotationAnchor,
  pageFrom: number | null,
  pageTo: number | null,
): AnnotationAnchor {
  if (pageFrom === null) return anchor;
  const to = pageTo ?? pageFrom;
  const known = anchor.parts.flatMap((part) => (part.unit === null ? [] : [part.unit]));
  const minUnit = known.length > 0 ? Math.min(...known) : null;
  let changed = false;
  const parts = anchor.parts.map((part) => {
    if (part.unit === null || minUnit === null) return part;
    const shifted = Math.min(to, Math.max(pageFrom, part.unit + (pageFrom - minUnit)));
    if (shifted === part.unit) return part;
    changed = true;
    return { ...part, unit: shifted };
  });
  const unitChanged = anchor.unit !== undefined && anchor.unit !== pageFrom;
  if (!changed && !unitChanged) return anchor;
  return {
    ...anchor,
    parts,
    ...(anchor.unit !== undefined && { unit: pageFrom }),
  };
}

/** Captures surrounding words from the matched unit(s) when a newly created highlight lacks them. */
export function captureSelectionAround(
  documents: RecheckDocuments,
  documentId: string,
  cited: CitedSelection,
  parts: readonly SelectedPart[],
  around: { before?: string; after?: string } | undefined,
): { before?: string; after?: string } | undefined {
  if (parts.length === 0 || cited.contentHash === null || cited.quote.trim() === "") return around;
  const hasBefore = (parts[0]?.before ?? around?.before ?? "") !== "";
  const hasAfter = (parts.at(-1)?.after ?? around?.after ?? "") !== "";
  if (hasBefore && hasAfter) return around;
  const covered = documents.pageTexts(documentId, cited.contentHash, cited.pageFrom, cited.pageTo);
  if (covered.length === 0) return around;
  const matching = matchingOf(covered);
  const found = quoteInUnits(covered, cleanQuote(cited.quote), { ...matching, unique: true });
  if (!found || found.length === 0) return around;
  const joined = joinUnits(covered).text;
  const start = found[0]?.start ?? 0;
  const end = found.at(-1)?.end ?? 0;
  const before = hasBefore ? around?.before : joined.slice(Math.max(0, start - AROUND), start);
  const after = hasAfter ? around?.after : joined.slice(end, end + AROUND);
  if (!before && !after) return around;
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}
