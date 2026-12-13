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
  type DiversePassageCandidate,
  selectSearchedCheckPassages,
} from "./diversePassages";
import { type SentencePassages, searchTextForSentence } from "./preloadCheckPassages";
import {
  passageHoldsRow,
  selectPassagesForWorkbookCell,
  stripCiteMarkers,
  textHoldsRow,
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

/**
 * Search query for one workbook row: its frame heading/context/table, its row label, and its
 * cells' figures/texts, each distinct piece once.
 */
export function searchTextForWorkbookRow(
  sentences: readonly AgentCheckSentence[],
  frameById: ReadonlyMap<number, AgentCheckFrame>,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    parts.push(trimmed);
  };
  for (const sentence of sentences) {
    const frame = sentence.frame !== undefined ? frameById.get(sentence.frame) : undefined;
    const above = frame?.above;
    const lead = above ? (above.length > 200 ? above.slice(-200) : above) : undefined;
    add(frame?.heading);
    add(lead);
    add(frame?.table);
  }
  for (const sentence of sentences) add(sentence.row);
  for (const sentence of sentences) add(sentence.text);
  return parts.join(" ");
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

export async function resolveCheckTaskPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  if (hasWorkbookCells(sentences)) return resolveWorkbookRowPassages(sentences, deps);
  const found = await Promise.all(
    sentences.map((sentence) =>
      deps.scope.length === 0
        ? Promise.resolve<readonly P[]>([])
        : deps.search(
            searchTextForSentence(sentence, deps.frameById),
            deps.scope,
            CHECK_PASSAGE_SEARCH_PARAMETERS,
          ),
    ),
  );
  const state = deps.refreshScope();
  const ofCitations = state.resolveCited(sentences);
  return sentences.map((sentence, at) => {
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
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...searched],
      cites: entry?.cites ?? [],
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
  const queries = sentences.map((sentence) => searchTextForSentence(sentence, deps.frameById));
  const pendingByQuery = new Map<string, Promise<readonly P[]>>();
  const found = await Promise.all(
    queries.map((query) => {
      if (deps.scope.length === 0 || query === "") return Promise.resolve<readonly P[]>([]);
      let pending = pendingByQuery.get(query);
      if (!pending) {
        pending = deps.search(query, deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS);
        pendingByQuery.set(query, pending);
      }
      return pending;
    }),
  );

  const state = deps.refreshScope();
  const ofCitations = state.resolveCited(sentences);
  return sentences.map((sentence, at) => {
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
    if (sentence.row?.trim()) {
      const pickedIds = new Set(basePicked.map((each) => each.passageId));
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
    }
    const selected = selectPassagesForWorkbookCell(sentence, formatted);
    const spans = new Map<AgentPassage, PassageWindowSpan>();
    const required = new Set<AgentPassage>();
    for (const item of selected) {
      spans.set(item.passage, item.span);
      if (passageHoldsRow(item.passage, sentence)) required.add(item.passage);
    }
    const entry = ofCitations[at];
    for (const cited of entry?.cited ?? []) required.add(cited);
    return {
      sentence: entry?.sentence ?? sentence,
      passages: [...(entry?.cited ?? []), ...selected.map((item) => item.passage)],
      cites: entry?.cites ?? [],
      spans,
      required,
    };
  });
}
