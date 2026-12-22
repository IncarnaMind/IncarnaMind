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
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  type DiversePassageCandidate,
  selectSearchedCheckPassages,
} from "./diversePassages";
import { fromHeading, type PassageStatements } from "./passageStatements";
import { type SentencePassages, searchTextForSentence } from "./preloadCheckPassages";
import {
  passageHoldsRow,
  selectPassagesForWorkbookCell,
  stripCiteMarkers,
  textHoldsRow,
  workbookPassagesCoverCell,
} from "./workbookCellCover";
import { workbookFigureOf } from "./workbookFigureForms";
import {
  FIGURE_SEARCH_PARAMETERS,
  type FigurePassages,
  figureQueryOf,
  shortenedPassagesOf,
} from "./workbookFigurePassages";
import { otherFigureFinder, otherFigurePassages, rowPassages } from "./workbookOtherFigures";
import { hasWorkbookCells } from "./workbookPageSize";

export { stripCiteMarkers, workbookPassagesCoverCell };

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

export interface ResolveWorkbookPassagesDeps<P extends WorkbookPassageCandidate> {
  readonly scope: readonly string[];
  readonly frameById: ReadonlyMap<number, AgentCheckFrame>;
  search(
    query: string,
    scope: readonly string[],
    params: typeof CHECK_PASSAGE_SEARCH_PARAMETERS,
  ): Promise<readonly P[]>;
  windowFor(
    passage: P,
    terms: readonly string[],
  ): {
    readonly start: number;
    readonly end: number;
    readonly location?: string | null;
  };
  /** Where `quote` of the Passage is, as `windowFor` gives it. */
  locationOf(passage: P, quote: string): string | null | undefined;
  /** Every Passage of a Document as it is now, in reading order. */
  passagesOf(documentId: string): readonly P[];
  /** What a run's earlier pages read. */
  readonly statements: PassageStatements<P>;
  refreshScope(): {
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
  };
}

function memoizedWindowOf<P extends WorkbookPassageCandidate>(
  windowFor: ResolveWorkbookPassagesDeps<P>["windowFor"],
  terms: readonly string[],
): (passage: P) => ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]> {
  const cache = new Map<P, ReturnType<ResolveWorkbookPassagesDeps<P>["windowFor"]>>();
  return (passage) => {
    let hit = cache.get(passage);
    if (!hit) {
      hit = windowFor(passage, terms);
      cache.set(passage, hit);
    }
    return hit;
  };
}

const byRank = <P extends DiversePassageCandidate>(passages: readonly P[]): P[] =>
  [...passages].sort(
    (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
  );

const TURN_YIELD_MS = 15;

/**
 * Yields to the macrotask queue once synchronous work in the current turn passes `TURN_YIELD_MS`.
 * Uses `Date.now()` so fake-timer unit tests (where `Date.now()` stays frozen) never stall.
 */
export async function yieldTurnIfLong(turnStarted: number): Promise<number> {
  if (Date.now() - turnStarted < TURN_YIELD_MS) return turnStarted;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return Date.now();
}

export async function resolveCheckTaskPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  if (hasWorkbookCells(sentences)) return resolveWorkbookRowPassages(sentences, deps);
  let turnStarted = Date.now();
  const found: (readonly P[])[] = [];
  const byQuery = new Map<string, readonly P[]>();
  for (const sentence of sentences) {
    if (deps.scope.length === 0) {
      found.push([]);
      continue;
    }
    const query = searchTextForSentence(sentence, deps.frameById);
    const cached = byQuery.get(query);
    if (cached !== undefined) {
      found.push(cached);
      continue;
    }
    turnStarted = await yieldTurnIfLong(turnStarted);
    const hits = await deps.search(query, deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS);
    byQuery.set(query, hits);
    found.push(hits);
  }
  await yieldTurnIfLong(turnStarted);
  const state = deps.refreshScope();
  const ofCitations = state.resolveCited(sentences);
  const resolved: WorkbookSentencePassages[] = [];
  for (let at = 0; at < sentences.length; at += 1) {
    const sentence = sentences[at];
    if (!sentence) continue;
    const terms = keywordTerms(searchTextForSentence(sentence, deps.frameById));
    const windowOf = memoizedWindowOf(deps.windowFor, terms);
    const searched = selectSearchedCheckPassages(
      found[at] ?? [],
      state.inScope,
      terms,
      windowOf,
    ).map((passage) => {
      const win = windowOf(passage);
      return state.formatWindow(passage, win, win.location);
    });
    const entry = ofCitations[at];
    resolved.push({
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...searched],
      cites: entry?.cites ?? [],
    });
  }
  return resolved;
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
  const queries = sentences.map((sentence) => searchTextForSentence(sentence, deps.frameById));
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

  await yieldTurnIfLong(turnStarted);
  const state = deps.refreshScope();
  const ofCitations = state.resolveCited(sentences);
  const resolved: WorkbookSentencePassages[] = [];
  for (let at = 0; at < sentences.length; at += 1) {
    const sentence = sentences[at];
    if (!sentence) continue;
    const terms = keywordTerms(queries[at] ?? "");
    const windowOf = memoizedWindowOf(deps.windowFor, terms);
    const inScopeCandidates = (found[at] ?? []).filter((each) =>
      state.inScope.has(each.documentId),
    );
    const basePicked = selectSearchedCheckPassages(
      inScopeCandidates,
      state.inScope,
      terms,
      windowOf,
    );
    const formatItem = (passage: P): FormattedPassageWithSpan => {
      const win = windowOf(passage);
      const format = state.formatWindow;
      return {
        passage: format(passage, win, win.location),
        span: {
          start: win.start,
          end: win.end,
          format: (start, end) =>
            format(passage, { start: fromHeading(statements.of(passage), start), end }),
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
      const { formatWindow } = state;
      selected.push({
        passage: formatWindow(passage, shown, location),
        span: {
          ...shown,
          correcting: true,
          format: (start, end) =>
            formatWindow(passage, { start: fromHeading(statements.of(passage), start), end }),
        },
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
    const entry = ofCitations[at];
    for (const cited of entry?.cited ?? []) required.add(cited);
    resolved.push({
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...selected.map((item) => item.passage)],
      cites: entry?.cites ?? [],
      spans,
      required,
      ...(shortened && { figure: shortened }),
    });
  }
  return resolved;
}
