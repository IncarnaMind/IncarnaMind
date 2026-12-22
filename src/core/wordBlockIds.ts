/**
 * Gives a Word file's Blocks, as an import has just read them, the ids the file's check knows them
 * by (#4956), so what the check kept by Block holds in the Note as it does in the file. The same
 * reader read both: each node is paired with the one that says the same, in order, and only where
 * both hold as many of it. A node left unpaired keeps its own new id.
 */
import type { NodeJSON } from "../shared/blockJson";
import { INLINE_NODE } from "../shared/sentences";
import { BLOCK_ID_ATTRIBUTE } from "./api";
import type { WordStructure } from "./documents/formats/docxImport";

function byWords(blocks: readonly NodeJSON[]): Map<string, NodeJSON[]> {
  const nodes = new Map<string, NodeJSON[]>();
  const visit = (node: NodeJSON): string => {
    if (node.type === "text") return node.text ?? "";
    const words = (node.content ?? []).map(visit).join("") || INLINE_NODE;
    if (typeof node.attrs?.[BLOCK_ID_ATTRIBUTE] === "string") {
      const key = `${node.type}\n${words}`;
      nodes.set(key, [...(nodes.get(key) ?? []), node]);
    }
    return words;
  };
  for (const block of blocks) visit(block);
  return nodes;
}

export function takeBlockIds(structure: WordStructure, from: readonly NodeJSON[]): void {
  const theirs = byWords(from);
  for (const [key, ours] of byWords(structure.blocks)) {
    const same = theirs.get(key);
    if (same?.length !== ours.length) continue;
    ours.forEach((node, index) => {
      const old = node.attrs?.[BLOCK_ID_ATTRIBUTE] as string;
      const id = same[index]?.attrs?.[BLOCK_ID_ATTRIBUTE];
      node.attrs = { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: id };
      const source = structure.sources.get(old);
      structure.sources.delete(old);
      if (source) structure.sources.set(id as string, source);
    });
  }
}
