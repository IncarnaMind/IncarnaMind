/**
 * Passage preloading for sealed workbook Checks (#4232):
 * runs each cell's search (reusing identical queries), keeps every Passage holding the cell's row
 * label (covering Passages first, then same-Document corrections and other-Document restatements)
 * while trimming same-Document non-row noise, and returns window spans so `fitWorkbookCheckPassages`
 * deduplicates Passages once per page with in-place window widening.
 */
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckFrame, AgentCheckSentence, AgentPassage } from "./access";
import {
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  CHECK_SEARCHED_PASSAGES,
  type DiversePassageCandidate,
  selectSearchedCheckPassages,
} from "./diversePassages";
import { type SentencePassages, searchTextForSentence } from "./preloadCheckPassages";
import {
  passageHoldsRow,
  selectPassagesForWorkbookCell,
  stripCiteMarkers,
  textCoversWorkbookCell,
  textHoldsRow,
  workbookFigureQueryTerms,
  workbookPassagesCoverCell,
} from "./workbookCellCover";
import { hasWorkbookCells } from "./workbookPageSize";

export { stripCiteMarkers, workbookPassagesCoverCell };

export interface PassageWindowSpan {
  readonly start: number;
  readonly end: number;
  format(start: number, end: number): AgentPassage;
}

export interface WorkbookSentencePassages extends SentencePassages {
  readonly spans?: ReadonlyMap<AgentPassage, PassageWindowSpan>;
  /** Passages that hold the sentence's row label (never dropped to keep a row on one page). */
  readonly required?: ReadonlySet<AgentPassage>;
}

export interface WorkbookPassageCandidate extends DiversePassageCandidate {
  readonly passageId: string;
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
  const queries = sentences.map((sentence) => {
    const base = searchTextForSentence(sentence, deps.frameById);
    if (!sentence.cell || base === "") return base;
    const extra = workbookFigureQueryTerms(sentence.text);
    return extra.length > 0 ? `${base} ${extra.join(" ")}` : base;
  });
  const byQuery = new Map<string, readonly P[]>();
  const found: (readonly P[])[] = [];
  for (const query of queries) {
    if (deps.scope.length === 0 || query === "") {
      found.push([]);
      continue;
    }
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
          format: (start, end) => format(passage, { start, end }),
        },
      };
    };
    const formatted: FormattedPassageWithSpan[] = basePicked.map(formatItem);
    // Keep every in-scope Document that holds this row's label even when the generic 3-Passage
    // selector filled its slots from earlier Documents (e.g. 2 from A + 1 from B, correction in C).
    // Without a row label, rescue lower-ranked Passages holding the cell's figure (up to the
    // searched-Passage limit) so header-noise Passages never crowd out the figure's own Passage.
    const pickedIds = new Set(basePicked.map((each) => each.passageId));
    if (sentence.row?.trim()) {
      const docsWithRow = new Set(
        formatted
          .filter((item) => passageHoldsRow(item.passage, sentence))
          .map((item) => item.passage.documentId),
      );
      const sortedRest = [...inScopeCandidates]
        .filter((each) => !pickedIds.has(each.passageId) && !docsWithRow.has(each.documentId))
        .sort(
          (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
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
    } else if (sentence.cell) {
      const coveredDocs = new Set(
        formatted
          .filter((item) => workbookPassagesCoverCell(sentence, [item.passage]))
          .map((item) => item.passage.documentId),
      );
      if (coveredDocs.size < CHECK_SEARCHED_PASSAGES) {
        const sortedRest = [...inScopeCandidates]
          .filter((each) => !pickedIds.has(each.passageId) && !coveredDocs.has(each.documentId))
          .sort(
            (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY),
          );
        for (const candidate of sortedRest) {
          if (coveredDocs.size >= CHECK_SEARCHED_PASSAGES) break;
          if (coveredDocs.has(candidate.documentId)) continue;
          if (candidate.text !== undefined && !textCoversWorkbookCell(candidate.text, sentence))
            continue;
          const item = formatItem(candidate);
          if (workbookPassagesCoverCell(sentence, [item.passage])) {
            formatted.push(item);
            coveredDocs.add(candidate.documentId);
          }
        }
      }
    }
    const selected = selectPassagesForWorkbookCell(sentence, formatted);
    const spans = new Map<AgentPassage, PassageWindowSpan>();
    const required = new Set<AgentPassage>();
    for (const item of selected) {
      spans.set(item.passage, item.span);
      if (
        sentence.row?.trim()
          ? passageHoldsRow(item.passage, sentence)
          : sentence.cell !== undefined && workbookPassagesCoverCell(sentence, [item.passage])
      ) {
        required.add(item.passage);
      }
    }
    const entry = ofCitations[at];
    for (const cited of entry?.cited ?? []) required.add(cited);
    resolved.push({
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...selected.map((item) => item.passage)],
      cites: entry?.cites ?? [],
      spans,
      required,
    });
  }
  return resolved;
}
