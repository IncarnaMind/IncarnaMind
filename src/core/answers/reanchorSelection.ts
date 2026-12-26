import { holdsListNumber } from "../../shared/listNumbers";
import { joinUnits, locationOf, numbersIn, quoteInUnits } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import { ELLIPSIS, findQuote, type MatchOptions, type TextRange } from "../../shared/quoteMatch";
import { readableQuote, readableQuoteText } from "../../shared/readableQuote";
import type { AnnotationAnchor, CitedArea, CitedSelection, SelectedPart } from "../api";
import type { PageText } from "../documents/passages";
import { type CheckResult, matchingOf, type PageRange, unsureWordsCovered } from "./citations";
import type { RecheckDocuments } from "./recheckDocuments";
import { movedAnchor } from "./selectionAnchor";
import {
  buildFlatIndex,
  CONTEXT_LENGTHS,
  contextOf,
  isShortQuote,
  isStrongSide,
  keyOf,
  type MatchPlace,
  MOST_PLACES,
  matchesInSlice,
  shortOnOldUnits,
  uniquePlace,
  unitAround,
  withoutRunningLines,
} from "./selectionIndex";

const FOUND: CheckResult = { check: "found", checkReason: null };
const NOT_ON_PAGES: CheckResult = { check: "not-found", checkReason: "quote-not-on-pages" };
const IN_SEVERAL_PLACES: CheckResult = { check: "not-found", checkReason: "in-several-places" };
const HAS_RADICAL = /[\u2f00-\u2fd5]/u;

const isLocated = (res: CitedSelection) =>
  res.check === "found" || (res.check === "cant-check" && res.checkReason === "unsure-word");

/** Re-anchors a batch of User highlights against one Document version, loading its pages once. */
export function reanchorSelections(
  documents: RecheckDocuments,
  documentId: string,
  contentHash: string,
  items: readonly { anchor: AnnotationAnchor; quote: string }[],
): (CitedSelection & { anchor: AnnotationAnchor })[] {
  const units = documents.pageTexts(documentId, contentHash, null, null);
  const matching = matchingOf(units);
  const numbers = numbersIn(units);
  const options: MatchOptions = { ...matching, numbers };
  const yourNoteAt = documents.yourNoteAt?.(documentId, contentHash) ?? null;
  const allBlank = units.every((unit) => unit.text.trim() === "");
  const unitByPage = new Map<number, PageText>();
  for (const unit of units) if (unit.page !== null) unitByPage.set(unit.page, unit);
  const useIndex =
    units.length > 1 && numbers === false && !units.some((unit) => holdsListNumber(unit.text));
  const windowsFor = useIndex ? buildFlatIndex(units, matching.lostLigatures === true) : null;
  const passagesCache = new Map<string, readonly { id: string; text: string }[]>();

  const inRange = (range: PageRange) =>
    units.filter(
      (unit) =>
        range.pageFrom === null ||
        range.pageTo === null ||
        (unit.page !== null && unit.page >= range.pageFrom && unit.page <= range.pageTo),
    );
  const passageFor = (range: PageRange, quote: string): string | null => {
    const key = `${range.pageFrom ?? ""}:${range.pageTo ?? ""}`;
    let covering = passagesCache.get(key);
    if (!covering) {
      covering = documents.passagesCovering(documentId, range.pageFrom, range.pageTo) ?? [];
      passagesCache.set(key, covering);
    }
    return (
      covering.find((passage) => quote !== "" && findQuote(passage.text, quote, matching))?.id ??
      covering[0]?.id ??
      null
    );
  };
  const buildResult = (
    check: CheckResult,
    range: PageRange,
    quote: string,
    found?: readonly TextRange[],
    coveredUnits?: readonly PageText[],
  ): CitedSelection => {
    const covered = coveredUnits ?? inRange(range);
    const held = check.check === "found" || check.checkReason === "unsure-word";
    const loc =
      range.pageFrom !== null && range.pageTo !== null
        ? locationOf(covered, held ? (found ?? quoteInUnits(covered, quote, matching)) : null)
        : covered[0]?.kind === "text"
          ? locationOf(covered, held ? (found ?? quoteInUnits(covered, quote, matching)) : null)
          : null;
    return {
      ...check,
      contentHash,
      passageId: passageFor(range, quote),
      ...(yourNoteAt && { yourNoteAt }),
      ...range,
      location: loc,
      quote,
    };
  };
  const withArea = (
    cited: CitedSelection,
    area: CitedArea | undefined,
    unit: number | null,
  ): CitedSelection => {
    if (!area) return cited;
    const on = unit === null ? undefined : unitByPage.get(unit);
    const location = cited.location ?? (on ? locationOf([on], null) : null);
    return location ? { ...cited, location: { ...location, area } } : cited;
  };
  const findAcross = (text: string, before: string, after: string): MatchPlace[] => {
    const query = `${before}${text}${after}`;
    if (windowsFor && !ELLIPSIS.test(query) && !HAS_RADICAL.test(query)) {
      const windows = windowsFor(keyOf(query, matching.lostLigatures === true));
      if (windows !== null) {
        const found: MatchPlace[] = [];
        const seen = new Set<string>();
        for (const [from, to] of windows) {
          for (const place of matchesInSlice(
            units.slice(from, to + 1),
            text,
            before,
            after,
            options,
          )) {
            const id = `${place.pageFrom}:${place.pageTo}:${place.found[0]?.start}`;
            if (!seen.has(id)) {
              seen.add(id);
              found.push(place);
            }
          }
          if (found.length > MOST_PLACES) break;
        }
        return found;
      }
    }
    return matchesInSlice(units, text, before, after, options);
  };
  const finalizePlace = (place: MatchPlace, otherwise: PageRange): CitedSelection => {
    const quote = readableQuote(joinUnits(place.covered).text, place.found);
    const ranges = quoteInUnits(place.covered, cleanQuote(quote), matching);
    if (!ranges) return buildResult(NOT_ON_PAGES, otherwise, quote);
    const unsure = unsureWordsCovered(place.covered, ranges);
    return buildResult(
      unsure.length > 0 ? { check: "cant-check", checkReason: "unsure-word", unsure } : FOUND,
      { pageFrom: place.pageFrom, pageTo: place.pageTo },
      quote,
      place.found,
      place.covered,
    );
  };
  const inOldRange = (places: readonly MatchPlace[], oldRange: PageRange): MatchPlace | null => {
    const { pageFrom, pageTo } = oldRange;
    if (pageFrom === null || pageTo === null) return null;
    return uniquePlace(
      places.filter(
        (place) =>
          place.pageFrom !== null &&
          place.pageTo !== null &&
          place.pageFrom >= pageFrom &&
          place.pageTo <= pageTo,
      ),
    );
  };
  const tryOldRange = (
    oldRange: PageRange,
    parts: readonly SelectedPart[],
    around: { before: string; after: string },
    fallbackText: string,
  ): CitedSelection | null => {
    const kept = parts.flatMap((part) => {
      const unit = part.unit === null ? undefined : unitByPage.get(part.unit);
      const text = unit ? withoutRunningLines(part, unit, matching) : part.text;
      return text.trim() === "" ? [] : [{ unit: part.unit, text }];
    });
    const text = kept.length > 0 ? kept.map((each) => each.text).join("\n") : fallbackText;
    const covered = inRange(oldRange);
    const [head] = covered;
    if (!head) return null;
    const at = units.indexOf(head);
    const from = Math.max(0, at - 1);
    const wider = units.slice(from, at + covered.length + 1);
    for (const length of [...CONTEXT_LENGTHS, 0] as const) {
      const before = contextOf(around.before, length, "before");
      const after = contextOf(around.after, length, "after");
      if (length > 0 && before === "" && after === "") continue;
      const found = matchesInSlice(wider, text, before, after, options);
      const single = inOldRange(found, oldRange);
      if (single) return finalizePlace(single, oldRange);
      if (found.length > 0) return null;
    }
    return null;
  };
  const locateText = (
    text: string,
    around: { before: string; after: string },
    oldRange: PageRange,
    parts: readonly SelectedPart[],
  ): CitedSelection => {
    const hasAround = keyOf(around.before, false) !== "" || keyOf(around.after, false) !== "";
    const short = hasAround && isShortQuote(text);
    for (const length of CONTEXT_LENGTHS) {
      const before = contextOf(around.before, length, "before");
      const after = contextOf(around.after, length, "after");
      if (before === "" && after === "") continue;
      const full = before === around.before && after === around.after;
      let places: MatchPlace[] = [];
      if (before !== "" && after !== "") {
        if (!short || full || isStrongSide(`${before} ${after}`)) {
          places = findAcross(text, before, after);
        }
        if (places.length === 0) {
          const byBefore =
            !short || isStrongSide(before) ? uniquePlace(findAcross(text, before, "")) : null;
          const byAfter =
            !short || isStrongSide(after) ? uniquePlace(findAcross(text, "", after)) : null;
          if (byBefore && (!byAfter || byAfter.locationKey === byBefore.locationKey))
            places = [byBefore];
          else if (byAfter && !byBefore) places = [byAfter];
        }
      } else if (!short || isStrongSide(before || after)) {
        places = findAcross(text, before, after);
      }
      if (places.length === 0) continue;
      const single = uniquePlace(places) ?? inOldRange(places, oldRange);
      return single
        ? finalizePlace(single, oldRange)
        : buildResult(IN_SEVERAL_PLACES, oldRange, readableQuoteText(text));
    }
    if (short) {
      const covered =
        oldRange.pageFrom !== null && oldRange.pageTo !== null
          ? inRange(oldRange)
          : units.length === 1
            ? units
            : [];
      const stayed = shortOnOldUnits(covered, text, around, options);
      return stayed
        ? finalizePlace(stayed, oldRange)
        : buildResult(NOT_ON_PAGES, oldRange, readableQuoteText(text));
    }
    const bare = findAcross(text, "", "");
    if (bare.length === 0) return buildResult(NOT_ON_PAGES, oldRange, readableQuoteText(text));
    const single = uniquePlace(bare);
    if (single) return finalizePlace(single, oldRange);
    const preferred = tryOldRange(oldRange, parts, around, text);
    return preferred ?? buildResult(IN_SEVERAL_PLACES, oldRange, readableQuoteText(text));
  };

  return items.map(({ anchor, quote: storedQuote }) => {
    const raw = anchor.parts.map((part) => part.text).join("\n");
    const all = readableQuoteText(raw);
    const known = anchor.parts.flatMap((part) => (part.unit === null ? [] : [part.unit]));
    const oldRange: PageRange =
      known.length > 0
        ? { pageFrom: Math.min(...known), pageTo: Math.max(...known) }
        : { pageFrom: null, pageTo: null };
    if (anchor.area && raw.trim() === "") {
      const unit = anchor.unit ?? anchor.parts[0]?.unit ?? null;
      const on = unit !== null ? unitByPage.get(unit) : unitAround(units, anchor.around, matching);
      const location = on ? locationOf([on], null) : null;
      return {
        check: "cant-check",
        checkReason: "picture",
        contentHash,
        passageId: null,
        pageFrom: on?.page ?? null,
        pageTo: on?.page ?? null,
        location: location ? { ...location, area: anchor.area } : null,
        quote: "",
        anchor,
      };
    }
    if (allBlank) {
      return {
        ...withArea(
          buildResult({ check: "cant-check", checkReason: "no-text" }, oldRange, all),
          anchor.area,
          anchor.unit ?? null,
        ),
        anchor,
      };
    }
    const around = {
      before: anchor.parts[0]?.before ?? anchor.around?.before ?? "",
      after: anchor.parts.at(-1)?.after ?? anchor.around?.after ?? "",
    };
    const hasEdgeHints = anchor.parts.some(
      (part) => part.linesBefore !== undefined || part.linesAfter !== undefined,
    );
    let cited = locateText(raw, around, oldRange, anchor.parts);
    if (!isLocated(cited) && hasEdgeHints && storedQuote.trim() !== "" && storedQuote !== raw) {
      const retry = locateText(storedQuote, around, oldRange, anchor.parts);
      if (isLocated(retry)) cited = retry;
    }
    const final = withArea(cited, anchor.area, anchor.unit ?? null);
    return {
      ...final,
      anchor: isLocated(final) ? movedAnchor(anchor, final.pageFrom, final.pageTo) : anchor,
    };
  });
}
