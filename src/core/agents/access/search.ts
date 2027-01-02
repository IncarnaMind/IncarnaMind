import { keywordTerms } from "../../documents/keywords";
import { notReadSummary } from "../../documents/notRead";
import type { WindowedPassage } from "../../documents/search";
import { yieldTurnIfLong } from "../passagesWithPauses";
import type { RunCallDeclaredScope } from "../readCoverage";
import { text, whole } from "../refusals";
import { safeSlice } from "../resultBound";
import { scopeLanguageHint } from "../searchLanguages";
import { createSearchResultBuilder, prioritizePartials, searchPageMore } from "../searchNotes";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import {
  MAX_QUERY_CHARS,
  READ_DOCUMENTS,
  SEARCH_PAGE_SIZE,
  SEARCH_PASSAGES_PER_RESULT,
} from "./constants";
import type { AgentAccess } from "./interface";
import { hasUnlentExamples, holdsMore, sharesAll } from "./reach";
import type { createReadState } from "./readState";
import type { AgentPassage, AgentSearchResult } from "./readTypes";
import type { createAccessScope } from "./scope";
import { joinLeft } from "./text";

export function createAccessSearch(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  readStateMod: ReturnType<typeof createReadState>,
): Pick<AgentAccess, "search"> & ThisType<AgentAccess> {
  const { asResult, call, checkedItem, deps, fitWhile, otherLanguages, pairingId, t } = base;
  const { notShared } = callFormatMod;
  const { defaultSearchScope, partialFor, searchScopeOf, unreadLine, unreadOf } = scopeMod;
  const { repeatedOf } = readStateMod;
  return {
    search(input) {
      const query = typeof input?.query === "string" ? input.query : "";
      return call<AgentSearchResult>("search", query, [READ_DOCUMENTS], async (pairing) => {
        const words = text(input?.query, "query", MAX_QUERY_CHARS);
        const page = whole(input?.page, "page", 1, Number.MAX_SAFE_INTEGER, 1);
        const start =
          input?.from !== undefined
            ? whole(input.from, "from", 0, Number.MAX_SAFE_INTEGER, 0)
            : SEARCH_PAGE_SIZE * (page - 1);
        let activePairing = pairing;
        let reachAtStart = deps.reachVersion?.();
        const declaredFolders = (input?.folderIds ?? []).filter(
          (each): each is string => typeof each === "string",
        );
        const declared: RunCallDeclaredScope | undefined =
          declaredFolders.length > 0 ? { folderIds: [...new Set(declaredFolders)] } : undefined;
        const noteDefault = defaultSearchScope(activePairing, input?.folderIds);
        let allOpenCount =
          noteDefault === null &&
          checkedItem.leftOut().size === 0 &&
          sharesAll(activePairing) &&
          (input?.folderIds === undefined || input.folderIds.length === 0) &&
          deps.allOpenDocumentCount
            ? deps.allOpenDocumentCount()
            : null;
        let documentIds: string[] = [];
        if (allOpenCount === null) {
          documentIds = noteDefault ?? searchScopeOf(activePairing, input?.folderIds);
          const refresh = deps.refreshLiveTranscripts(documentIds);
          if (refresh) {
            await refresh;
            activePairing = deps.admit(pairingId);
            reachAtStart = deps.reachVersion?.();
            const current = new Set(searchScopeOf(activePairing, input?.folderIds));
            documentIds = documentIds.filter((id) => current.has(id));
          }
        }
        const scopeTotal = allOpenCount ?? documentIds.length;
        if (scopeTotal === 0) {
          const line = notShared();
          const examplesLine = hasUnlentExamples(deps, activePairing)
            ? t("agents.read.examplesNotShared")
            : null;
          return {
            result: {
              note: t("agents.search.emptyScope"),
              passages: [],
              page,
              more: false,
              ...(line !== null && { notShared: line }),
              ...(examplesLine !== null && { examplesNote: examplesLine }),
            },
            count: 0,
            documentIds: [],
            ...(declared && { declared }),
          };
        }
        // A search over a page of Documents or fewer reads inside them: every matching Passage.
        // Over more, a result for each Document, so the Documents that share most of a name or
        // its words don't fill the pages with one Document's Passages (#3989).
        const byDocument = scopeTotal > SEARCH_PAGE_SIZE;
        // What the agent reaches may change while the search waits: it counts and tells only what
        // the agent reaches once the search can start (#3412). When no store write occurred
        // meanwhile, reuse the scope just computed instead of scanning 10,000 Documents twice (#3989).
        let granted = activePairing;
        let reach: Set<string> | null = allOpenCount !== null ? null : new Set<string>(documentIds);
        const reachStillUnchanged = () => {
          const versionNow = deps.reachVersion?.();
          granted = deps.admit(pairingId);
          return (
            reachAtStart !== undefined &&
            versionNow === reachAtStart &&
            granted.folderIds.length === activePairing.folderIds.length &&
            granted.folderIds.every((id, index) => id === activePairing.folderIds[index])
          );
        };
        const searched = await deps.searchPage(
          words,
          () => {
            if (reachStillUnchanged()) return documentIds;
            allOpenCount = null;
            const nextIds = searchScopeOf(granted, input?.folderIds);
            reach = new Set(nextIds);
            return documentIds.length > 0 ? documentIds.filter((id) => reach?.has(id)) : nextIds;
          },
          {
            ...(byDocument && { perDocument: SEARCH_PASSAGES_PER_RESULT }),
            offset: start,
            count: SEARCH_PAGE_SIZE,
            ...(allOpenCount !== null && { allOpen: () => reachStillUnchanged() }),
          },
        );
        otherLanguages.searched(words);
        const terms = keywordTerms(words);
        const cited = input?.cited === true;
        // A Document's Passages come one after another in its result (`searchPage`).
        const results: { passages: AgentPassage[]; matched: number }[] = [];
        const pruneResultsToReach = (allowed: ReadonlySet<string>): void => {
          for (let i = results.length - 1; i >= 0; i -= 1) {
            const entry = results[i];
            if (!entry) continue;
            entry.passages = entry.passages.filter((p) => allowed.has(p.documentId));
            if (entry.passages.length === 0) results.splice(i, 1);
          }
        };
        const refreshReachAfterYield = (): void => {
          if (reachStillUnchanged()) return;
          allOpenCount = null;
          const nextReach = new Set(searchScopeOf(granted, input?.folderIds));
          reach =
            documentIds.length > 0
              ? new Set(documentIds.filter((id) => nextReach.has(id)))
              : nextReach;
          pruneResultsToReach(reach);
        };
        let previousPassage: WindowedPassage | undefined;
        let turnStarted = Date.now();
        let yielded = false;
        for (const passage of searched.passages) {
          const nextTurn = await yieldTurnIfLong(turnStarted);
          if (nextTurn !== turnStarted) {
            turnStarted = nextTurn;
            yielded = true;
            refreshReachAfterYield();
          }
          if (reach !== null && !reach.has(passage.documentId)) continue;
          let ownStart = 0;
          if (passage.matches && passage.position > 0) {
            const before =
              previousPassage &&
              previousPassage.documentId === passage.documentId &&
              previousPassage.position === passage.position - 1
                ? previousPassage
                : deps.passagesBetween(
                    passage.documentId,
                    passage.position - 1,
                    passage.position - 1,
                  )[0];
            ownStart = repeatedOf(before, passage);
          }
          previousPassage = passage;
          const told = asResult(granted, passage, terms, cited, undefined, ownStart);
          const last = results.at(-1);
          if (byDocument && last?.passages[0]?.documentId === passage.documentId) {
            last.passages.push(told);
          } else {
            results.push({ passages: [told], matched: passage.matched });
          }
        }
        if (yielded) refreshReachAfterYield();
        const matching = new Set(
          searched.passages.filter((each) => each.matches).map((each) => each.passageId),
        );
        const shownOf = (result: { passages: AgentPassage[]; matched: number }, count?: number) =>
          searchPageMore(result, matching, byDocument, count);
        const passages = results.flatMap((result) => result.passages);
        // Told with every page: only the agent can tell whether its Passages answer the User.
        const line = holdsMore(deps, granted) ? t("agents.notShared") : null;
        const allOpenMode = reach === null && allOpenCount !== null;
        const scopeSet = reach ?? new Set<string>();
        const searchedNow = allOpenMode
          ? []
          : documentIds.length > 0
            ? documentIds.filter((id) => scopeSet.has(id))
            : [...scopeSet];
        const shownDocIds = passages.map((each) => each.documentId);
        const partials = allOpenMode
          ? prioritizePartials(partialFor(undefined), shownDocIds)
          : partialFor([...new Set([...shownDocIds, ...scopeSet])]);
        const partial = notReadSummary(partials);
        const unread = unreadOf(allOpenMode ? undefined : searchedNow);
        const unreadSaid = unreadLine(
          unread,
          allOpenMode ? (allOpenCount ?? 0) : searchedNow.length,
        );
        const { languages: scopeLanguages, note: languageNote } = scopeLanguageHint({
          query: words,
          scopeLanguages: deps.searchableLanguages?.(allOpenMode ? undefined : searchedNow) ?? [],
          matchedDocuments: searched.matchedDocuments,
          unmatchedCount: searched.unmatched.length,
          language: deps.language(),
          t,
        });
        const buildSearch = createSearchResultBuilder({
          searched,
          terms,
          page,
          start,
          hasFrom: input?.from !== undefined,
          pageSize: SEARCH_PAGE_SIZE,
          byDocument,
          notShared: line,
          partial,
          unread: unreadSaid,
          scopeLanguages,
          languageNote,
          language: deps.language(),
          t,
          joinLeft,
        });
        // Fewer results on a page before fewer Passages in one, and a Passage clipped last.
        const fitted = fitWhile(results.length, (count) =>
          buildSearch(
            results.slice(0, count).flatMap((result) => shownOf(result)),
            count,
            results.length - count,
          ),
        );
        let result = fitted.result;
        const firstResult = results[0];
        if (fitted.count === 0 && firstResult) {
          const some = fitWhile(firstResult.passages.length, (count) =>
            buildSearch(shownOf(firstResult, count), 1, results.length - 1),
          );
          result = some.result;
          const first = firstResult.passages[0];
          if (some.count === 0 && first) {
            result = fitWhile(first.text.length, (chars) => {
              const clipped: AgentPassage = {
                passageId: first.passageId,
                documentId: first.documentId,
                document: first.document,
                location: first.location,
                text: `${safeSlice(first.text, chars)}…`,
              };
              return buildSearch(
                shownOf({ passages: [clipped], matched: firstResult.matched }),
                1,
                results.length - 1,
                first.passageId,
              );
            }).result;
          }
        }
        return {
          result,
          count: result.passages.length,
          documentIds: result.passages.map((passage) => passage.documentId),
          disclosedDocumentIds: [
            ...partials.map((each) => each.id),
            ...unread.map((each) => each.id),
          ],
          ...(declared && { declared }),
        };
      });
    },
  };
}
