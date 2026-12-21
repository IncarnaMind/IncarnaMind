/**
 * Checks whether a workbook row's preloaded Passages already cover a specific cell (#4232):
 * strips inline cite markers first, then requires a single Passage window to hold the cell's
 * row label and figure (or text terms) together — matching equivalent numeric formats such as
 * 1,200 ↔ 1200, 1,200.0 ↔ 1200, and 12% ↔ 0.12.
 */
import { groupedWorkbookFigure } from "../../shared/workbookTable";
import { keywordTerms, keywordText } from "../documents/keywords";
import type { AgentCheckSentence, AgentPassage } from "./access";

const CITE_MARKER_RE = /\[:[^\]\s]+\]|\[cite:[^\]\s]+\]/g;
const NUMERIC_TOKEN_RE = /\d(?:[\d,]*\d)?(?:\.\d+)?%?/g;
const PERCENT_UNIT_RE = "(?:%|％|\\s*(?:percent|pct)(?![a-z]))";

/** Strips inline sentence handles (`[:1.2ab]`) and minted citation tokens (`[cite:…]`). */
export function stripCiteMarkers(text: string): string {
  return text.replace(CITE_MARKER_RE, "");
}

interface ParsedFigure {
  readonly canonical: string;
  readonly isPercent: boolean;
}

function stripTrailingZeros(unsigned: string): string {
  if (!unsigned.includes(".")) return unsigned;
  const trimmed = unsigned.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "" ? "0" : trimmed;
}

function divideBy100(unsigned: string): string {
  const [intPart = "0", fracPart = ""] = unsigned.split(".");
  const padded = intPart.padStart(3, "0");
  const newInt = padded.slice(0, -2).replace(/^0+(?=\d)/, "") || "0";
  const newFrac = (padded.slice(-2) + fracPart).replace(/0+$/, "");
  return newFrac ? `${newInt}.${newFrac}` : newInt;
}

function multiplyBy100(unsigned: string): string | null {
  if (!/^0\.\d+$/.test(unsigned)) return null;
  const fracPart = unsigned.slice(2);
  if (!/[1-9]/.test(fracPart)) return null;
  const padded = fracPart.padEnd(2, "0");
  const intPart = padded.slice(0, 2).replace(/^0+(?=\d)/, "") || "0";
  const rest = padded.slice(2).replace(/0+$/, "");
  return rest ? `${intPart}.${rest}` : intPart;
}

function parsedFiguresOf(text: string): ParsedFigure[] {
  const matches = text.match(NUMERIC_TOKEN_RE) ?? [];
  const seen = new Set<string>();
  const out: ParsedFigure[] = [];
  for (const raw of matches) {
    const isPercent = raw.endsWith("%");
    const body = (isPercent ? raw.slice(0, -1) : raw).replaceAll(",", "");
    const canonical = stripTrailingZeros(body);
    const key = `${canonical}:${isPercent ? "%" : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ canonical, isPercent });
  }
  return out;
}

function numericFiguresOf(text: string): string[] {
  return [...new Set(parsedFiguresOf(text).map((each) => each.canonical))];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsStandaloneFigure(normalizedText: string, canonical: string): boolean {
  const escaped = escapeRegex(canonical);
  const trailing = canonical.includes(".") ? "0*" : "(?:\\.0+)?";
  return new RegExp(`(?<![\\d.,])${escaped}${trailing}(?!\\d)`).test(normalizedText);
}

function containsPercentFigure(normalizedText: string, canonical: string): boolean {
  const escaped = escapeRegex(canonical);
  const trailing = canonical.includes(".") ? "0*" : "(?:\\.0+)?";
  return new RegExp(`(?<![\\d.,])${escaped}${trailing}${PERCENT_UNIT_RE}`, "i").test(
    normalizedText,
  );
}

function figureMatchesSegment(
  normalizedText: string,
  figure: ParsedFigure,
  strictPercent: boolean,
): boolean {
  if (figure.isPercent) {
    if (
      strictPercent
        ? containsPercentFigure(normalizedText, figure.canonical)
        : containsStandaloneFigure(normalizedText, figure.canonical)
    ) {
      return true;
    }
    const dec = divideBy100(figure.canonical);
    return dec.includes(".") && containsStandaloneFigure(normalizedText, dec);
  }
  if (containsStandaloneFigure(normalizedText, figure.canonical)) return true;
  const asPercent = multiplyBy100(figure.canonical);
  return asPercent !== null && containsPercentFigure(normalizedText, asPercent);
}

/**
 * Equivalent numeric search terms for a workbook cell's figure that differ from its raw FTS5
 * tokenization (e.g. `1,200` -> `1200`, `2400` -> `2,400`, `12%`/`12.0%` -> `12`, `0.12`,
 * `0.18` -> `18`). Returns `[]` for plain integers under 1,000 so existing queries do not move.
 */
export function workbookFigureQueryTerms(text: string): string[] {
  const existing = new Set(keywordTerms(text));
  const extra: string[] = [];
  const add = (term: string | null) => {
    if (!term || existing.has(term) || extra.includes(term)) return;
    extra.push(term);
  };
  for (const figure of parsedFiguresOf(text)) {
    add(figure.canonical);
    const [intPart = "", fracPart] = figure.canonical.split(".");
    const grouped = groupedWorkbookFigure(intPart);
    if (grouped) add(fracPart ? `${grouped}.${fracPart}` : grouped);
    if (figure.isPercent) {
      const dec = divideBy100(figure.canonical);
      if (dec.includes(".")) add(dec);
    } else {
      add(multiplyBy100(figure.canonical));
    }
  }
  return extra;
}

function normalizeCommas(segment: string): string {
  return segment.replace(/(\d),(?=\d)/g, "$1");
}

function segmentHoldsValue(
  segment: string,
  figures: readonly ParsedFigure[],
  textTerms: readonly string[],
  strictPercent: boolean,
): boolean {
  if (figures.length > 0) {
    const normalized = normalizeCommas(segment);
    return figures.every((figure) => figureMatchesSegment(normalized, figure, strictPercent));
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
  figures: readonly ParsedFigure[],
  textTerms: readonly string[],
): boolean {
  if (rowTerms.length === 0) {
    return segmentHoldsValue(cleanText, figures, textTerms, true);
  }
  const lines = cleanText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!segmentHoldsRow(line, rowTerms)) continue;
    if (segmentHoldsValue(line, figures, textTerms, false)) return true;
    // Heading + body line (e.g. "### Terminal T001\nRevenue was 11 USD million."):
    // allow the immediate next non-empty line when the row line holds no figures beyond its label.
    if (numericFiguresOf(line).every((n) => rowNumbers.has(n))) {
      const next = lines.slice(i + 1).find((each) => each.trim() !== "");
      if (
        next !== undefined &&
        !segmentHoldsRow(next, rowTerms) &&
        segmentHoldsValue(next, figures, textTerms, false)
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

/** Whether raw Passage text covers `sentence` (row label + figure, or figure alone without a row label). */
export function textCoversWorkbookCell(text: string, sentence: AgentCheckSentence): boolean {
  const figures = parsedFiguresOf(sentence.text);
  const textTerms = figures.length > 0 ? [] : keywordTerms(sentence.text);
  if (figures.length === 0 && textTerms.length === 0) return false;
  const rowTerms = sentence.row ? keywordTerms(sentence.row) : [];
  const rowNumbers = new Set(sentence.row ? numericFiguresOf(sentence.row) : []);
  return passageCoversCell(stripCiteMarkers(text), rowTerms, rowNumbers, figures, textTerms);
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
  return rowPassages.some((each) => textCoversWorkbookCell(each.text, sentence));
}

/**
 * Selects the ordered Passages for one workbook cell from its searched Passages:
 * - When the cell has a row label: keeps every Passage holding the row label (covering Passages
 *   first, then all other row-matching Passages), dropping non-row noise.
 * - When the cell has no row label: keeps every searched Passage (so contradictions on column
 *   words are never dropped) while ordering figure-covering Passages first so byte-bound trimming
 *   never drops them before non-covering noise.
 */
export function selectPassagesForWorkbookCell<T extends { readonly passage: AgentPassage }>(
  sentence: AgentCheckSentence,
  searched: readonly T[],
): T[] {
  if (searched.length === 0) return [];
  if (!sentence.row?.trim()) {
    if (!sentence.cell) return [...searched];
    const covering: T[] = [];
    const rest: T[] = [];
    for (const item of searched) {
      if (workbookPassagesCoverCell(sentence, [item.passage])) covering.push(item);
      else rest.push(item);
    }
    return covering.length > 0 ? [...covering, ...rest] : [...searched];
  }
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
