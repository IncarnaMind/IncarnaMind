import { NOT_READ } from "../../documents/evidence";
import { type AnswerDocuments, documentNamedAmong } from "../citations";
import type { CheckResults } from "./checkResults";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { liveCheckScope, readableDocuments, readableNow } from "./liveCheckScope";

export function liveCheckDocuments(
  deps: Pick<
    ClaimCheckDependencies,
    "documents" | "evidence" | "callMark" | "hasWallOutside" | "mayRecheckIn" | "blockedDocuments"
  >,
  request: Pick<ClaimCheckRequest, "scope" | "about" | "callIn" | "mindId">,
  results: Pick<CheckResults, "readVersion" | "leftOut">,
  hasDecisions: boolean,
  onSearch: (ids: string[]) => void,
) {
  const { scope } = request;
  const currentScope = () => liveCheckScope(deps, request);
  const readable = (id: string) => readableNow(deps, request.mindId, id);
  let finalizing = false;
  const locallyReadable = (id: string) => finalizing || readable(id);
  const scoped: AnswerDocuments = {
    searchableCount: () => deps.documents.searchableCount(currentScope().documentIds),
    // A search may name one Document, as an Answer's may: the one a Citation quotes, often.
    documentNamed: (name) => {
      return documentNamedAmong(
        deps.documents
          .searchableBySize(currentScope().documentIds)
          .filter((each) => !scope.excluded.has(each.id)),
        name,
      );
    },
    async search(query, searchSignal, within) {
      const found = await deps.evidence.search(
        query,
        liveCheckScope(deps, {
          ...request,
          scope: within ? { ...scope, documentIds: [...within] } : scope,
        }),
        searchSignal,
        // The check's model reads every Passage a search hands it and searches again in other
        // words, as an Answer's does, so no reranking model orders them first (#3326).
        { about: request.about ?? NOT_READ, checkRank: true },
      );
      // A web search's result never settles a citation of a court decision.
      const mayRead = readableDocuments(deps, request.mindId);
      const passages = found.passages.filter(
        (passage) =>
          mayRead(passage.documentId) &&
          (!hasDecisions || !deps.documents.savedBySearch(passage.documentId)),
      );
      onSearch([...new Set(passages.map((passage) => passage.documentId))]);
      for (const passage of passages) results.readVersion(passage.documentId, passage.contentHash);
      for (const each of found.excluded) if (mayRead(each.documentId)) results.leftOut(each);
      return passages;
    },
    citationSource: (passageId) => {
      const source = deps.documents.citationSource(passageId);
      return source && locallyReadable(source.documentId) ? source : null;
    },
    pageTexts: (documentId, contentHash, from, to) =>
      locallyReadable(documentId)
        ? deps.documents.pageTexts(documentId, contentHash, from, to)
        : [],
    documentDate: () => null,
    passagesBetween: (documentId, from, to) =>
      readable(documentId) ? deps.documents.passagesBetween(documentId, from, to) : [],
    // A Transcript's Passage is marked as this call's or an earlier one's, for an Answer asked in a call.
    callOf: (documentId) => {
      const call = readable(documentId)
        ? deps.callMark?.(request.callIn ?? null, documentId)
        : null;
      return call ? { note: call.note, startedAt: call.startedAt } : null;
    },
  };
  return {
    scoped,
    currentScope,
    readable,
    finishReading: () => {
      finalizing = true;
    },
  };
}
