import type { NodeJSON } from "../../shared/blockJson";
import { readWordAtom, wordAtomText } from "../../shared/wordFiles";
import { type DocumentVersionText, WORD_ATOM_NODE, WORD_BLOCK_NODE } from "../api";
import { TEXT_BLOCKS } from "./content";

/** A line of text as two readings of one file agree on it: a Word file's spaces, tabs and hyphens are read in more than one way. */
export const plainLine = (line: string): string =>
  line.replaceAll("\u2011", "-").replaceAll("\u00ad", "").replace(/\s+/g, " ").trim();

/**
 * The lines of a Word Document's text as kept in the Library (`extractDocx`): one for each
 * paragraph or table row, whose cells are apart by tabs. Its comments, which come after the text
 * they are on, and its footnotes are left out: neither is a paragraph of it.
 */
export function linesOfPages(pages: DocumentVersionText["pages"]): string[] {
  return pages.flatMap(({ text, label }) => {
    if (label?.notes) return [];
    const comments = label?.comments?.length ?? 0;
    const parts = text.split("\n\n");
    return parts
      .slice(0, Math.max(1, parts.length - comments))
      .join("\n")
      .split("\n")
      .filter((line) => plainLine(line) !== "");
  });
}

function textOf(node: NodeJSON): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "footnote") return "";
  if (node.type === WORD_ATOM_NODE) return wordAtomText(readWordAtom(node.attrs ?? {}));
  if (node.type === "inlineMath") return String(node.attrs?.latex ?? "");
  return (node.content ?? []).map(textOf).join("");
}

const lineIn = (nodes: readonly NodeJSON[]) => nodes.flatMap(linesOf).join(" ");

/** The same lines of a Block of a Note, in the same order; a header or footer is not in the text. */
export function linesOf(node: NodeJSON): string[] {
  if (TEXT_BLOCKS.has(node.type)) return textOf(node).split("\n").map(plainLine).filter(Boolean);
  if (node.type === "tableRow") {
    const line = plainLine(
      (node.content ?? []).map((cell) => lineIn(cell.content ?? [])).join(" "),
    );
    return line === "" ? [] : [line];
  }
  if (node.type === WORD_BLOCK_NODE) {
    const atom = readWordAtom(node.attrs ?? {});
    if (atom.kind === "header" || atom.kind === "footer") return [];
    return atom.text.split("\n").map(plainLine).filter(Boolean);
  }
  if (node.type === "blockMath")
    return [plainLine(String(node.attrs?.latex ?? ""))].filter(Boolean);
  return (node.content ?? []).flatMap(linesOf);
}
