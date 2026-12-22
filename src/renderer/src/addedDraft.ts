import type { Document, LinkedFolder } from "../../core/api";

/** The files a change brought in, whose draft its line offers to check. */
export interface BroughtIn {
  addedDocuments?: ReadonlySet<string>;
  /** The Linked folder it made; empty until the link is made. */
  linkedFolderId?(): string;
}

const DRAFT_KINDS = ["docx", "pptx", "xlsx"] as const;

/**
 * The file of an add the others were added for: its Word file, without one its deck, without either
 * its workbook. Undefined with several of that kind: no guess which is the draft (#4972). A file
 * whose check is `waiting` for something to check against comes first: they were added for it.
 */
export function addedDraft(
  documents: readonly Document[],
  ids: ReadonlySet<string>,
  waiting: string | null = null,
): Document | undefined {
  if (waiting !== null && ids.size > 0 && !ids.has(waiting)) {
    const waits = documents.find((each) => each.id === waiting);
    if (waits) return waits;
  }
  const added = documents.filter((each) => ids.has(each.id));
  const kind = DRAFT_KINDS.find((each) => added.some((file) => file.kind === each));
  const drafts = added.filter((file) => file.kind === kind);
  return drafts.length === 1 ? drafts[0] : undefined;
}

/**
 * A Linked folder's draft, by the same rule, with the ids of its files: once its first look has
 * listed them all and the draft is read, so the file named never changes while others come in.
 */
export function linkedDraft(
  documents: readonly Document[],
  linked: Pick<LinkedFolder, "id" | "status"> | undefined,
  waiting: string | null = null,
): { file: Document; ids: ReadonlySet<string> } | null {
  if (linked?.status !== "watching") return null;
  const ids = new Set(
    documents.flatMap((each) => (each.linkedFolderId === linked.id ? [each.id] : [])),
  );
  const file = addedDraft(documents, ids, waiting);
  return file?.status === "ready" ? { file, ids } : null;
}
