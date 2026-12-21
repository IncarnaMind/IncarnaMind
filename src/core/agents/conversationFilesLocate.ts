/**
 * Locates the exact 1-based line and location label of a Passage or Note Block inside a
 * conversation's laid-out `library/` copy, built directly on the block formatters in
 * `./conversationFilesPagedText` that write the copy (#4854).
 */
import { wideRowLabels } from "../answers/wideRows";
import { groupOf } from "../documents/passages";
import { countNewlines, type LaidOutCopyBlock } from "./conversationFilesPagedText";

const stripBrackets = (label: string | null): string | undefined => {
  if (!label) return undefined;
  const trimmed =
    label.startsWith("[") && label.endsWith("]") ? label.slice(1, -1).trim() : label.trim();
  return trimmed !== "" ? trimmed : undefined;
};

/**
 * Exact 1-based line and location label of a Passage inside a Document's laid-out copy, derived
 * from `formatDocumentUnitBlocks` / `formatFallbackPassageBlocks`. Returns null when the Passage
 * cannot be placed reliably.
 */
export function locatePassageInBlocks(
  blocks: readonly LaidOutCopyBlock[],
  passage: {
    readonly text: string;
    readonly pageFrom: number | null;
    readonly pageTo: number | null;
    readonly position?: number;
  },
): { readonly line: number; readonly location?: string } | null {
  if (blocks.length === 0 || passage.text.trim() === "") return null;
  const isFallback = blocks[0]?.fallback !== undefined;
  if (isFallback) {
    const pos = passage.position;
    if (pos !== undefined && blocks[pos]?.fallback?.text === passage.text) {
      const location = stripBrackets(blocks[pos]?.label ?? null);
      return { line: blocks[pos].bodyStartLine, ...(location && { location }) };
    }
    const exact =
      blocks.find(
        (each) =>
          each.fallback?.text === passage.text &&
          (passage.pageFrom === null || each.fallback.page === passage.pageFrom),
      ) ?? blocks.find((each) => each.fallback?.text === passage.text);
    if (!exact) return null;
    const location = stripBrackets(exact.label);
    return { line: exact.bodyStartLine, ...(location && { location }) };
  }

  const ordered: number[] = [];
  const seen = new Set<number>();
  const add = (index: number) => {
    if (!seen.has(index)) {
      seen.add(index);
      ordered.push(index);
    }
  };
  if (passage.pageFrom !== null) {
    for (let i = 0; i < blocks.length; i += 1) {
      if (blocks[i]?.unit?.page === passage.pageFrom) add(i);
    }
  }
  if (passage.pageFrom !== null && passage.pageTo !== null) {
    for (let i = 0; i < blocks.length; i += 1) {
      const page = blocks[i]?.unit?.page;
      if (page !== null && page !== undefined && page >= passage.pageFrom && page <= passage.pageTo)
        add(i);
    }
  }
  for (let i = 0; i < blocks.length; i += 1) add(i);

  const combinedFrom = (startIdx: number): string => {
    const unit = blocks[startIdx]?.unit;
    if (!unit) return "";
    const grp = groupOf(unit);
    let text = unit.text.trimEnd();
    const needed = unit.text.length + passage.text.length;
    for (let j = startIdx + 1; j < blocks.length && text.length < needed; j += 1) {
      const next = blocks[j]?.unit;
      if (!next || groupOf(next) !== grp) break;
      const trimmed = next.text.trim();
      if (trimmed !== "") text += `\n\n${trimmed}`;
    }
    return text;
  };

  for (const i of ordered) {
    const block = blocks[i];
    const unit = block?.unit;
    if (!block || !unit || unit.text.trim() === "") continue;
    const combined = combinedFrom(i);
    const idx = combined.indexOf(passage.text);
    if (idx < 0 || idx >= unit.text.length) continue;
    const wide = unit.kind === "rows" && wideRowLabels(unit) !== null;
    const lineOffset = wide ? 0 : countNewlines(unit.text.slice(0, idx));
    const location = stripBrackets(block.label);
    return { line: block.bodyStartLine + lineOffset, ...(location && { location }) };
  }

  const pLines = passage.text
    .split("\n")
    .map((each) => each.trim())
    .filter((each) => each !== "");
  const first = pLines[0];
  if (!first) return null;
  for (const i of ordered) {
    const block = blocks[i];
    const unit = block?.unit;
    if (!block || !unit || unit.text.trim() === "") continue;
    const lines = unit.text.split("\n");
    const matchIdx = lines.findIndex((each) => each.trim() === first || each.includes(first));
    if (matchIdx < 0) continue;
    const wide = unit.kind === "rows" && wideRowLabels(unit) !== null;
    const location = stripBrackets(block.label);
    return { line: block.bodyStartLine + (wide ? 0 : matchIdx), ...(location && { location }) };
  }
  return null;
}

const normaliseMdLine = (line: string): string =>
  line
    .replace(/^\s*(?:#{1,6}\s+|(?:>\s*)+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/\[\^\d+\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Exact 1-based line of a matched `mind_blocks` Block inside a laid-out Note Markdown copy (#4854). */
export function locateNoteBlockInCopy(
  noteMarkdown: string,
  block: { readonly text: string; readonly heading?: string },
): { readonly line: number; readonly location?: string } | null {
  const targetLines = block.text
    .split("\n")
    .map((each) => normaliseMdLine(each))
    .filter((each) => each !== "");
  const first = targetLines[0];
  if (!first) return null;
  const mdLines = noteMarkdown.split("\n").map(normaliseMdLine);
  let found = mdLines.indexOf(first);
  if (found < 0) {
    found = mdLines.findIndex(
      (each) => each !== "" && (each.includes(first) || first.includes(each)),
    );
  }
  if (found < 0) return null;
  const heading = block.heading?.trim();
  return { line: found + 1, ...(heading && { location: `Section: ${heading}` }) };
}
