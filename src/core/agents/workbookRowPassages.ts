/**
 * Passage preloading for sealed workbook Checks (#4232):
 * runs each cell's search (reusing identical queries), keeps every Passage holding the cell's row
 * label (covering Passages first, then same-Document corrections and other-Document restatements)
 * while trimming same-Document non-row noise, adds those that give the cell another figure, and
 * returns window spans so `fitWorkbookCheckPassages` deduplicates Passages once per page with
 * in-place window widening.
 */
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckFrame, AgentCheckSentence, AgentPassage } from "./access";
import {
  byRank,
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  type DiversePassageCandidate,
  selectSearchedCheckPassages,
  takeTurns,
} from "./diversePassages";
import { linkedPassages } from "./linkedPassages";
import { periodPassages } from "./monthFiles";
import type { TextPeriods } from "./ownPeriodPassages";
import { fromHeading, type PassageStatements } from "./passageStatements";
import { assembled, yieldTurnIfLong } from "./passagesWithPauses";
import { type PeriodSheets, periodRowFinder, type SearchIn } from "./periodRowPassages";
import { type SentencePassages, searchTextForSentence } from "./preloadCheckPassages";
import { passageHoldsRow, selectPassagesForWorkbookCell, textHoldsRow } from "./workbookCellCover";
import { workbookFigureOf } from "./workbookFigureForms";
import {
  FIGURE_SEARCH_PARAMETERS,
  type FigurePassages,
  figureQueryOf,
  shortenedPassagesOf,
} from "./workbookFigurePassages";
import {
  otherFigureFinder,
  otherFigurePassages,
  rowPassages,
  underHeading,
} from "./workbookOtherFigures";
import { hasWorkbookCells } from "./workbookPageSize";

export interface PassageWindowSpan {
  readonly start: number;
  readonly end: number;
  /** Given for another figure than its cell's (#4232): trimming a page passes over it. */
  readonly correcting?: boolean;
  format(start: number, end: number): AgentPassage;
}

export interface WorkbookSentencePassages extends SentencePassages {
  readonly spans?: ReadonlyMap<AgentPassage, PassageWindowSpan>;
  /** Passages that hold the sentence's row label (never dropped to keep a row on one page). */
  readonly required?: ReadonlySet<AgentPassage>;
  /** Of a cell without a row label, what holds its figure, beside `passages` (#4232). */
  readonly figure?: FigurePassages;
}

export interface WorkbookPassageCandidate extends DiversePassageCandidate {
  readonly passageId: string;
  readonly contentHash?: string;
}

export interface FormattedPassageWithSpan {
  readonly passage: AgentPassage;
  readonly span: PassageWindowSpan;
}

/** What the agent may read now, and how a Passage of it is shown. */
export interface ReadScope<P extends WorkbookPassageCandidate> {
  readonly inScope: ReadonlySet<string>;
  formatWindow(
    passage: P,
    window: { start: number; end: number },
    foundLocation?: string | null,
  ): AgentPassage;
  resolveCited(sentences: readonly AgentCheckSentence[]): {
    sentence: AgentCheckSentence;
    cited: AgentPassage[];
    cites: { token: string; passage: AgentPassage }[];
  }[];
}

export interface ResolveWorkbookPassagesDeps<P extends WorkbookPassageCandidate> {
  readonly scope: readonly string[];
  readonly frameById: ReadonlyMap<number, AgentCheckFrame>;
  /** The Documents each sentence links to, in the sentences' order (#5152). */
  readonly linked?: readonly (readonly string[])[];
  search(
    query: string,
    scope: readonly string[],
    params: typeof CHECK_PASSAGE_SEARCH_PARAMETERS,
  ): Promise<readonly P[]>;
  windowFor(
    passage: P,
    terms: readonly string[],
    /** Words that decide between parts of the Passage that hold as many of `terms`. */
    around?: readonly string[],
  ): {
    readonly start: number;
    readonly end: number;
    readonly location?: string | null;
  };
  /** A sentence's figures as Documents in another language write them, or "" (`figuresIn`). */
  otherFigures?(text: string): string;
  /** Where `quote` of the Passage is, as `windowFor` gives it. */
  locationOf(passage: P, quote: string): string | null | undefined;
  /** Every Passage of a Document as it is now, in reading order. */
  passagesOf(documentId: string): readonly P[];
  /** What a run's earlier pages read. */
  readonly statements: PassageStatements<P>;
  refreshScope(): ReadScope<P>;
  readonly sheets?: PeriodSheets<P>;
  readonly periods?: TextPeriods;
}

function memoizedWindowOf<P extends WorkbookPassageCandidate>(
  windowFor: ResolveWorkbookPassagesDeps<P>["windowFor"],
  terms: readonly string[],
  around?: readonly string[],
): (passage: P) => ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]> {
  const cache = new Map<P, ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]>>();
  return (passage) => {
    let hit = cache.get(passage);
    if (!hit) {
      hit = windowFor(passage, terms, around);
      cache.set(passage, hit);
    }
    return hit;
  };
}

export async function resolveCheckTaskPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  if (hasWorkbookCells(sentences)) return resolveWorkbookRowPassages(sentences, deps);
  let turnStarted = Date.now();
  const found: (readonly P[])[] = [];
  const searchIn: SearchIn<P> = (scope, params) => {
    const byQuery = new Map<string, readonly P[]>();
    return async (query) => {
      const cached = byQuery.get(query);
      if (cached !== undefined) return cached;
      turnStarted = await yieldTurnIfLong(turnStarted);
      const hits = await deps.search(query, scope, params);
      byQuery.set(query, hits);
      return hits;
    };
  };
  const ownText = (sentence: AgentCheckSentence) =>
    searchTextForSentence(sentence, deps.frameById, { opening: false });
  const searched = searchIn(deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS);
  const figures = sentences.map(({ text }) => deps.otherFigures?.(text) ?? "");
  for (const [at, sentence] of sentences.entries()) {
    if (deps.scope.length === 0) {
      found.push([]);
      continue;
    }
    const framed = searchTextForSentence(sentence, deps.frameById);
    const own = ownText(sentence);
    const hits = await searched(own);
    const words = own === framed ? hits : takeTurns(hits, await searched(framed));
    found.push(figures[at] ? takeTurns(await searched(figures[at]), words) : words);
  }
  const withLinked = await linkedPassages(sentences, deps, searchIn, ownText);
  const ofPeriods = await periodPassages(sentences, found, ownText, deps);
  const rowsOfPeriod = await periodRowFinder(sentences, deps, searchIn);
  return assembled(sentences, deps, turnStarted, (sentence, at, state, entry) => {
    const withFigures = (words: string) => keywordTerms(`${words} ${figures[at]}`);
    const framed = withFigures(searchTextForSentence(sentence, deps.frameById));
    const windowOf = memoizedWindowOf(deps.windowFor, withFigures(ownText(sentence)), framed);
    const picked = selectSearchedCheckPassages(
      found[at] ?? [],
      state.inScope,
      framed,
      windowOf,
      deps.sheets?.sheetOf,
    );
    const given = ofPeriods(at, state.inScope, picked);
    const searched = withLinked(at, state.inScope, given.picked).map((passage) => {
      const win = windowOf(passage);
      return state.formatWindow(passage, win, win.location);
    });
    const passages = [...(entry?.cited ?? []), ...searched];
    const rows = rowsOfPeriod(at, state, passages);
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...passages, ...rows],
      cites: entry?.cites ?? [],
      ...(rows.length > 0 && { ifRoom: new Set(rows) }),
      ...(given.months && { months: given.months }),
    };
  });
}

/**
 * Resolves Passages for a task containing workbook cells: runs each sentence's own search (so no
 * same-Document correction or other-Document restatement is ranked below row-level noise), keeps
 * every Passage holding the cell's row label plus unseen Documents, and attaches window spans for
 * page-level deduplication and widening in `fitWorkbookCheckPassages`.
 */
export async function resolveWorkbookRowPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  let turnStarted = Date.now();
  const queryOf = (sentence: AgentCheckSentence) => searchTextForSentence(sentence, deps.frameById);
  const queries = sentences.map(queryOf);
  const byQuery = new Map<string, readonly P[]>();
  const searched = async (
    query: string,
    params: typeof CHECK_PASSAGE_SEARCH_PARAMETERS,
  ): Promise<readonly P[]> => {
    if (deps.scope.length === 0 || query === "") return [];
    const key = `${params.candidates}:${query}`;
    const cached = byQuery.get(key);
    if (cached !== undefined) return cached;
    turnStarted = await yieldTurnIfLong(turnStarted);
    const hits = await deps.search(query, deps.scope, params);
    byQuery.set(key, hits);
    return hits;
  };
  const found: (readonly P[])[] = [];
  for (const query of queries) found.push(await searched(query, CHECK_PASSAGE_SEARCH_PARAMETERS));
  const figures = sentences.map((sentence) =>
    sentence.cell && !sentence.row?.trim() ? workbookFigureOf(sentence.text) : null,
  );
  const foundByForm: (readonly P[])[] = [];
  for (const [at, sentence] of sentences.entries()) {
    const query = figureQueryOf(sentence, figures[at] ?? null);
    foundByForm.push(await searched(query, FIGURE_SEARCH_PARAMETERS));
  }

  const ofPeriods = await periodPassages(sentences, found, queryOf, deps);

  const { statements } = deps;
  statements.trim();
  const finders = sentences.map((sentence) =>
    sentence.cell
      ? otherFigureFinder(sentence, deps.frameById.get(sentence.frame ?? Number.NaN))
      : null,
  );
  const named = await rowPassages(finders, found.map(byRank), deps, async () => {
    turnStarted = await yieldTurnIfLong(turnStarted);
  });

  return assembled(sentences, deps, turnStarted, (sentence, at, state, entry) => {
    const formatUnderHeading = underHeading(state.formatWindow, deps);
    const widened = (passage: P) => (start: number, end: number) =>
      formatUnderHeading(passage, { start: fromHeading(statements.of(passage), start), end });
    const terms = keywordTerms(queries[at] ?? "");
    const windowOf = memoizedWindowOf(deps.windowFor, terms);
    const reachable = (found[at] ?? []).filter((each) => state.inScope.has(each.documentId));
    const searchedFirst = selectSearchedCheckPassages(reachable, state.inScope, terms, windowOf);
    const { picked: basePicked, months } = ofPeriods(at, state.inScope, searchedFirst);
    const givenWay = searchedFirst.filter((each) => !basePicked.includes(each));
    const inScopeCandidates = reachable.filter((each) => !givenWay.includes(each));
    const formatItem = (passage: P): FormattedPassageWithSpan => {
      const win = windowOf(passage);
      const format = state.formatWindow;
      return {
        passage: format(passage, win, win.location),
        span: {
          start: win.start,
          end: win.end,
          format: widened(passage),
        },
      };
    };
    const formatted: FormattedPassageWithSpan[] = basePicked.map(formatItem);
    // Keep every in-scope Document that holds this row's label even when the generic 3-Passage
    // selector filled its slots from earlier Documents (e.g. 2 from A + 1 from B, correction in C).
    if (sentence.row?.trim()) {
      const pickedIds = new Set(basePicked.map((each) => each.passageId));
      const docsWithRow = new Set(
        formatted
          .filter((item) => passageHoldsRow(item.passage, sentence))
          .map((item) => item.passage.documentId),
      );
      const sortedRest = byRank(inScopeCandidates).filter(
        (each) => !pickedIds.has(each.passageId) && !docsWithRow.has(each.documentId),
      );
      for (const candidate of sortedRest) {
        if (docsWithRow.has(candidate.documentId)) continue;
        if (candidate.text !== undefined && !textHoldsRow(candidate.text, sentence.row)) continue;
        const item = formatItem(candidate);
        if (passageHoldsRow(item.passage, sentence)) {
          formatted.push(item);
          docsWithRow.add(candidate.documentId);
        }
      }
    }
    const selected = selectPassagesForWorkbookCell(sentence, formatted);
    const correcting = otherFigurePassages(
      finders[at] ?? null,
      [...byRank(inScopeCandidates), ...(named[at] ?? [])].filter((each) =>
        state.inScope.has(each.documentId),
      ),
      selected,
      statements,
      deps.locationOf,
    );
    for (const { passage, shown, location } of correcting) {
      selected.push({
        passage: formatUnderHeading(passage, shown, location),
        span: { ...shown, correcting: true, format: widened(passage) },
      });
    }
    const spans = new Map<AgentPassage, PassageWindowSpan>();
    const required = new Set<AgentPassage>();
    for (const item of selected) {
      spans.set(item.passage, item.span);
      if (passageHoldsRow(item.passage, sentence)) required.add(item.passage);
    }
    const figure = figures[at];
    const shortened =
      figure &&
      shortenedPassagesOf(
        figure,
        sentence.column,
        basePicked.map((passage) => ({ passage, shown: windowOf(passage) })),
        [...byRank(inScopeCandidates), ...byRank(foundByForm[at] ?? [])].filter((each) =>
          state.inScope.has(each.documentId),
        ),
        state.formatWindow,
      );
    for (const [passage, span] of shortened?.spans ?? []) spans.set(passage, span);
    for (const cited of entry?.cited ?? []) required.add(cited);
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...selected.map((item) => item.passage)],
      cites: entry?.cites ?? [],
      spans,
      required,
      ...(shortened && { figure: shortened }),
      ...(months && { months }),
    };
  });
}
