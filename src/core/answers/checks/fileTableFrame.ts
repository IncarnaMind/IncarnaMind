import * as Y from "yjs";
import { gridOfTable } from "../../../shared/charts";
import { perBlockText } from "../../../shared/memo";
import { targetHash } from "../../../shared/proposals";
import { isWorkbookSectionRow } from "../../../shared/workbookTable";
import { type JudgedWith, WORD_CHANGE_ID } from "../../api";
import { cellTable, isDatum } from "../../documents/tableCells";
import { leftOut } from "../../leftOut";
import { nodeOf } from "../blocks";
import {
  clipLabel,
  type SectionsRead,
  type SentenceContext,
  sentenceContext,
  type TableLayouts,
} from "./figureOccurrences";
import { mayHead, spanOf, tableGridHeadings, UNPROVEN_HEADINGS_ATTRIBUTE } from "./verifyTableGrid";
import { type TableCache, tableRowFrame } from "./verifyTables";

const MAX_FIRST_ROWS = 3;
const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;

/** What a table's rows are read with beside their claims. */
interface TableRead {
  /** The column headings, found by the cells, of a table whose file marks no heading row. */
  headings: string;
  /** The first row, where it may name the columns or be a row like the others (#3318). */
  firstRow: string;
  /** Each row whole, where its claim leaves out what places its values. */
  rowLines: readonly (string | null)[];
  /** `rowLines`, and any row with a blank cell under a `firstRow`, whose words aren't asked with it. */
  shownLines: readonly (string | null)[];
}

/**
 * A row's claim is said with marked headings only, and few Word files mark a heading row; it also
 * passes over blank cells, and a cell merged down from the rows above.
 */
const tableRead = perBlockText((table: Y.XmlElement): TableRead => {
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const { headings: marked, cellColumns } = tableGridHeadings(rows);
  const grid = gridOfTable(nodeOf(table), WORD_CHANGE_ID).map((row) =>
    row.map((cell) => cell?.text ?? ""),
  );
  const own: string[][] = [];
  const covered: boolean[][] = [];
  const fromAbove: boolean[] = [];
  for (const [at, row] of rows.entries()) {
    const words = grid[at] ?? [];
    const texts = words.map(() => "");
    const across = words.map(() => false);
    const cells = row.toArray().filter((each) => each instanceof Y.XmlElement);
    for (const [index, column] of (cellColumns.get(row) ?? []).entries()) {
      const cell = cells[index];
      texts[column] = words[column] ?? "";
      if (cell instanceof Y.XmlElement)
        across.fill(true, column + 1, column + spanOf(cell, "colspan"));
    }
    own.push(texts);
    covered.push(across);
    fromAbove.push(words.some((word, column) => word && !texts[column] && !across[column]));
  }
  const isMarked = marked.some(Boolean);
  const foundTable = isMarked ? null : cellTable(own, { covered });
  const headings = foundTable?.headings ?? [];
  const found = headings.some(Boolean);
  const maybe = mayHead(rows);
  const markedRows = rows.findIndex(
    (row, at) =>
      !(at === 0 && maybe) &&
      !row
        .toArray()
        .every((each) => each instanceof Y.XmlElement && each.nodeName === "tableHeader"),
  );
  const consumed = isMarked
    ? markedRows < 0
      ? rows.length
      : markedRows
    : foundTable
      ? rows.length - foundTable.rows.length
      : 0;
  const firstDatum = grid.findIndex((row) => row.some(isDatum));
  let leading = firstDatum > 0 ? Math.min(firstDatum, MAX_FIRST_ROWS) : 0;
  const sectionAt = grid.slice(0, leading).findIndex((row) => isWorkbookSectionRow(row));
  if (sectionAt >= 0) leading = sectionAt;
  const baseFirstRow =
    leading > consumed && leading > 1
      ? grid
          .slice(0, leading)
          .filter((row) => row.some(Boolean))
          .map(line)
      : maybe
        ? [line(marked)]
        : !isMarked && !found && rows.length > 1 && (grid[0]?.some(Boolean) ?? false)
          ? [line(grid[0] ?? [])]
          : headings[0]
            ? [line(headings)]
            : [];
  const unprovenAttr = table.getAttribute(UNPROVEN_HEADINGS_ATTRIBUTE);
  const unprovenLines =
    typeof unprovenAttr === "string" && unprovenAttr
      ? unprovenAttr.split("\n").filter(Boolean)
      : [];
  const fallback =
    baseFirstRow.length > 0
      ? baseFirstRow
      : isMarked
        ? [line(marked)]
        : found
          ? [line(headings)]
          : [];
  const firstRow = (
    unprovenLines.length > 0
      ? [...unprovenLines, ...fallback].slice(0, MAX_FIRST_ROWS)
      : baseFirstRow
  ).join("\n");
  const rowLines = (blankPlaced: boolean) =>
    grid.map((words, at) =>
      fromAbove[at] || (blankPlaced && words.includes("")) ? line(words) : null,
    );
  return {
    headings: found ? line(headings) : "",
    firstRow,
    rowLines: rowLines(found),
    shownLines: rowLines(found || firstRow !== ""),
  };
});

/** What a table row of a file is read with beside its claim, as the check gives it. */
function fileTableFrame(
  element: Y.XmlElement,
  tableCache?: TableCache,
): { table?: string; headers?: string; firstRow?: string; rowLine?: string } {
  const found = tableRowFrame(element, tableCache);
  if (!found) return {};
  const { table, rowIndex, captionBlock, caption, section } = found;
  const shownCaption =
    captionBlock && captionBlock.nodeName !== "heading" && !leftOut(captionBlock) ? caption : "";
  const label = clipLabel([shownCaption, section].filter(Boolean).join(" › "));
  const { headings, firstRow, shownLines } = tableRead(table);
  const rowLine = shownLines[rowIndex];
  return {
    ...(label && { table: label }),
    ...(firstRow ? { firstRow } : headings && { headers: headings }),
    ...(rowLine && { rowLine }),
  };
}

/**
 * The fingerprint of what a table row of a file was given beside its claim and place (`standsOn`),
 * which its result keeps (`JudgedWithKind`).
 */
export function rowGivenWith(element: Y.XmlElement, tableCache?: TableCache): JudgedWith {
  const found = tableRowFrame(element, tableCache);
  if (!found) return {};
  const { headings, firstRow, rowLines, shownLines } = tableRead(found.table);
  const given = [headings, rowLines[found.rowIndex] ?? ""];
  return {
    table: targetHash(JSON.stringify(given).normalize("NFC")),
    ...(firstRow && {
      firstRow: targetHash(
        JSON.stringify([firstRow, shownLines[found.rowIndex] ?? ""]).normalize("NFC"),
      ),
    }),
  };
}

/** `sentenceContext` for a line of a Word file, a PDF or a deck. */
export function fileLineContext(
  element: Y.XmlElement,
  layouts: TableLayouts,
  title: string,
  read: SectionsRead,
  tableCache: TableCache,
): SentenceContext {
  const { frame } = sentenceContext(element, layouts, false, title, read);
  const all = { ...frame, ...fileTableFrame(element, tableCache) };
  return Object.keys(all).length > 0 ? { frame: all } : {};
}
