/**
 * Checks whether a workbook row's preloaded Passages already cover a specific cell (#4232):
 * strips inline cite markers first, then requires a single Passage window to hold the cell's
 * row label and figure (or text terms) together before skipping the per-cell fallback search.
 */
import { keywordTerms, keywordText } from "../documents/keywords";
import type { AgentCheckSentence, AgentPassage } from "./access";

const CITE_MARKER_RE = /\[:[^\]\s]+\]|\[cite:[^\]\s]+\]/g;

/** Strips inline sentence handles (`[:1.2ab]`) and minted citation tokens (`[cite:…]`). */
export function stripCiteMarkers(text: string): string {
  return text.replace(CITE_MARKER_RE, "");
}

function numericFiguresOf(text: string): string[] {
  const matches = text.match(/\d(?:[\d,]*\d)?(?:\.\d+)?/g) ?? [];
  return [...new Set(matches.map((each) => each.replaceAll(",", "")))];
}

function containsStandaloneFigure(normalizedText: string, figure: string): boolean {
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d.,])${escaped}(?!\\d)`).test(normalizedText);
}

function segmentHoldsValue(
  segment: string,
  figures: readonly string[],
  textTerms: readonly string[],
): boolean {
  if (figures.length > 0) {
    const normalized = segment.replace(/(\d),(\d)/g, "$1$2");
    return figures.every((figure) => containsStandaloneFigure(normalized, figure));
  }
  if (textTerms.length === 0) return false;
  const padded = ` ${keywordText(segment)} `;
  return textTerms.every((term) => padded.includes(` ${term} `));
}

function segmentHoldsRow(segment: string, rowTerms: readonly string[]): boolean {
  const padded = ` ${keywordText(segment)} `;
  return rowTerms.every((term) => padded.includes(` ${term} `));
}

function passageCoversCell(
  cleanText: string,
  rowTerms: readonly string[],
  rowNumbers: ReadonlySet<string>,
  figures: readonly string[],
  textTerms: readonly string[],
): boolean {
  if (rowTerms.length === 0) {
    return segmentHoldsValue(cleanText, figures, textTerms);
  }
  const lines = cleanText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!segmentHoldsRow(line, rowTerms)) continue;
    if (segmentHoldsValue(line, figures, textTerms)) return true;
    // Heading + body line (e.g. "### Terminal T001\nRevenue was 11 USD million."):
    // allow the immediate next non-empty line when the row line holds no figures beyond its label.
    if (numericFiguresOf(line).every((n) => rowNumbers.has(n))) {
      const next = lines.slice(i + 1).find((each) => each.trim() !== "");
      if (
        next !== undefined &&
        !segmentHoldsRow(next, rowTerms) &&
        segmentHoldsValue(next, figures, textTerms)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether any line in the Passage (after stripping cite markers) mentions all terms of the
 * cell's row label. Returns false when the cell has no row label.
 */
export function passageHoldsRow(passage: AgentPassage, sentence: AgentCheckSentence): boolean {
  const rowTerms = sentence.row ? keywordTerms(sentence.row) : [];
  if (rowTerms.length === 0) return false;
  const cleanText = stripCiteMarkers(passage.text);
  return cleanText.split(/\r?\n/).some((line) => segmentHoldsRow(line, rowTerms));
}

/**
 * Whether any single Passage window of the row already holds the cell's row label and figure
 * (or text terms when the cell has no numeric figure) together, after stripping cite markers.
 * Cells not covered trigger a per-cell fallback search.
 */
export function workbookPassagesCoverCell(
  sentence: AgentCheckSentence,
  rowPassages: readonly AgentPassage[],
): boolean {
  if (rowPassages.length === 0) return false;
  const figures = numericFiguresOf(sentence.text);
  const textTerms = figures.length > 0 ? [] : keywordTerms(sentence.text);
  if (figures.length === 0 && textTerms.length === 0) return false;
  const rowTerms = sentence.row ? keywordTerms(sentence.row) : [];
  const rowNumbers = new Set(sentence.row ? numericFiguresOf(sentence.row) : []);
  return rowPassages.some((each) =>
    passageCoversCell(stripCiteMarkers(each.text), rowTerms, rowNumbers, figures, textTerms),
  );
}

function addUnseenDocuments<T extends { readonly passage: AgentPassage }>(
  target: T[],
  seenDocs: Set<string>,
  items: readonly T[],
): void {
  for (const item of items) {
    if (seenDocs.has(item.passage.documentId)) continue;
    seenDocs.add(item.passage.documentId);
    target.push(item);
  }
}

/**
 * Selects the ordered Passages for one workbook cell when the row ran one or more per-cell
 * fallback searches: puts covering Passages first (at most one per Document) and keeps Passages
 * from any other Document so a restatement or contradiction in another file is never dropped.
 */
export function selectPassagesForWorkbookCell<T extends { readonly passage: AgentPassage }>(
  sentence: AgentCheckSentence,
  base: readonly T[],
  extras: readonly T[],
  rowHasFallbacks: boolean,
): T[] {
  if (!rowHasFallbacks) return [...base];
  const primary = extras.length > 0 ? extras : base;
  const covering: T[] = [];
  const rowMatching: T[] = [];
  const other: T[] = [];
  for (const item of primary) {
    if (workbookPassagesCoverCell(sentence, [item.passage])) covering.push(item);
    else if (passageHoldsRow(item.passage, sentence)) rowMatching.push(item);
    else other.push(item);
  }
  if (covering.length > 0) {
    const picked: T[] = [];
    const seenDocs = new Set<string>();
    addUnseenDocuments(picked, seenDocs, covering);
    addUnseenDocuments(picked, seenDocs, rowMatching);
    addUnseenDocuments(picked, seenDocs, other);
    if (extras.length > 0) addUnseenDocuments(picked, seenDocs, base);
    return picked;
  }
  const ordered = [...rowMatching, ...other];
  if (extras.length > 0) {
    const seenDocs = new Set(ordered.map((item) => item.passage.documentId));
    addUnseenDocuments(ordered, seenDocs, base);
  }
  return ordered;
}
