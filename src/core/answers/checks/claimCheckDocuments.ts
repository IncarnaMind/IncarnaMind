import type { LiveDocument } from "../../../shared/citations";
import type { AnalysisToolOptions } from "../../analysis/tool";
import type { Document } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import type { AnswerDocuments } from "../citations";
import type { DocumentLanguage } from "../engine";

export type ClaimCheckDocuments = Pick<
  AnswerDocuments,
  "citationSource" | "pageTexts" | "documentDate" | "speakers"
> & {
  searchableCount(documentIds: readonly string[] | null): number;
  passagesBetween(documentId: string, from: number, to: number): WindowedPassage[];
  searchableLanguages(documentIds: readonly string[] | null): DocumentLanguage[];
  /** The ids of Documents with Passages to search, without reading Passage text lengths. */
  searchableIds?(documentIds: readonly string[] | null): readonly string[];
  /** The Documents with Passages to search, with their names: what a search names one by. */
  searchableBySize(documentIds: readonly string[] | null): { id: string; name: string }[];
  savedBySearch(documentId: string): boolean;
  getMany?(documentIds: readonly string[]): Document[];
  unreadPartial?(documentIds?: readonly string[]): { id: string; name: string; notRead: string }[];
  names?(): readonly LiveDocument[];
  /** Whether a sheet or a CSV file is among the Documents to search. */
  searchableHasSheets?(documentIds: readonly string[] | null): boolean;
  wholeFile?: AnalysisToolOptions["wholeFile"];
  unreadParts?: AnalysisToolOptions["unreadParts"];
};

export function searchableIdsOf(
  documents: Pick<ClaimCheckDocuments, "searchableIds" | "searchableBySize">,
  documentIds: readonly string[] | null,
): readonly string[] {
  return documents.searchableIds
    ? documents.searchableIds(documentIds)
    : documents.searchableBySize(documentIds).map((each) => each.id);
}
