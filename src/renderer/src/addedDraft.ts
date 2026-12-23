import type { Document, LinkedFolder } from "../../core/api";
import { checksFile } from "./viewer/checksFile";

/** The files a change brought in, whose draft its line offers to check. */
export interface BroughtIn {
  addedDocuments?: ReadonlySet<string>;
  /** The Linked folder it made; empty until the link is made. */
  linkedFolderId?(): string;
}

export const stillBeingRead = (documents: readonly Document[], ids: ReadonlySet<string>): boolean =>
  documents.some(
    ({ id, status }) => ids.has(id) && (status === "queued" || status === "extracting"),
  );

const DRAFT_KINDS = ["docx", "pptx", "xlsx"] as const;

/** PDFs beside one workbook: as often the sources as what is to be checked (#4992). */
const isPdfsAndWorkbook = (added: readonly Document[]): boolean => {
  const count = (kind: Document["kind"]) => added.filter((file) => file.kind === kind).length;
  return count("pdf") > 0 && count("xlsx") === 1 && count("docx") + count("pptx") === 0;
};

/**
 * Whether a PDF was added by itself while the files added before it left a draft to offer: a
 * supplier's quote as often as the draft's own source, so it isn't known any more which to check.
 */
function pdfAfterDraft(
  documents: readonly Document[],
  adds: readonly ReadonlySet<string>[],
): boolean {
  return adds.some((add, at) => {
    const [id] = add;
    if (add.size !== 1 || documents.find((each) => each.id === id)?.kind !== "pdf") return false;
    const before = new Set(adds.slice(0, at).flatMap((each) => [...each]));
    return addedDraft(documents, before) !== undefined;
  });
}

/**
 * The file of an add the others were added for: its Word file, without one its deck, without either
 * its workbook. Undefined with several of that kind, or PDFs beside the workbook: no guess which is
 * the draft (#4972). A file whose check is `waiting` for something to check against comes first:
 * they were added for it. `adds`: where the files came in several adds, each of them, in order.
 */
export function addedDraft(
  documents: readonly Document[],
  ids: ReadonlySet<string>,
  waiting: string | null = null,
  adds: readonly ReadonlySet<string>[] = [],
): Document | undefined {
  if (waiting !== null && ids.size > 0 && !ids.has(waiting)) {
    const waits = documents.find((each) => each.id === waiting);
    if (waits) return waits;
  }
  const added = documents.filter((each) => ids.has(each.id));
  if (isPdfsAndWorkbook(added) || pdfAfterDraft(documents, adds)) return undefined;
  const kind = DRAFT_KINDS.find((each) => added.some((file) => file.kind === each));
  const drafts = added.filter((file) => file.kind === kind);
  return drafts.length === 1 ? drafts[0] : undefined;
}

const hasSeveralWordFiles = (added: readonly Document[]): boolean =>
  added.filter((file) => file.kind === "docx").length > 1;

/**
 * The files of an add the User picks the one to check from: PDFs beside a workbook, or several Word
 * files, whose sources are as often Word files too (#5023); with a PDF added after them, newest first.
 */
export function addedToPick(
  documents: readonly Document[],
  ids: ReadonlySet<string>,
  adds: readonly ReadonlySet<string>[] = [],
): readonly Document[] {
  const added = documents.filter((each) => ids.has(each.id));
  if (pdfAfterDraft(documents, adds)) {
    const cameIn = (file: Document) => adds.findLastIndex((add) => add.has(file.id));
    return added.filter(checksFile).sort((one, other) => cameIn(other) - cameIn(one));
  }
  return isPdfsAndWorkbook(added) || hasSeveralWordFiles(added) ? added.filter(checksFile) : [];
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
