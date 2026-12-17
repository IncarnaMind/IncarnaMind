import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { GENERATED_MARK, type ProposalRef } from "../../../core/api";
import { addOnlyTargets } from "../../../shared/proposals";
import { keepsTypedWords } from "../../../shared/typedWords";

const ADD_ONLY = addOnlyTargets();

/** Whether text is marked as AI text. */
export const isAiText = (node: ProseMirrorNode): boolean =>
  node.marks.some((mark) => mark.type.name === GENERATED_MARK);

function holdsText(node: ProseMirrorNode, ai: boolean): boolean {
  let found = false;
  node.descendants((child) => {
    if (child.isText && isAiText(child) === ai) found = true;
    return !found;
  });
  return found;
}

/**
 * Whether only the AI's words in a Block `ref` adds whole are the change's (`keepsTypedWords`):
 * its Reject keeps the words the User typed in it.
 */
export const onlyAiWords = (node: ProseMirrorNode, ref: ProposalRef): boolean =>
  keepsTypedWords(ref, ADD_ONLY, () => holdsText(node, true));

/** Whether the User typed in a Block `ref` adds whole, and its Reject keeps their words. */
export const typedIn = (node: ProseMirrorNode, ref: ProposalRef): boolean =>
  holdsText(node, false) && onlyAiWords(node, ref);

/**
 * The words of a Block `ref` adds whole that are the change's, as `textBetween` reads them: every
 * word, or the AI's only (`onlyAiWords`), each inline node as `leaf`.
 */
export function changeWordsOf(node: ProseMirrorNode, ref: ProposalRef, leaf: string): string {
  if (!onlyAiWords(node, ref)) return node.textBetween(0, node.content.size, "\n", leaf);
  let text = "";
  node.descendants((child) => {
    if (child.isTextblock && text) text += "\n";
    if (child.isText) text += isAiText(child) ? (child.text ?? "") : "";
    else if (child.isLeaf && child.isInline) text += leaf;
  });
  return text;
}
