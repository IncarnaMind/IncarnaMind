/** The Blocks a PDF's text makes in its check's document: its paragraphs, and its tables (#1368). */
import type * as Y from "yjs";
import { foldRadicals } from "../../../shared/text";
import { BLOCK_ID_ATTRIBUTE, type ScannedText } from "../../api";
import type { PagePart } from "../../documents/extract";
import { findTables, scannedRows, type TableGrid } from "../../documents/tables";
import type { NodeJSON } from "../blocks";
import { type DocumentPage, type PageParagraph, pageParagraphs } from "./claims";
import { withoutContents } from "./pdfContents";
import { lastOfText, overPage, runningLines, withoutPageLines } from "./pdfLines";
import { followsOn, isPlainText, linesRunOn, textParagraphs, textWidth } from "./textParagraphs";
import { tableNode } from "./verifyTables";

/** A Block the PDF's text makes, with the page of each of its rows (one for a paragraph). */
export interface DocumentBlock {
  node: NodeJSON;
  pages: number[];
  /** Of a paragraph whose last sentence ends on the next page: how much of its text is on this one. */
  first?: number;
}

interface ReadBlock {
  grid?: TableGrid;
  /** Its headings are the table's of the page before, which its own Block asks about. */
  carried?: boolean;
  text?: PageParagraph;
  first?: number;
  running?: true;
  pages: number[];
}

function scannedParts(page: ScannedText["pages"][number]): PagePart[] | null {
  const rows = scannedRows(page.text, page.anchors, page.label?.scan?.turn ?? 0);
  const tables = findTables(rows);
  if (tables.length === 0) return null;
  const lines = page.text.split("\n");
  const parts: PagePart[] = [];
  let at = 0;
  for (const table of tables) {
    const before = lines.slice(at, table.first).join("\n").trim();
    if (before) parts.push({ kind: "text", text: before });
    parts.push({ kind: "table", grid: table.grid });
    at = table.last + 1;
  }
  const after = lines.slice(at).join("\n").trim();
  if (after) parts.push({ kind: "text", text: after });
  return parts;
}

/** The Blocks a PDF's or a text file's text makes: its paragraphs, and its tables where its pages have them. */
export function documentBlocks(
  pages: readonly DocumentPage[],
  tables: ReadonlyMap<number, PagePart[]>,
  scanned: ScannedText["pages"],
  titles: readonly string[] = [],
): DocumentBlock[] {
  const blocks: ReadBlock[] = [];
  const width = textWidth(pages);
  const running = runningLines(pages, titles);
  const read = pages.map((unit) => {
    const scan = scanned.find((each) => each.page === unit.page);
    const parts = tables.get(unit.page) ??
      (scan && scannedParts(scan)) ?? [{ kind: "text" as const, text: unit.text }];
    return withoutPageLines(parts, unit, running);
  });
  const partsOf = withoutContents(pages, read);
  for (const [at, unit] of pages.entries()) {
    const parts = partsOf[at] ?? [];
    const whole = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
    const startsAt = blocks.length;
    parts.forEach((part, index) => {
      if (part.kind === "text") {
        const read = { ...unit, text: part.text };
        for (const text of isPlainText(unit)
          ? textParagraphs(read, width)
          : pageParagraphs(read, whole))
          blocks.push({ text, pages: [unit.page], ...(part.running && { running: true }) });
        return;
      }
      const last = blocks.at(-1);
      // The page's first part, in the columns of the table that ended the page before: the same table.
      if (index === 0 && last?.grid && last.grid.numeric.length === part.grid.numeric.length) {
        const repeated =
          part.grid.headings.join("|") === last.grid.headings.join("|") &&
          (part.grid.unprovenHeadings?.join("\n") ?? "") ===
            (last.grid.unprovenHeadings?.join("\n") ?? "");
        const headed =
          part.grid.headings.some((heading) => heading !== "") ||
          (part.grid.unprovenHeadings?.length ?? 0) > 0;
        if (repeated || !headed) {
          last.grid = { ...last.grid, rows: [...last.grid.rows, ...part.grid.rows] };
          last.pages.push(...part.grid.rows.map(() => unit.page));
          return;
        }
      }
      const headed = part.grid.headings.some((heading) => heading !== "");
      const before = blocks.findLast((block) => !block.running);
      const earlier = before?.grid ? before : undefined;
      // Over the page, with a running head between: a table with no headings of its own takes the one before's.
      const carried =
        !headed &&
        earlier?.grid &&
        earlier.grid.headings.some((heading) => heading !== "") &&
        earlier.pages.at(-1) === unit.page - 1 &&
        earlier.grid.numeric.length === part.grid.numeric.length
          ? earlier.grid.headings
          : null;
      const grid = carried ? { ...part.grid, headings: carried } : part.grid;
      blocks.push({
        grid,
        carried: carried !== null,
        pages: [...(headed || carried ? [unit.page] : []), ...part.grid.rows.map(() => unit.page)],
      });
    });
    if (unit.kind === "page") joinOverPage(blocks, startsAt, unit.page);
    else if (followsOn(pages[at - 1], unit)) joinOverPage(blocks, startsAt, unit.page, linesRunOn);
  }
  return blocks.map(({ grid, carried, text, first, pages: shown }) => ({
    node: grid ? tableNode(withIdeographs(grid), carried) : paragraphNode(text),
    pages: shown,
    ...(first !== undefined && { first }),
  }));
}

/** Gives the page before the end of a sentence that `page`, whose Blocks begin at `startsAt`, begins with. */
function joinOverPage(
  blocks: ReadBlock[],
  startsAt: number,
  page: number,
  runsOn?: typeof linesRunOn,
): void {
  const at = blocks.findIndex((block, index) => index >= startsAt && !block.running);
  const after = blocks[at];
  const before = blocks
    .slice(0, startsAt)
    .filter((block) => !block.running && block.pages.at(-1) === page - 1);
  const texts = before.slice(before.findLastIndex((block) => block.grid) + 1);
  const last = texts[lastOfText(texts.flatMap((block) => block.text ?? []))];
  const over = last?.text && after?.text && overPage(last.text, after.text, runsOn);
  if (!over || !last?.text || !after?.text) return;
  last.text = { ...last.text, text: over.text };
  last.first = over.first;
  if (over.rest === "") blocks.splice(at, 1);
  else after.text = { ...after.text, text: over.rest };
}

// A browser's PDF writes ⽐ for 比 (#5023); folded one character for one, so `first` holds.
const withIdeographs = (grid: TableGrid): TableGrid => ({
  ...grid,
  headings: grid.headings.map(foldRadicals),
  rows: grid.rows.map((row) => ({ ...row, cells: row.cells.map(foldRadicals) })),
});

const paragraphNode = (paragraph: PageParagraph | undefined): NodeJSON => ({
  type: paragraph?.heading ? "heading" : "paragraph",
  ...(paragraph?.heading && { attrs: { level: 2 } }),
  content: [{ type: "text", text: foldRadicals(paragraph?.text ?? "") }],
});

/** How much of each paragraph that runs over its page's end is on that page, by its Block's id. */
export const overPagesOf = (
  elements: readonly Y.XmlElement[],
  blocks: readonly DocumentBlock[],
): Record<string, number> =>
  Object.fromEntries(
    elements.flatMap((element, index) => {
      const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      const first = blocks[index]?.first;
      return typeof id === "string" && first !== undefined ? [[id, first]] : [];
    }),
  );
