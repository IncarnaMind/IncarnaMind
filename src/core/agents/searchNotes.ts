import { listOf } from "../../shared/i18n/join";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { SearchPage } from "../documents/search";
import type { AgentPassage, AgentSearchResult } from "./access";

export interface SearchResultBuilderInput {
  readonly searched: SearchPage;
  readonly terms: readonly string[];
  readonly page: number;
  readonly start: number;
  readonly hasFrom: boolean;
  readonly pageSize: number;
  readonly byDocument: boolean;
  readonly notShared: string | null;
  readonly partial: string | null;
  readonly unread: string | null;
  readonly language: Parameters<typeof listOf>[1];
  readonly t: (key: MessageKey, params?: MessageParams) => string;
  readonly joinLeft: (...parts: (string | undefined)[]) => string | undefined;
}

/**
 * Returns a builder for `AgentSearchResult` pages with factual notes placed first and honest
 * `more` (#3989): reports only exact facts (past-end page, words no Document holds, or that no
 * single Document holds all query words together) without hiding results behind a score threshold,
 * and marks `more` true only while more results of the same kind exist.
 */
export function createSearchResultBuilder(input: SearchResultBuilderInput) {
  const {
    searched,
    terms,
    page,
    start,
    hasFrom,
    pageSize,
    byDocument,
    notShared,
    partial,
    unread,
    language,
    t,
    joinLeft,
  } = input;
  const { results, unmatched, matchedDocuments, matchedPassages, allTermsCount, sameKindResults } =
    searched;
  const past =
    start === 0 || start < results
      ? null
      : hasFrom
        ? t(results === 1 ? "agents.search.fromPastEnd.one" : "agents.search.fromPastEnd.other", {
            from: start,
            count: results,
          })
        : t("agents.search.pastEnd", { page, last: Math.max(1, Math.ceil(results / pageSize)) });
  const listWords = (list: readonly string[]): string => {
    const quoted = list.slice(0, 8).map((word) => `“${word}”`);
    if (list.length > 8) {
      quoted.push(t("agents.search.moreWords", { count: list.length - 8 }));
    }
    return listOf(quoted, language);
  };
  const weakNote =
    past !== null
      ? null
      : unmatched.length > 0
        ? matchedDocuments > 0 && unmatched.length < terms.length
          ? t("agents.search.someWordsMissing", { words: listWords(unmatched) })
          : t("agents.search.noWordsHeld", { words: listWords(unmatched) })
        : terms.length >= 2 && allTermsCount === 0 && matchedDocuments > 0
          ? t("agents.search.noDocumentHoldsAll", { words: listWords(terms) })
          : null;
  const note = past ?? weakNote;
  const weakMatch = unmatched.length > 0 || (terms.length >= 2 && allTermsCount === 0);
  const fullLimit =
    byDocument && terms.length >= 2 ? (sameKindResults ?? allTermsCount ?? results) : results;
  const hasMorePages = byDocument
    ? !weakMatch && fullLimit > start + pageSize
    : results > start + pageSize;

  return (
    kept: AgentPassage[],
    keptResults: number,
    omitted: number,
    clippedId?: string,
  ): AgentSearchResult => {
    const nextFrom = omitted > 0 || (hasFrom && hasMorePages) ? start + keptResults : undefined;
    return {
      ...(note !== null && { note }),
      passages: kept,
      page,
      more: hasMorePages || omitted > 0,
      ...(nextFrom !== undefined && { nextFrom }),
      matched: { passages: matchedPassages, documents: matchedDocuments },
      ...(unmatched.length > 0 && { unmatched }),
      ...(notShared !== null && { notShared }),
      ...(partial !== null && { notRead: partial }),
      ...(unread !== null && { unread }),
      ...(omitted > 0 || clippedId !== undefined
        ? {
            left: joinLeft(
              clippedId !== undefined
                ? t("agents.search.clipped", { passageId: clippedId })
                : undefined,
              omitted > 0 && nextFrom !== undefined
                ? t(omitted === 1 ? "agents.search.left.one" : "agents.search.left.other", {
                    count: omitted,
                    from: nextFrom,
                  })
                : undefined,
            ),
          }
        : {}),
    };
  };
}

export function searchPageMore(
  result: { passages: AgentPassage[]; matched: number },
  matching: ReadonlySet<string>,
  byDocument: boolean,
  count = result.passages.length,
): AgentPassage[] {
  const kept = result.passages.slice(0, count);
  const last = kept.at(-1);
  const more = result.matched - kept.filter((each) => matching.has(each.passageId)).length;
  return byDocument && last && more > 0 ? [...kept.slice(0, -1), { ...last, more }] : kept;
}

/** Orders partial-read warnings so Documents shown on this page appear first. */
export function prioritizePartials<T extends { id: string }>(
  partials: T[],
  shownDocumentIds: readonly string[],
): T[] {
  if (partials.length <= 1 || shownDocumentIds.length === 0) return partials;
  const priority = new Map<string, number>();
  shownDocumentIds.forEach((id, idx) => {
    if (!priority.has(id)) priority.set(id, idx);
  });
  return [...partials].sort(
    (a, b) =>
      (priority.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (priority.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}
