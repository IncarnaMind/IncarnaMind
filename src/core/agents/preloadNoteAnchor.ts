import { plainText } from "../../shared/plainText";
import type { NoteSelectionBlock } from "../api";
import type { namedUnitsOf } from "./namedNotePlaces";
import type { NamedNote, NamedParagraph } from "./proposals";

export const normalizeMatch = (text: string): string => text.replace(/\s+/gu, " ").trim();

const plainParagraphWords = (text: string): string =>
  normalizeMatch(plainText(text.replace(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|>\s*)/u, "")));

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

function findQuoteUnits(
  markdown: string,
  units: ReturnType<typeof namedUnitsOf>,
  quote: string,
  allowed?: readonly number[],
  lastFirst = false,
): { start: number; end: number } | null {
  const needle = normalizeMatch(quote);
  if (needle === "") return null;
  const indices = allowed ?? units.map((_, i) => i);
  const starts = lastFirst ? indices.toReversed() : indices;
  const single = starts.find((idx) => {
    const unit = units[idx];
    return (
      unit !== undefined && normalizeMatch(markdown.slice(unit.start, unit.end)).includes(needle)
    );
  });
  if (single !== undefined) return { start: single, end: single };
  const lines = quote
    .split(/\r?\n/u)
    .map(normalizeMatch)
    .filter((line) => line !== "");
  if (lines.length >= 2) {
    const firstLine = lines[0] ?? "";
    for (const startIdx of starts) {
      const a = indices.indexOf(startIdx);
      const u = units[startIdx];
      if (!u || !normalizeMatch(markdown.slice(u.start, u.end)).includes(firstLine)) continue;
      let matched = 1;
      let lastIdx = startIdx;
      for (let b = a + 1; b < indices.length && matched < lines.length; b += 1) {
        const nextIdx = indices[b];
        const next = nextIdx !== undefined ? units[nextIdx] : undefined;
        if (!next || nextIdx === undefined) break;
        const target = lines[matched] ?? "";
        if (normalizeMatch(markdown.slice(next.start, next.end)).includes(target)) {
          matched += 1;
          lastIdx = nextIdx;
        }
      }
      if (matched === lines.length) {
        return { start: startIdx, end: lastIdx };
      }
    }
  }
  return null;
}

interface ContextSpan {
  start: number;
  end: number;
  /** The words before stopped matching, as after an edit, while the words after reach the selection. */
  endOnly: boolean;
}

/** Narrows a legacy top-level container selection by its `before`/`after` plain text. */
function narrowContainerByContext(
  paragraphs: readonly { paragraph: NamedParagraph; unitIdx: number }[],
  entry: NoteSelectionBlock,
): ContextSpan | null {
  const before = normalizeMatch(entry.before);
  const after = normalizeMatch(entry.after);
  if (before === "" && after === "") return null;
  const plains = paragraphs.map(({ paragraph }) => plainParagraphWords(paragraph.text));
  let first = 0;
  let bPos = 0;
  while (first < plains.length && bPos < before.length) {
    const piece = plains[first] ?? "";
    if (piece === "") {
      first += 1;
      continue;
    }
    if (before.startsWith(piece, bPos)) {
      const nextPos = bPos + piece.length;
      if (nextPos === before.length || before[nextPos] === " ") {
        bPos = nextPos + (before[nextPos] === " " ? 1 : 0);
        first += 1;
        continue;
      }
    }
    break;
  }
  let last = plains.length - 1;
  let aEnd = after.length;
  while (last >= first && aEnd > 0) {
    const piece = plains[last] ?? "";
    if (piece === "") {
      last -= 1;
      continue;
    }
    const startAt = aEnd - piece.length;
    if (startAt >= 0 && after.startsWith(piece, startAt)) {
      if (startAt === 0 || after[startAt - 1] === " ") {
        aEnd = startAt - (startAt > 0 && after[startAt - 1] === " " ? 1 : 0);
        last -= 1;
        continue;
      }
    }
    break;
  }
  if (first === 0 && last === plains.length - 1) return null;
  const startFound = (plains[first] ?? "").startsWith(before.slice(bPos));
  const endFound = (plains[last] ?? "").endsWith(after.slice(0, aEnd));
  const clampedFirst = Math.min(first, paragraphs.length - 1);
  const clampedLast = Math.max(clampedFirst, Math.min(last, paragraphs.length - 1));
  const startUnit = paragraphs[clampedFirst]?.unitIdx;
  const endUnit = paragraphs[clampedLast]?.unitIdx;
  return startUnit !== undefined && endUnit !== undefined
    ? {
        start: Math.min(startUnit, endUnit),
        end: Math.max(startUnit, endUnit),
        endOnly: endFound && !startFound,
      }
    : null;
}

/** Finds the unit span to center a long-Note window around, preferring innermost selection ids. */
export function findPreloadAnchor(
  note: NamedNote,
  units: ReturnType<typeof namedUnitsOf>,
  focus?: {
    readonly selection?: readonly NoteSelectionBlock[] | null;
    readonly quote?: string;
    readonly caret?: string;
  },
): { start: number; end: number; around: "selection" | "cursor" | "start" } {
  const markdown = note.text;
  let start = 0;
  let end = 0;
  let around: "selection" | "cursor" | "start" = "start";
  const selectionList = focus?.selection ?? [];
  const selectedIds = new Set(selectionList.map((each) => each.blockId));
  let containerFallback: { start: number; end: number } | null = null;

  if (selectedIds.size > 0) {
    const directIndices: number[] = [];
    const byContainer = new Map<string, { paragraph: NamedParagraph; unitIdx: number }[]>();
    for (const paragraph of note.paragraphs) {
      const idx = unitIndexForParagraph(units, Number(paragraph.name.slice(1)));
      if (idx < 0) continue;
      if (selectedIds.has(paragraph.blockId)) {
        directIndices.push(idx);
      } else if (paragraph.containerId !== undefined && selectedIds.has(paragraph.containerId)) {
        const list = byContainer.get(paragraph.containerId) ?? [];
        list.push({ paragraph, unitIdx: idx });
        byContainer.set(paragraph.containerId, list);
      }
    }
    if (directIndices.length > 0) {
      start = Math.min(...directIndices);
      end = Math.max(...directIndices);
      around = "selection";
    } else if (byContainer.size > 0) {
      const allContainerIndices = [
        ...new Set([...byContainer.values()].flatMap((list) => list.map((each) => each.unitIdx))),
      ].sort((a, b) => a - b);
      const spans: ContextSpan[] = [];
      for (const entry of selectionList) {
        const list = byContainer.get(entry.blockId);
        const span = list ? narrowContainerByContext(list, entry) : null;
        if (span) spans.push(span);
      }
      const first = Math.min(...spans.map((span) => span.start));
      const last = Math.max(...spans.map((span) => span.end));
      const quote = focus?.quote ?? "";
      // The same words can stand twice in a list: the copy the words around the selection reach is it.
      const quoteHit =
        findQuoteUnits(
          markdown,
          units,
          quote,
          allContainerIndices.filter((idx) => idx >= first && idx <= last),
          spans.length > 0 && spans.every((span) => span.endOnly),
        ) ?? findQuoteUnits(markdown, units, quote, allContainerIndices);
      if (quoteHit) {
        start = quoteHit.start;
        end = quoteHit.end;
        around = "selection";
      } else if (spans.length > 0) {
        start = first;
        end = last;
        around = "selection";
      } else if (allContainerIndices.length > 0) {
        containerFallback = {
          start: allContainerIndices[0] ?? 0,
          end: allContainerIndices.at(-1) ?? 0,
        };
      }
    }
  }
  if (around === "start" && focus?.quote && focus.quote.trim() !== "") {
    const quoteHit = findQuoteUnits(markdown, units, focus.quote);
    if (quoteHit) {
      start = quoteHit.start;
      end = quoteHit.end;
      around = "selection";
    }
  }
  if (around === "start" && containerFallback !== null) {
    start = containerFallback.start;
    end = containerFallback.end;
    around = "selection";
  }
  if (around === "start" && focus?.caret && focus.caret.trim() !== "") {
    const needle = normalizeMatch(focus.caret);
    const idx = units.findIndex((unit) =>
      normalizeMatch(markdown.slice(unit.start, unit.end)).includes(needle),
    );
    if (idx >= 0) {
      start = idx;
      end = idx;
      around = "cursor";
    }
  }
  return { start, end, around };
}
