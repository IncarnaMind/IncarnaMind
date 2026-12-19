/**
 * The Library page, grouped by Folder (#240): its sections, its counts, the
 * line a search found and its problem line. Pure: no store, no bridge, so the tests import it.
 */

import type {
  Document,
  DocumentGroupAssignment,
  DocumentTextMatch,
  LibraryGroup,
  TextRange,
} from "../../core/api";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { type LibraryStatus, libraryStatus } from "./libraryFilters";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Not in a Folder's section, as a key beside the Folders' ids. */
export const NOT_IN_A_FOLDER = "not-in-a-folder";

/** The Recently deleted section at the page's foot. */
export const RECENTLY_DELETED = "recently-deleted";

/** How many Documents a section lists before "Show all N". */
export const FIRST_ROWS = 8;

export interface LibrarySection {
  /** The Folder's id, or `NOT_IN_A_FOLDER`. */
  key: string;
  folder: LibraryGroup | null;
  documents: Document[];
}

/** The Folders at the top of the tree: those with no parent, or whose parent isn't listed. */
export function rootFolders<T extends { id: string; parentId: string | null }>(
  folders: readonly T[],
): T[] {
  const ids = new Set(folders.map((folder) => folder.id));
  return folders.filter((folder) => folder.parentId === null || !ids.has(folder.parentId));
}

/** The Folders directly inside a Folder (or the top level), in the order given. */
export function childrenOf(
  folders: readonly LibraryGroup[],
  parentId: string | null,
): LibraryGroup[] {
  return folders.filter((folder) => folder.parentId === parentId);
}

/**
 * One section per Folder at the top of the tree, in the order given, then Not
 * in a Folder, each with its own Documents in the order given. A Document whose
 * Folder isn't among them is Not in a Folder. Every Folder shows, empty or not,
 * unless the page is narrowed, when a section with no match is left out; Not in
 * a Folder shows only while it holds something.
 */
export function sectionsOf(
  folders: readonly LibraryGroup[],
  documents: readonly Document[],
  folderOf: (documentId: string) => string | null,
  narrowing: boolean,
): LibrarySection[] {
  const known = new Set(folders.map((folder) => folder.id));
  const parentOf = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  const topFolder = (id: string): string | null => {
    const seen = new Set<string>();
    let at: string | null = id;
    while (at !== null && known.has(at) && !seen.has(at)) {
      seen.add(at);
      const parent: string | null = parentOf.get(at) ?? null;
      if (parent === null || !known.has(parent)) return at;
      at = parent;
    }
    return at;
  };
  const byFolder = new Map<string, Document[]>();
  const loose: Document[] = [];
  const matchesIn = new Set<string>();
  for (const document of documents) {
    const id = folderOf(document.id);
    if (id !== null && known.has(id)) {
      const list = byFolder.get(id);
      if (list) list.push(document);
      else byFolder.set(id, [document]);
      const top = topFolder(id);
      if (top !== null) matchesIn.add(top);
    } else loose.push(document);
  }
  const sections: LibrarySection[] = rootFolders(folders).map((folder) => ({
    key: folder.id,
    folder,
    documents: byFolder.get(folder.id) ?? [],
  }));
  sections.push({ key: NOT_IN_A_FOLDER, folder: null, documents: loose });
  return sections.filter(
    (section) =>
      section.documents.length > 0 ||
      (section.folder !== null && (!narrowing || matchesIn.has(section.folder.id))),
  );
}

/**
 * How many Documents each Folder holds, its sub-Folders included, counted as
 * the Library page lists them: those filed in it or in a Folder inside it.
 */
export function folderCounts(
  folders: readonly LibraryGroup[],
  documents: readonly Document[],
  assignments: readonly Pick<DocumentGroupAssignment, "documentId" | "groupId">[],
): Map<string, number> {
  const folderOf = new Map(assignments.map((each) => [each.documentId, each.groupId]));
  return treeCounts(
    folders,
    documents.flatMap((document) => {
      const id = folderOf.get(document.id) ?? null;
      return id === null ? [] : [{ folderId: id }];
    }),
  );
}

/**
 * How many of these things each Folder holds, its sub-Folders included: each
 * with the Folder it is in, so a thing in a sub-Folder counts for it too.
 */
export function treeCounts<T extends { id: string; parentId: string | null }>(
  folders: readonly T[],
  items: readonly { folderId: string }[],
): Map<string, number> {
  const known = new Set(folders.map((folder) => folder.id));
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.parentId !== null && known.has(folder.parentId))
      children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder.id]);
  }
  const direct = new Map<string, number>();
  for (const item of items) {
    if (known.has(item.folderId)) direct.set(item.folderId, (direct.get(item.folderId) ?? 0) + 1);
  }
  const counted = new Map<string, number>();
  const count = (id: string, seen: Set<string>): number => {
    const held = counted.get(id);
    if (held !== undefined) return held;
    if (seen.has(id)) return 0;
    seen.add(id);
    const total =
      (direct.get(id) ?? 0) +
      (children.get(id) ?? []).reduce((sum, child) => sum + count(child, seen), 0);
    counted.set(id, total);
    return total;
  };
  for (const folder of folders) count(folder.id, new Set());
  return counted;
}

/**
 * The line a Document was found by, started a few characters before the first
 * words found (at a word's start where words are spaced), so a narrow row
 * still shows them; "…" where it is cut.
 */
export function foundLine(
  found: Pick<DocumentTextMatch, "excerpt" | "highlights">,
  before = 16,
): { text: string; ranges: TextRange[] } {
  const first = found.highlights[0]?.start ?? 0;
  if (first <= before + 1) return { text: found.excerpt, ranges: found.highlights };
  let cut = first - before;
  const space = found.excerpt.slice(cut, first).search(/\s/);
  if (space !== -1) cut += space + 1;
  const code = found.excerpt.charCodeAt(cut);
  if (code >= 0xdc00 && code <= 0xdfff) cut -= 1;
  const shift = 1 - cut;
  return {
    text: `…${found.excerpt.slice(cut)}`,
    ranges: found.highlights.map((range) => ({
      start: range.start + shift,
      end: range.end + shift,
    })),
  };
}

/** What can be wrong with a Document that the problem line announces, in the order it names them. */
const PROBLEMS = ["no-text", "failed", "missing", "unavailable"] as const;
export type ProblemKind = (typeof PROBLEMS)[number];

export interface LibraryProblem {
  /** One kind, or "mixed" when the Documents have different ones. */
  kind: ProblemKind | "mixed";
  count: number;
  /** The status filter's options that show them. */
  statuses: LibraryStatus[];
}

/** The one line the page says about Documents it can't use, or null when there are none. */
export function problemOf(documents: readonly Document[]): LibraryProblem | null {
  const counts = new Map<ProblemKind, number>();
  for (const document of documents) {
    const status = libraryStatus(document);
    const kind = PROBLEMS.find((each) => each === status);
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const kinds = PROBLEMS.filter((kind) => counts.has(kind));
  const [only] = kinds;
  if (!only) return null;
  const count = kinds.reduce((sum, kind) => sum + (counts.get(kind) ?? 0), 0);
  return { kind: kinds.length === 1 ? only : "mixed", count, statuses: kinds };
}

const PROBLEM_WORDS: Record<LibraryProblem["kind"], { one: MessageKey; many: MessageKey }> = {
  "no-text": { one: "library.problem.noText.one", many: "library.problem.noText" },
  failed: { one: "library.problem.failed.one", many: "library.problem.failed" },
  missing: { one: "library.problem.missing.one", many: "library.problem.missing" },
  unavailable: { one: "library.problem.unavailable.one", many: "library.problem.unavailable" },
  mixed: { one: "library.problem.mixed", many: "library.problem.mixed" },
};

/** The problem in words, in the singular or the plural. */
export function problemText(problem: LibraryProblem, t: Translate): string {
  const words = PROBLEM_WORDS[problem.kind];
  return t(problem.count === 1 ? words.one : words.many, { count: problem.count });
}

/** The Source location option for the Documents added on their own (CONTEXT.md: Other Documents). */
export const OTHER_DOCUMENTS = "other";
