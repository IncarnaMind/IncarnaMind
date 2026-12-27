import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { CLAIM_CHECK_MARK } from "../../../core/api";
import { claimPlaces } from "./claimChecks";

export function copiedCheckKey(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && id !== "" ? `id:${id}` : JSON.stringify(value);
}

export function checksInWithheldSentences(
  doc: ProseMirrorNode,
  withheld: (node: ProseMirrorNode) => boolean,
): Set<string> {
  const checks = new Set<string>();
  const add = (value: unknown) => {
    const key = copiedCheckKey(value);
    if (key !== null) checks.add(key);
  };
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    const pieces: { node: ProseMirrorNode; from: number; to: number }[] = [];
    block.forEach((node, offset) => {
      const from = pos + 1 + offset;
      pieces.push({ node, from, to: from + node.nodeSize });
    });
    for (const sentence of claimPlaces(block, pos).sentences) {
      const inSentence = pieces.filter(
        (piece) => piece.from < sentence.to && piece.to > sentence.from,
      );
      if (!inSentence.some(({ node }) => withheld(node))) continue;
      add(block.attrs.claimCheck);
      for (const { node } of inSentence) {
        add(node.attrs.claimCheck);
        for (const mark of node.marks) if (mark.type.name === CLAIM_CHECK_MARK) add(mark.attrs);
      }
    }
    return false;
  });
  return checks;
}
