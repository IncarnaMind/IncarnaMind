import { keywordTerms } from "../documents/keywords";
import type { AgentCheckSentence, AgentPassage } from "./access";
import { CHECK_PASSAGE_SEARCH_PARAMETERS, CHECK_SEARCHED_PASSAGES } from "./diversePassages";
import type { WorkbookFigure } from "./workbookFigureForms";
import type { PassageWindowSpan, WorkbookPassageCandidate } from "./workbookRowPassages";

/** Wide, because of what this search finds only the Passages that hold the figure are kept. */
export const FIGURE_SEARCH_PARAMETERS: typeof CHECK_PASSAGE_SEARCH_PARAMETERS = {
  ...CHECK_PASSAGE_SEARCH_PARAMETERS,
  maxPassages: 60,
  maxDocuments: 20,
  candidates: 60,
};

/** What a Passage beside those a cell's own search picked shows of its text. */
const SHORTENED_CHARS = 400;
const WORD_CHARS = 20;

type Span = { start: number; end: number };

/** `at`, or the start of the word it falls in; text without spaces is cut where it is. */
function wordStart(text: string, at: number): number {
  if (at <= 0 || at >= text.length) return Math.min(Math.max(at, 0), text.length);
  const space = text.slice(Math.max(0, at - WORD_CHARS), at).search(/\s\S*$/);
  if (space >= 0) return Math.max(0, at - WORD_CHARS) + space + 1;
  return /[\uDC00-\uDFFF]/.test(text[at] ?? "") ? at - 1 : at;
}

/** About `SHORTENED_CHARS` of `text` around `middle`, or all of it. */
export function around(text: string, middle: number): Span {
  const from = Math.min(middle - SHORTENED_CHARS / 2, text.length - SHORTENED_CHARS);
  const start = Math.max(0, Math.floor(from));
  return { start: wordStart(text, start), end: wordStart(text, start + SHORTENED_CHARS) };
}

function firstNamed(text: string, column: string | undefined): number {
  const words = text.toLowerCase();
  const names = column ? [column.toLowerCase(), ...keywordTerms(column)] : [];
  return names.map((name) => words.indexOf(name)).find((at) => at >= 0) ?? 0;
}

/** Shortened Passages for a cell that holds a figure and has no row label. */
export interface FigurePassages {
  /** Those that hold the figure in one of its forms. */
  readonly holding: readonly AgentPassage[];
  /** The rest its search picked, for a page with room. */
  readonly ifRoom: readonly AgentPassage[];
}

/** The search for a cell's figure as a Document may write it otherwise, or "" when it has no other form. */
export function figureQueryOf(sentence: AgentCheckSentence, figure: WorkbookFigure | null): string {
  if (!figure || figure.otherForms.length === 0) return "";
  return [sentence.column, ...figure.otherForms].filter(Boolean).join(" ");
}

/**
 * Shortened Passages for a cell without a row label, beside the ones its own search `picked`
 * (#4232): those that hold its figure, from `picked` and then from the best of `candidates` until
 * `CHECK_SEARCHED_PASSAGES` Documents hold it; and for a page with room, the rest of `picked`,
 * around its column's name.
 */
export function shortenedPassagesOf<P extends WorkbookPassageCandidate>(
  figure: WorkbookFigure,
  column: string | undefined,
  picked: readonly { readonly passage: P; readonly shown: Span }[],
  candidates: readonly P[],
  format: (passage: P, span: Span) => AgentPassage,
): FigurePassages & { readonly spans: ReadonlyMap<AgentPassage, PassageWindowSpan> } {
  const holding: AgentPassage[] = [];
  const ifRoom: AgentPassage[] = [];
  const spans = new Map<AgentPassage, PassageWindowSpan>();
  const documents = new Set<string>();
  const shorten = (passage: P, middle: number): AgentPassage => {
    const span = around(passage.text ?? "", middle);
    const shortened = format(passage, span);
    spans.set(shortened, { ...span, format: (start, end) => format(passage, { start, end }) });
    return shortened;
  };
  const hold = (passage: P, at: Span) => {
    holding.push(shorten(passage, (at.start + at.end) / 2));
    documents.add(passage.documentId);
  };
  for (const { passage, shown } of picked) {
    const text = passage.text ?? "";
    const held = figure.find(text.slice(shown.start, shown.end));
    if (held) hold(passage, { start: shown.start + held.start, end: shown.start + held.end });
    else ifRoom.push(shorten(passage, firstNamed(text, column)));
  }
  for (const passage of candidates) {
    if (documents.size >= CHECK_SEARCHED_PASSAGES) break;
    const held = documents.has(passage.documentId) ? null : figure.find(passage.text ?? "");
    if (held) hold(passage, held);
  }
  return { holding, ifRoom, spans };
}
