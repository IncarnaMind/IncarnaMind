import { inCheckTurn } from "../agents/passagesWithPauses";
import type { Database } from "../storage";
import { searchPageFacts } from "./allTermsCheck";
import {
  bestPassagesOf,
  passagesHolding,
  rankedPage,
  type SearchPage,
  windowedPassagesBySeq,
  wordsHeld,
} from "./search";
import { documentDataStamp } from "./searchCatalog";

/**
 * Runs the synchronous keyword ranking, per-Document Passage selection, and unmatched-term checks
 * of `searchPage` in cooperative turns so concurrent agent searches yield to UI IPC and typing.
 */
export async function assembleSearchPage(input: {
  db: Database;
  query: string;
  scope: readonly string[] | undefined;
  first: readonly { seq: number; documentId: string }[];
  byDocument: boolean;
  perDocument: number | undefined;
  offset: number;
  count: number;
  whileOpen: <T>(promise: Promise<T>) => Promise<T>;
}): Promise<SearchPage> {
  const { db, query, scope, first, byDocument, perDocument, offset, count, whileOpen } = input;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { fromFirst, stamp, firstIds, rest } = await whileOpen(
      inCheckTurn(() => {
        const fromFirstNow = first.slice(offset, offset + count);
        const stampNow = documentDataStamp(db);
        const firstIdsNow = first.map((each) => each.documentId);
        const restNow = rankedPage(db, query, scope, {
          byDocument,
          offset: Math.max(0, offset - first.length),
          count: count - fromFirstNow.length,
          skip: byDocument ? firstIdsNow : first.map((each) => each.seq),
          stamp: stampNow,
        });
        return { fromFirst: fromFirstNow, stamp: stampNow, firstIds: firstIdsNow, rest: restNow };
      }),
    );
    const loaded = await whileOpen(
      inCheckTurn(() => {
        if (attempt === 0 && documentDataStamp(db) !== stamp) return null;
        const heldNow = wordsHeld(db, query, firstIds);
        const hitsNow = [
          ...fromFirst.map((each) => ({ ...each, matched: heldNow.get(each.documentId) ?? 0 })),
          ...rest.hits,
        ];
        const bestNow = bestPassagesOf(
          db,
          query,
          hitsNow.filter((hit) => hit.matched > 0).map((hit) => hit.documentId),
          perDocument ?? 0,
          stamp,
        );
        const matchedNow = new Map(hitsNow.map((hit) => [hit.documentId, hit.matched]));
        const matchingNow = new Set([
          ...[...bestNow.values()].flat(),
          ...rest.hits.filter((hit) => hit.matched > 0).map((hit) => hit.seq),
          ...passagesHolding(
            db,
            query,
            fromFirst.map((each) => each.seq),
          ),
        ]);
        const passagesNow = windowedPassagesBySeq(
          db,
          hitsNow.flatMap((hit) =>
            [
              hit.seq,
              ...(bestNow.get(hit.documentId) ?? []).filter((seq) => seq !== hit.seq),
            ].slice(0, perDocument ?? 1),
          ),
        );
        const at = new Map(hitsNow.map((hit, index) => [hit.documentId, index]));
        if (byDocument) {
          passagesNow.sort(
            (a, b) =>
              (at.get(a.documentId) ?? 0) - (at.get(b.documentId) ?? 0) || a.position - b.position,
          );
        }
        return {
          matched: matchedNow,
          matching: matchingNow,
          held: heldNow,
          passages: passagesNow,
        };
      }),
    );
    if (!loaded) continue;
    const { matched, matching, held, passages } = loaded;
    const facts = await whileOpen(
      inCheckTurn(() => {
        if (attempt === 0 && documentDataStamp(db) !== stamp) return null;
        return searchPageFacts(db, query, scope, rest, passages, stamp);
      }),
    );
    if (!facts) continue;
    return {
      passages: passages.map((passage) => ({
        ...passage,
        matched: matched.get(passage.documentId) ?? 0,
        matches: matching.has(passage.seq),
      })),
      results: first.length + rest.results,
      matchedPassages: rest.passages,
      // A Document vector search alone found holds no word of the query, yet is a result.
      matchedDocuments:
        rest.documents +
        new Set(first.map((each) => each.documentId).filter((id) => !held.has(id))).size,
      ...facts,
    };
  }
  throw new Error("Search page snapshot changed across retries.");
}
