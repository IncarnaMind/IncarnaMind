/** Where in a checked file a line of its check stands, as whoever opens the file finds it. */
import * as Y from "yjs";
import type { Verification } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE, type DocumentKind } from "../../api";
import { isFootnote } from "./footnotes";
import { wordsOf } from "./sentences";
import { onlyInNotes } from "./verifySlides";

export type FilePlace =
  | { kind: "page"; page: number }
  | { kind: "slide"; slide: number; notes?: true }
  /** A workbook's cell, "B5"; null in a check made before its cells kept their addresses (#3920). */
  | { kind: "cell"; sheet: string; cell: string | null }
  /** A Word, Markdown or text file has no pages of its own: the heading above the line. */
  | { kind: "heading"; heading: string }
  | { kind: "footnote" | "endnote"; heading: string | null };

const idOf = (element: Y.XmlElement): string | null => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : null;
};

/** Reads a file's check once, for the place of each Block of it; null where the file has none to name. */
export function filePlacesOf(
  blocks: Y.XmlFragment,
  kind: DocumentKind | undefined,
  verification: Pick<Verification, "pages" | "workbook" | "slides"> | null,
): (blockId: string) => FilePlace | null {
  const lines = new Map<string, { element: Y.XmlElement; heading: string }>();
  let heading = "";
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    const own = block.nodeName === "heading" ? wordsOf(block).trim() : null;
    for (const each of [block, ...block.createTreeWalker(() => true)]) {
      const id = each instanceof Y.XmlElement ? idOf(each) : null;
      if (id !== null && each instanceof Y.XmlElement)
        lines.set(id, { element: each, heading: each === block ? heading : (own ?? heading) });
    }
    heading = own ?? heading;
  }
  return (blockId) => {
    const page = verification?.pages[blockId];
    const line = lines.get(blockId);
    const above = line?.heading ?? "";
    if (kind === "pdf") return page === undefined ? null : { kind: "page", page };
    if (kind === "pptx") {
      if (page === undefined) return null;
      const inNotes =
        line !== undefined &&
        onlyInNotes(verification?.slides?.[page] ?? "", wordsOf(line.element).trim());
      return { kind: "slide", slide: page, ...(inNotes && { notes: true }) };
    }
    if (line && isFootnote(line.element)) {
      const { endnote } = line.element.getAttributes() as Record<string, unknown>;
      return { kind: endnote === true ? "endnote" : "footnote", heading: above || null };
    }
    if (above === "" || kind === undefined || kind === "csv") return null;
    if (kind !== "xlsx") return { kind: "heading", heading: above };
    const cell = verification?.workbook?.cells?.[blockId];
    return { kind: "cell", sheet: above, cell: cell?.slice(cell.lastIndexOf("!") + 1) ?? null };
  };
}
