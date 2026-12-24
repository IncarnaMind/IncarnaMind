import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE, type MindCheckEarly } from "../../../core/api";
import { sentencesOf } from "./paragraphSentences";
import { positionOf } from "./proposalReview";

export interface EarlySentenceRange {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  /** Where the footnote whose text holds it is. */
  readonly footnote?: number;
}

function isInTable(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1)
    if ($pos.node(depth).type.name === "table") return true;
  return false;
}

/**
 * Locates an early-checking sentence in the editor as it stands now (#4036). When `text` is
 * carried, the sentence is matched inside its Block by exact text and occurrence so the checking
 * mark moves with edits before it and vanishes immediately if the sentence is edited or deleted.
 */
export function resolveEarlySentence(
  doc: ProseMirrorNode,
  sentence: MindCheckEarly["sentences"][number],
): EarlySentenceRange | null {
  if (sentence.text === undefined) {
    const from = positionOf(doc, sentence.from);
    const to = positionOf(doc, sentence.to);
    if (from === null || to === null || to <= from) return null;
    return { key: `${sentence.from.blockId}:${sentence.from.offset}`, from, to };
  }
  const blockId = sentence.from.blockId;
  const wantOccurrence = sentence.occurrence ?? 0;
  let found: EarlySentenceRange | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (!node.inlineContent || node.attrs.id !== blockId) return !node.isLeaf;
    const match = sentencesOf(node, isInTable(doc, pos) ? "tableCell" : "text").find(
      (each) => each.text === sentence.text && each.occurrence === wantOccurrence,
    );
    if (match) {
      const from = pos + match.from;
      const to = pos + match.to;
      if (to > from && to <= pos + node.nodeSize - 1) {
        found = {
          key: `${blockId}:${wantOccurrence}:${sentence.text}`,
          from,
          to,
          ...(node.type.name === FOOTNOTE_NODE && { footnote: pos }),
        };
      }
    }
    return false;
  });
  return found;
}
