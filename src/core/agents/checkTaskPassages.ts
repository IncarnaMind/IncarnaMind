/** The Passages each sentence of a drawn check comes with: what a search by its words finds. */
import { isRunningNumber } from "../answers/checks/rowNames";
import { keywordTerms } from "../documents/keywords";
import type { AgentCheckSentence } from "./access";
import {
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  selectSearchedCheckPassages,
  takeTurns,
} from "./diversePassages";
import { linkedPassages } from "./linkedPassages";
import { periodPassages } from "./monthFiles";
import { type NamedRow, namedRow, ofMonth, otherFormsIn } from "./namedRowPassages";
import { assembled, inCheckTurn, yieldTurnIfLong } from "./passagesWithPauses";
import { memoizedWindowOf } from "./passageWindows";
import { periodRowFinder, type SearchIn } from "./periodRowPassages";
import { searchTextForSentence } from "./preloadCheckPassages";
import { FIGURE_SEARCH_PARAMETERS } from "./workbookFigurePassages";
import { hasWorkbookCells } from "./workbookPageSize";
import {
  type ResolveWorkbookPassagesDeps,
  resolveWorkbookRowPassages,
  type WorkbookPassageCandidate,
  type WorkbookSentencePassages,
} from "./workbookRowPassages";

/** Cells whose row's label is a running number under what names their row instead, to search by. */
const underRowNames = (
  sentences: readonly AgentCheckSentence[],
  rowNames: readonly (string | undefined)[] = [],
): AgentCheckSentence[] =>
  sentences.map((sentence, at) => {
    const name = rowNames[at];
    return name && isRunningNumber(sentence.row ?? "") ? { ...sentence, row: name } : sentence;
  });

export async function resolveCheckTaskPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
): Promise<WorkbookSentencePassages[]> {
  if (hasWorkbookCells(sentences)) {
    const found = await resolveWorkbookRowPassages(underRowNames(sentences, deps.rowNames), deps);
    return found.map((each, at) => ({ ...each, sentence: sentences[at] ?? each.sentence }));
  }
  let turnStarted = Date.now();
  const found: (readonly P[])[] = [];
  const searchIn: SearchIn<P> = (scope, params) => {
    const byQuery = new Map<string, readonly P[]>();
    return async (query) => {
      const cached = byQuery.get(query);
      if (cached !== undefined) return cached;
      turnStarted = await yieldTurnIfLong(turnStarted);
      // Run the synchronous keyword search inside `inCheckTurn`, then await any async embeddings outside the queue.
      const { promise } = await inCheckTurn(() => ({ promise: deps.search(query, scope, params) }));
      const hits = await promise;
      byQuery.set(query, hits);
      return hits;
    };
  };
  const ownText = (sentence: AgentCheckSentence) =>
    searchTextForSentence(sentence, deps.frameById, { opening: false });
  const searched = searchIn(deps.scope, CHECK_PASSAGE_SEARCH_PARAMETERS);
  const byName = searchIn(deps.scope, FIGURE_SEARCH_PARAMETERS);
  const named = new Map<number, NamedRow<P>>();
  const isOfMonth = ofMonth(deps.periods);
  const figures = sentences.map(({ text }, at) =>
    [deps.otherFigures?.(text), deps.rowNames?.[at] && otherFormsIn(text)]
      .filter(Boolean)
      .join(" "),
  );
  for (const [at, sentence] of sentences.entries()) {
    if (deps.scope.length === 0) {
      found.push([]);
      continue;
    }
    const framed = searchTextForSentence(sentence, deps.frameById);
    const own = ownText(sentence);
    const hits = await searched(own);
    const words = own === framed ? hits : takeTurns(hits, await searched(framed));
    const all = figures[at] ? takeTurns(await searched(figures[at]), words) : words;
    const name = deps.rowNames?.[at];
    const row =
      name &&
      namedRow(name, all, await byName(`${name} ${sentence.text} ${figures[at]}`), isOfMonth);
    if (row) named.set(at, row);
    found.push(row ? row.ranked : all);
  }
  const withLinked = await linkedPassages(sentences, deps, searchIn, ownText);
  const ofPeriods = await periodPassages(sentences, found, ownText, deps);
  const rowsOfPeriod = await periodRowFinder(sentences, deps, searchIn);
  return assembled(sentences, deps, turnStarted, (sentence, at, state, entry) => {
    const withFigures = (words: string) => keywordTerms(`${words} ${figures[at]}`);
    const framed = withFigures(searchTextForSentence(sentence, deps.frameById));
    const own = withFigures(ownText(sentence));
    const usual = memoizedWindowOf(deps.windowFor, own, framed);
    const row = named.get(at);
    const ofName = row && memoizedWindowOf(deps.windowFor, row.terms, own);
    const naming = new Set(row?.naming.map(({ passageId }) => passageId));
    const windowOf = (passage: P) =>
      ofName && naming.has(passage.passageId) ? ofName(passage) : usual(passage);
    const picked = selectSearchedCheckPassages(
      found[at] ?? [],
      state.inScope,
      framed,
      windowOf,
      deps.sheets?.sheetOf,
    );
    const given = ofPeriods(at, state.inScope, picked);
    const others = (row?.naming ?? []).filter(
      (each) =>
        state.inScope.has(each.documentId) &&
        !given.picked.some(({ documentId }) => documentId === each.documentId),
    );
    const searched = withLinked(at, state.inScope, [...given.picked, ...others]).map((passage) => {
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
