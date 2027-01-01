/**
 * Which Documents were saved from which web page (#5152), held in a map of the Documents' versions,
 * so that whoever reads a result can tell that a page its sentence links to has come in since.
 */
import type { DocumentStatus, JudgedWith } from "../core/api";
import { pageKey } from "./linkedPages";

export interface SavedFromPage {
  id: string;
  status?: DocumentStatus;
  web?: { address: string } | null;
  found?: { address: string | null } | null;
  savedFrom?: string | null;
}

/** The pages a Document is a copy of, by `pageKey`: as added, as found, or as its own file says. */
export const pagesSavedAs = ({ web, found, savedFrom }: SavedFromPage): string[] => [
  ...new Set(
    [web?.address, found?.address, savedFrom].flatMap((each) => (each ? [pageKey(each)] : [])),
  ),
];

const entryKey = (page: string) => `saved-page:${page}`;

/** An entry for each page a Document that can be searched was saved from. */
export function savedPageEntries(documents: Iterable<SavedFromPage>): Map<string, string> {
  const entries = new Map<string, string>();
  for (const document of documents) {
    if (document.status !== "ready") continue;
    const { id } = document;
    for (const page of pagesSavedAs(document)) {
      const known = entries.get(entryKey(page));
      entries.set(entryKey(page), known === undefined ? id : `${known},${id}`);
    }
  }
  return entries;
}

/** The Documents saved from `page`, a `pageKey`. */
export const savedFrom = (versions: ReadonlyMap<string, string>, page: string): string[] =>
  versions.get(entryKey(page))?.split(",") ?? [];

type Pages = readonly (readonly [page: string, documentIds: readonly string[]])[];

/** The pages a sentence links to with their Documents, as its result keeps them (`JudgedWith.links`). */
export const writtenPages = (pages: Pages): string => JSON.stringify(pages);

export function recordedPages(links: string | undefined): Pages {
  if (links === undefined) return [];
  try {
    const read: unknown = JSON.parse(links);
    return Array.isArray(read)
      ? read.flatMap((each: unknown): Pages => {
          if (!Array.isArray(each) || typeof each[0] !== "string") return [];
          const ids: unknown = each[1];
          return [[each[0], Array.isArray(ids) ? ids.map(String) : []]];
        })
      : [];
  } catch {
    // Written by a build that keeps it another way: nothing is told of it.
    return [];
  }
}

/** Whether a page the sentence links to has been added since its result. */
export const linkedPageAdded = (
  judged: JudgedWith | undefined,
  versions: ReadonlyMap<string, string> | null,
): boolean =>
  versions !== null &&
  recordedPages(judged?.links).some(([page, ids]) =>
    savedFrom(versions, page).some((id) => !ids.includes(id)),
  );
