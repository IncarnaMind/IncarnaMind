import type { Document } from "../../core/api";

const DRAFT_KINDS = ["docx", "pptx", "xlsx"] as const;

/**
 * The file of an add the others were added for: its Word file, without one its deck, without either
 * its workbook. Undefined with several of that kind: no guess which is the draft (#4972).
 */
export function addedDraft(
  documents: readonly Document[],
  ids: ReadonlySet<string>,
): Document | undefined {
  const added = documents.filter((each) => ids.has(each.id));
  const kind = DRAFT_KINDS.find((each) => added.some((file) => file.kind === each));
  const drafts = added.filter((file) => file.kind === kind);
  return drafts.length === 1 ? drafts[0] : undefined;
}
