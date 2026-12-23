import type { NoteSelectionBlock } from "../api";
import type { namedUnitsOf } from "./namedNotePlaces";
import type { NamedNote } from "./proposals";

export const normalizeMatch = (text: string): string => text.replace(/\s+/gu, " ").trim();

function unitIndexForParagraph(
  units: ReturnType<typeof namedUnitsOf>,
  paragraphNumber: number,
): number {
  return units.findIndex(
    (unit) =>
      unit.minN !== null &&
      unit.maxN !== null &&
      paragraphNumber >= unit.minN &&
      paragraphNumber <= unit.maxN,
  );
}

const holds = (markdown: string, unit: { start: number; end: number }, words: string): boolean =>
  normalizeMatch(markdown.slice(unit.start, unit.end)).includes(words);

function findQuoteUnits(
  markdown: string,
  units: ReturnType<typeof namedUnitsOf>,
  quote: string,
): { start: number; end: number } | null {
  const needle = normalizeMatch(quote);
  if (needle === "") return null;
  const single = units.findIndex((unit) => holds(markdown, unit, needle));
  if (single >= 0) return { start: single, end: single };
  const lines = quote
    .split(/\r?\n/u)
    .map(normalizeMatch)
    .filter((line) => line !== "");
  if (lines.length < 2) return null;
  for (const [start, first] of units.entries()) {
    if (!holds(markdown, first, lines[0] ?? "")) continue;
    let matched = 1;
    let end = start;
    for (let next = start + 1; next < units.length && matched < lines.length; next += 1) {
      const unit = units[next];
      if (unit && holds(markdown, unit, lines[matched] ?? "")) {
        matched += 1;
        end = next;
      }
    }
    if (matched === lines.length) return { start, end };
  }
  return null;
}

/** Finds the unit span to center a long-Note window around. */
export function findPreloadAnchor(
  note: NamedNote,
  units: ReturnType<typeof namedUnitsOf>,
  focus?: {
    readonly selection?: readonly NoteSelectionBlock[] | null;
    readonly quote?: string;
    readonly caret?: string;
  },
): { start: number; end: number; around: "selection" | "cursor" | "start" } {
  const selectedIds = new Set(focus?.selection?.map((each) => each.blockId));
  const chosen = note.paragraphs
    .filter((paragraph) => selectedIds.has(paragraph.blockId))
    .map((paragraph) => unitIndexForParagraph(units, Number(paragraph.name.slice(1))))
    .filter((idx) => idx >= 0);
  if (chosen.length > 0) {
    return { start: Math.min(...chosen), end: Math.max(...chosen), around: "selection" };
  }
  const quoted = findQuoteUnits(note.text, units, focus?.quote ?? "");
  if (quoted) return { ...quoted, around: "selection" };
  const caret = normalizeMatch(focus?.caret ?? "");
  const at = caret === "" ? -1 : units.findIndex((unit) => holds(note.text, unit, caret));
  return at >= 0 ? { start: at, end: at, around: "cursor" } : { start: 0, end: 0, around: "start" };
}
