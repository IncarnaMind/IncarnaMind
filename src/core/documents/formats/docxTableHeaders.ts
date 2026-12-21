import { cellTable, headingRowsOf } from "../tableCells";
import { textIn } from "./docx";
import { child, onOff, walk, type XmlElement } from "./xml";

export interface PlacedTableCell {
  cell: XmlElement;
  column: number;
  span: number;
  merge: "restart" | "continue" | null;
}

const FIRST_ROW_BIT = 0x20;

function firstRowDisabled(tbl: XmlElement): boolean {
  const tblPr = child(tbl, "w:tblPr");
  const tblLook = tblPr && child(tblPr, "w:tblLook");
  if (!tblLook) return false;
  const attr = tblLook.attrs["w:firstRow"];
  if (attr !== undefined) return ["false", "0", "off"].includes(attr);
  const val = tblLook.attrs["w:val"];
  if (val === undefined) return false;
  return ((Number.parseInt(val, 16) || 0) & FIRST_ROW_BIT) === 0;
}

function cellPlainText(cell: XmlElement): string {
  const lines: string[] = [];
  for (const element of walk(
    cell,
    (each) => each.name !== "w:p" && each.name !== "w:tbl" && each.name !== "mc:Fallback",
  )) {
    if (element.name === "w:p") {
      const text = textIn(element).trim();
      if (text) lines.push(text);
    }
  }
  return lines.join(" ").replace(/\s+/gu, " ").trim();
}

function sameHeaderRow(
  textsA: readonly string[],
  coveredA: readonly boolean[],
  textsB: readonly string[],
  coveredB: readonly boolean[],
): boolean {
  if (textsA.length !== textsB.length) return false;
  for (let i = 0; i < textsA.length; i++) {
    if (textsA[i] !== textsB[i] || coveredA[i] !== coveredB[i]) return false;
  }
  return true;
}

/**
 * Which rows of a Word table are heading rows: Word's own `w:tblHeader` rows when the table
 * marks any; otherwise, unless `w:tblLook` explicitly turns `firstRow` off, the leading heading
 * rows `cellTable`/`headingRowsOf` finds for a table with figure columns; plus any verbatim
 * repeat of the leading heading row(s) later in the table (as across pages).
 */
export function tableHeaderRows(
  tbl: XmlElement,
  rows: readonly { element: XmlElement }[],
  placed: readonly (readonly PlacedTableCell[])[],
  width: number,
  rowSpanOf: (at: PlacedTableCell, r: number) => number,
  spanOf: (at: PlacedTableCell) => number,
  mergedInto: ReadonlyMap<PlacedTableCell, PlacedTableCell>,
): boolean[] {
  const explicit = rows.map((row) => {
    const trPr = child(row.element, "w:trPr");
    return onOff(trPr && child(trPr, "w:tblHeader")) === true;
  });
  const gridTexts = rows.map(() => new Array<string>(width).fill(""));
  const gridCovered = rows.map(() => new Array<boolean>(width).fill(false));
  placed.forEach((row, r) => {
    for (const at of row) {
      if (at.merge === "continue" && mergedInto.has(at)) continue;
      const text = cellPlainText(at.cell);
      const rowspan = rowSpanOf(at, r);
      const colspan = spanOf(at);
      for (let down = 0; down < rowspan; down++) {
        const texts = gridTexts[r + down];
        const covered = gridCovered[r + down];
        if (!texts || !covered) continue;
        for (let across = 0; across < colspan; across++) {
          const col = at.column + across;
          if (col >= width) continue;
          texts[col] = down === 0 && across === 0 ? text : "";
          covered[col] = across > 0;
        }
      }
    }
  });

  const headers = [...explicit];
  if (!explicit.some(Boolean) && !firstRowDisabled(tbl) && width >= 2) {
    if (cellTable(gridTexts, { covered: gridCovered }) !== null) {
      const count = headingRowsOf(gridTexts, { covered: gridCovered });
      for (let r = 0; r < count; r++) headers[r] = true;
    }
  }

  let leading = 0;
  while (leading < headers.length && headers[leading]) leading++;
  if (leading > 0 && gridTexts.slice(0, leading).some((row) => row.some((text) => text !== ""))) {
    for (let r = leading; r + leading <= rows.length; ) {
      let matches = true;
      for (let k = 0; k < leading; k++) {
        const headTexts = gridTexts[k];
        const headCovered = gridCovered[k];
        const rowTexts = gridTexts[r + k];
        const rowCovered = gridCovered[r + k];
        if (
          headers[r + k] ||
          !headTexts ||
          !headCovered ||
          !rowTexts ||
          !rowCovered ||
          !sameHeaderRow(headTexts, headCovered, rowTexts, rowCovered)
        ) {
          matches = false;
          break;
        }
      }
      if (matches) {
        for (let k = 0; k < leading; k++) headers[r + k] = true;
        r += leading;
      } else {
        r++;
      }
    }
  }
  return headers;
}
