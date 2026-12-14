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
 * Whether any line in `text` (after stripping cite markers) mentions all terms of `rowLabel`.
 * Returns false when `rowLabel` has no keyword terms.
 */
export function textHoldsRow(text: string, rowLabel: string | undefined): boolean {
  const rowTerms = rowLabel ? keywordTerms(rowLabel) : [];
  if (rowTerms.length === 0) return false;
  return stripCiteMarkers(text)
    .split(/\r?\n/)
    .some((line) => segmentHoldsRow(line, rowTerms));
}

/**
 * Whether any line in the Passage (after stripping cite markers) mentions all terms of the
 * cell's row label. Returns false when the cell has no row label.
 */
export function passageHoldsRow(passage: AgentPassage, sentence: AgentCheckSentence): boolean {
  return textHoldsRow(passage.text, sentence.row);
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

/**
 * Selects the ordered Passages for one workbook cell from its searched Passages:
 * keeps every Passage that holds the cell's row label (covering Passages first, then all other
 * row-matching Passages — including same-Document corrections and other-Document restatements),
 * dropping non-row noise so a row stays whole without losing evidence. When no Passage holds the
 * row label (or the cell has no row label), keeps every searched Passage unchanged.
 */
export function selectPassagesForWorkbookCell<T extends { readonly passage: AgentPassage }>(
  sentence: AgentCheckSentence,
  searched: readonly T[],
): T[] {
  if (!sentence.row?.trim() || searched.length === 0) return [...searched];
  const covering: T[] = [];
  const rowMatching: T[] = [];
  for (const item of searched) {
    if (workbookPassagesCoverCell(sentence, [item.passage])) covering.push(item);
    else if (passageHoldsRow(item.passage, sentence)) rowMatching.push(item);
  }
  if (covering.length === 0 && rowMatching.length === 0) return [...searched];
  return [...covering, ...rowMatching];
}

/** Attaches passage refs and matching minted citation tokens to a drawn sentence. */
export function withPassageRefs(
  sentence: AgentCheckSentence,
  named: readonly string[],
  cites: readonly { token: string; passage: AgentPassage }[],
  refOf: ReadonlyMap<AgentPassage, string>,
): AgentCheckSentence {
  const cited = [
    ...new Set(
      cites
        .filter(({ passage }) => named.includes(refOf.get(passage) ?? ""))
        .map(({ token }) => token),
    ),
  ];
  return { ...sentence, passages: [...named], ...(cited.length > 0 && { cited }) };
}
