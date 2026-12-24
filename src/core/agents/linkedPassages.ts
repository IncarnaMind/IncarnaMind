/** The Passages of the Documents a sentence links to, which a check reads first (#5152). */
import type { AgentCheckSentence } from "./access";
import { byRank, CHECK_PASSAGE_SEARCH_PARAMETERS } from "./diversePassages";
import type { SearchIn } from "./periodRowPassages";
import type { ResolveWorkbookPassagesDeps, WorkbookPassageCandidate } from "./workbookRowPassages";

/** Of a sentence's one linked Document; of several, each gives its best. */
const MOST_OF_ONE = 2;
const MOST_LINKED = 4;

/**
 * Before the Passages picked for a sentence, those closest to it in each Document it links to, and its beginning where nothing
 * like it is found there: whether that Document says it can't be told from the others' Passages.
 */
export async function linkedPassages<P extends WorkbookPassageCandidate>(
  sentences: readonly AgentCheckSentence[],
  deps: ResolveWorkbookPassagesDeps<P>,
  searchIn: SearchIn<P>,
  textOf: (sentence: AgentCheckSentence) => string,
): Promise<(at: number, inScope: ReadonlySet<string>, picked: readonly P[]) => readonly P[]> {
  const inDocument = new Map<string, ReturnType<SearchIn<P>>>();
  const found = new Map<number, P[]>();
  for (const [at, sentence] of sentences.entries()) {
    const linked = (deps.linked?.[at] ?? []).slice(0, MOST_LINKED);
    const passages: P[] = [];
    for (const id of linked) {
      let search = inDocument.get(id);
      if (!search) {
        search = searchIn([id], CHECK_PASSAGE_SEARCH_PARAMETERS);
        inDocument.set(id, search);
      }
      const hits = byRank(await search(textOf(sentence)));
      const best = hits.length > 0 ? hits : deps.passagesOf(id).slice(0, 1);
      passages.push(...best.slice(0, linked.length === 1 ? MOST_OF_ONE : 1));
    }
    if (passages.length > 0) found.set(at, passages);
  }
  return (at, inScope, picked) => {
    const linked = (found.get(at) ?? []).filter(({ documentId }) => inScope.has(documentId));
    const first = new Set(linked.map(({ passageId }) => passageId));
    return [...linked, ...picked.filter(({ passageId }) => !first.has(passageId))];
  };
}
