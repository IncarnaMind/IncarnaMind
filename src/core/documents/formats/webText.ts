/** The words of a saved web page's elements, as a browser shows them. */
import type { UnitTable } from "../../../shared/units";
import { cellTable, shiftedDigits } from "../tableCells";
import { type PageCell, type PageRow, pageRows, spanned } from "./pageTable";
import { elements, type XmlElement, type XmlNode } from "./xml";

export const nameOf = (element: XmlElement) => element.name.toLowerCase();

export const SPACES = /[ \t\n\r\f]+/g;

/** Whether an element's digits are set raised, or lowered; null for one that sets them on the line. */
export const raisedBy = (element: XmlElement): boolean | null =>
  nameOf(element) === "sup" ? true : nameOf(element) === "sub" ? false : null;

/** As a browser shows it: spaces collapsed, a line break at each `br`. */
export function inlineText(nodes: readonly XmlNode[]): string {
  const lines: string[] = [""];
  const walk = (list: readonly XmlNode[], raised: boolean | null) => {
    for (const node of list) {
      if (typeof node === "string")
        lines[lines.length - 1] += raised === null ? node : shiftedDigits(node, raised);
      else if (nameOf(node) === "br") lines.push("");
      else if (nameOf(node) !== "img") walk(node.children, raisedBy(node) ?? raised);
    }
  };
  walk(nodes, null);
  return lines
    .map((line) => line.replace(SPACES, " ").trim())
    .join("\n")
    .trim();
}

/** A table's rows that say something, each cell in its column. */
function tableRows(table: XmlElement): PageRow[] {
  const rows: PageCell[][] = [];
  const groups = new Set<number>();
  const walk = (element: XmlElement) => {
    for (const child of elements(element)) {
      const name = nameOf(child);
      if (name === "tr") {
        rows.push(
          elements(child)
            .filter((cell) => nameOf(cell) === "td" || nameOf(cell) === "th")
            .map((cell) => ({
              text: inlineText(cell.children).replace(/\s*\n\s*/g, " "),
              colspan: spanned(cell.attrs.colspan, "columns"),
              rowspan: spanned(cell.attrs.rowspan, "rows"),
            })),
        );
      } else if (name === "thead" || name === "tbody" || name === "tfoot") {
        groups.add(rows.length);
        walk(child);
        groups.add(rows.length);
      }
    }
  };
  walk(table);
  return pageRows(rows, groups).filter((row) => row.cells.some(Boolean));
}

/** Its rows on lines, their cells a tab apart, and as a table when it has a column of figures. */
export function tableText(table: XmlElement): { text: string; table: UnitTable | null } {
  const rows = tableRows(table);
  return {
    text: rows.map((row) => row.cells.join("\t")).join("\n"),
    table: cellTable(
      rows.map((row) => row.cells),
      { covered: rows.map((row) => row.covered) },
    ),
  };
}
