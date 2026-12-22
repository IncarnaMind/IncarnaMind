/** Where in a checked file a line of its check stands, as whoever opens the file finds it. */
import * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE, type DocumentKind } from "../../api";
import { wordsOf } from "./sentences";

export type FilePlace =
  | { kind: "page"; page: number }
  | { kind: "slide"; slide: number }
  /** A workbook's cell, "B5"; null in a check made before its cells kept their addresses (#3920). */
  | { kind: "cell"; sheet: string; cell: string | null }
  /** A Word file has no pages of its own: the heading above the line. */
  | { kind: "heading"; heading: string };

const idOf = (element: Y.XmlElement): string | null => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : null;
};

/** Reads a file's check once, for the place of each Block of it; null where the file has none to name. */
export function filePlacesOf(
  blocks: Y.XmlFragment,
  kind: DocumentKind | undefined,
  verification: Pick<Verification, "pages" | "workbook"> | null,
): (blockId: string) => FilePlace | null {
  const headings = new Map<string, string>();
  let heading = "";
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    if (block.nodeName !== "heading") {
      for (const each of [block, ...block.createTreeWalker(() => true)]) {
        const id = each instanceof Y.XmlElement ? idOf(each) : null;
        if (id !== null) headings.set(id, heading);
      }
      continue;
    }
    const id = idOf(block);
    if (id !== null) headings.set(id, heading);
    heading = wordsOf(block).trim();
  }
  return (blockId) => {
    const page = verification?.pages[blockId];
    const above = headings.get(blockId) ?? "";
    if (kind === "pdf") return page === undefined ? null : { kind: "page", page };
    if (kind === "pptx") return page === undefined ? null : { kind: "slide", slide: page };
    if (above === "") return null;
    if (kind === "docx") return { kind: "heading", heading: above };
    if (kind !== "xlsx") return null;
    const cell = verification?.workbook?.cells?.[blockId];
    return { kind: "cell", sheet: above, cell: cell?.slice(cell.lastIndexOf("!") + 1) ?? null };
  };
}
