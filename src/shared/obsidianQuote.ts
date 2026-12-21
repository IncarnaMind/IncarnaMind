/**
 * Obsidian vault note quote projection (#576): reads a vault note's shown words
 * (omitting `[[`, path before `|`, `]]`, `![[`, and `==`) with a raw-offset map,
 * then maps a matched quote back to the file's own raw characters.
 */
import { quoteInUnits } from "./locations";
import type { Block, Inline } from "./markdownParse";
import type { MatchOptions } from "./quoteMatch";
import type { UnitText } from "./units";

interface MarkSpan {
  open: number;
  labelStart: number;
  labelEnd: number;
  close: number;
}

/** Projects a vault note's raw text to its shown words with a raw-offset map per character. */
export function vaultShownText(raw: string, parse: (source: string) => Block[]) {
  const skips: { start: number; end: number }[] = [];
  const marks: MarkSpan[] = [];
  const addMark = (open: number, labelStart: number, labelEnd: number, close: number) => {
    if (labelStart > open) skips.push({ start: open, end: labelStart });
    if (close > labelEnd) skips.push({ start: labelEnd, end: close });
    marks.push({ open, labelStart, labelEnd, close });
  };
  const walkInlines = (list: readonly Inline[]) => {
    for (const n of list) {
      if (n.kind === "vaultLink" || n.kind === "vaultEmbed") {
        addMark(n.rawStart, n.labelStart, n.labelEnd, n.rawEnd);
        if (n.kind === "vaultLink") walkInlines(n.children);
      } else if (n.kind === "highlight") {
        addMark(n.rawStart, n.rawStart + 2, n.rawEnd - 2, n.rawEnd);
        walkInlines(n.children);
      } else if ("children" in n) walkInlines(n.children);
    }
  };
  const walkBlocks = (list: readonly Block[]) => {
    for (const b of list) {
      if (b.kind === "heading" || b.kind === "paragraph") walkInlines(b.inlines);
      else if (b.kind === "quote") {
        if (b.callout?.title) walkInlines(b.callout.title);
        walkBlocks(b.blocks);
      } else if (b.kind === "list") {
        for (const item of b.items) {
          walkInlines(item.inlines);
          walkBlocks(item.children);
        }
      } else if (b.kind === "table") {
        for (const row of [b.head, ...b.rows]) for (const cell of row) walkInlines(cell);
      }
    }
  };
  walkBlocks(parse(raw));
  if (skips.length === 0) {
    return { text: raw, map: Array.from({ length: raw.length }, (_, i) => i), marks };
  }
  skips.sort((a, b) => a.start - b.start || a.end - b.end);
  let text = "";
  const map: number[] = [];
  let cursor = 0;
  for (const skip of skips) {
    const from = Math.max(cursor, skip.start);
    if (from > cursor) {
      text += raw.slice(cursor, from);
      for (let i = cursor; i < from; i++) map.push(i);
    }
    if (skip.end > cursor) cursor = skip.end;
  }
  if (cursor < raw.length) {
    text += raw.slice(cursor);
    for (let i = cursor; i < raw.length; i++) map.push(i);
  }
  return { text, map, marks };
}

/** Finds a shown-words quote in vault Units and returns the file's own raw characters for it. */
export function quoteInVaultUnits<T extends UnitText>(
  units: readonly T[],
  quote: string,
  matching: Pick<MatchOptions, "lostLigatures">,
  parse: (source: string) => Block[],
): string | null {
  if (quote.trim() === "") return null;
  const projected = units.map((unit) => ({ unit, shown: vaultShownText(unit.text, parse) }));
  const ranges = quoteInUnits(
    projected.map(({ unit, shown }) => ({ ...unit, text: shown.text })),
    quote,
    matching,
  );
  if (!ranges?.length) return null;
  const map: number[] = [];
  const marks: MarkSpan[] = [];
  let joinedRaw = "";
  for (let i = 0; i < projected.length; i++) {
    const entry = projected[i];
    if (!entry) continue;
    if (i > 0) {
      map.push(joinedRaw.length);
      joinedRaw += "\n";
    }
    const base = joinedRaw.length;
    joinedRaw += entry.unit.text;
    for (const off of entry.shown.map) map.push(base + off);
    for (const m of entry.shown.marks) {
      marks.push({
        open: base + m.open,
        labelStart: base + m.labelStart,
        labelEnd: base + m.labelEnd,
        close: base + m.close,
      });
    }
  }
  const pieces: string[] = [];
  for (const range of ranges) {
    if (range.end <= range.start) continue;
    let rawStart = map[range.start];
    const lastOffset = map[range.end - 1];
    if (rawStart === undefined || lastOffset === undefined) return null;
    let rawEnd = lastOffset + 1;
    for (const m of marks) {
      if (rawStart === m.labelStart && rawEnd > m.labelEnd) rawStart = m.open;
      if (rawEnd === m.labelEnd && rawStart < m.labelStart) rawEnd = m.close;
    }
    pieces.push(joinedRaw.slice(rawStart, rawEnd));
  }
  if (pieces.length === 0) return null;
  const recovered = pieces.join(" ... ");
  return quoteInUnits(units, recovered, matching) ? recovered : null;
}
