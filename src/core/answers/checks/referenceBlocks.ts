import * as Y from "yjs";
import { isReferenceHeading } from "../../../shared/referenceList";
import { referenceBlockIds } from "../../../shared/referenceSkip";
import { INLINE_NODE } from "../../../shared/sentences";
import { type Verification, verificationOf } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE, CHART_NODE } from "../../api";

/** Reads `verificationOf(doc)` at most once across a single sentence-collection pass. */
export function verificationReader(doc: Y.Doc | null): () => Verification | null {
  let cached: Verification | null | undefined;
  return () => {
    if (cached === undefined) cached = doc ? verificationOf(doc) : null;
    return cached;
  };
}

/** Whether `doc` is a per-cell verified workbook, reading `verificationOf(doc)` at most once. */
export function perCellWorkbookReader(
  doc: Y.Doc | null,
  readVerification = verificationReader(doc),
): () => boolean {
  let cached: boolean | undefined;
  return () => {
    if (cached === undefined) {
      const workbook = readVerification()?.workbook;
      cached = workbook?.typedBlocks !== undefined && workbook.cells !== undefined;
    }
    return cached;
  };
}

/**
 * The id of the top-level Block a sentence is in: its own paragraph's, or the table's or list's
 * that holds the paragraph. A write is named by its top-level Blocks.
 */
export function topLevelBlockId(sentence: { element: Y.XmlElement; blockId: string }): string {
  let at: Y.XmlElement = sentence.element;
  while (at.parent instanceof Y.XmlElement) at = at.parent;
  const id = at.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : sentence.blockId;
}

function isInsideTable(element: Y.XmlElement): boolean {
  let at: Y.AbstractType<unknown> | null = element.parent;
  while (at instanceof Y.XmlElement) {
    if (at.nodeName === "table") return true;
    at = at.parent;
  }
  return false;
}

/**
 * Block ids belonging to a verified file's reference list (heading + entries), omitted from
 * claim checking so bibliography entries are never counted or checked as body claims.
 */
export function referenceBlocksOf(
  readVerification: () => Verification | null,
  allBlocks: readonly { element: Y.XmlElement }[],
  textOf: (element: Y.XmlElement) => string,
): ReadonlySet<string> | null {
  const headingAt = allBlocks.findIndex(({ element }) => {
    if (element.nodeName === CHART_NODE || isInsideTable(element)) return false;
    return isReferenceHeading(textOf(element).replaceAll(INLINE_NODE, " "));
  });
  if (headingAt < 0) return null;
  const verification = readVerification();
  if (verification === null || verification.workbook !== undefined) return null;
  const blocks = allBlocks.slice(headingAt).flatMap(({ element }) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || element.nodeName === CHART_NODE) return [];
    return [
      {
        id,
        heading: element.nodeName === "heading",
        text: textOf(element).replaceAll(INLINE_NODE, " "),
        inTable: isInsideTable(element),
      },
    ];
  });
  return referenceBlockIds(blocks);
}
