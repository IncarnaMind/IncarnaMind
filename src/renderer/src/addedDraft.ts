import type { Document } from "../../core/api";
import { checksFile } from "./viewer/checksFile";

const DRAFT_KINDS = ["docx", "pptx", "xlsx"] as const;

/** PDFs beside one workbook: as often the sources as what is to be checked (#4992). */
const isPdfsAndWorkbook = (added: readonly Document[]): boolean => {
  const count = (kind: Document["kind"]) => added.filter((file) => file.kind === kind).length;
  return count("pdf") > 0 && count("xlsx") === 1 && count("docx") + count("pptx") === 0;
};

/**
 * The file of an add the others were added for: its Word file, without one its deck, without either
 * its workbook. Undefined with several of that kind, or PDFs beside the workbook: no guess which is
 * the draft (#4972). A file whose check is `waiting` for something to check against comes first:
 * they were added for it.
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
  if (isPdfsAndWorkbook(added)) return undefined;
  const kind = DRAFT_KINDS.find((each) => added.some((file) => file.kind === each));
  const drafts = added.filter((file) => file.kind === kind);
  return drafts.length === 1 ? drafts[0] : undefined;
}

/** The files of an add the User picks the one to check from, when either of two kinds may be it. */
export function addedToPick(
  documents: readonly Document[],
  ids: ReadonlySet<string>,
): readonly Document[] {
  const added = documents.filter((each) => ids.has(each.id));
  return isPdfsAndWorkbook(added) ? added.filter(checksFile) : [];
}
