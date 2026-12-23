/**
 * Which cells of a Note's table a result of their whole row covers (#4956). A Note checks a table
 * cell by cell, a file's check row by row: in a Note made from a checked Word file, a row's result
 * stands on its first cell, and its other cells ask for no check of their own until the row
 * changes.
 */
import * as Y from "yjs";
import type { ClaimCheckShown } from "../../../shared/claimChecks";
import {
  isLabelAlone,
  isRowSkipKey,
  rowResultStands,
  rowSkipKey,
} from "../../../shared/rowResults";
import { verificationOf } from "../../../shared/verification";
import { isWorkbookSectionRow } from "../../../shared/workbookTable";
import { BLOCK_ID_ATTRIBUTE, type ClaimCheckAttributes } from "../../api";
import { checkedSentences, markedSentences, rowCellsOf } from "./sentences";
import { inTextBox } from "./textBox";
import { cellAround } from "./workbookCellTree";

type RowResult = ReturnType<typeof checkedSentences>[number];

function rowOf(element: Y.XmlElement): Y.XmlElement | null {
  if (inTextBox(element)) return null;
  const row = cellAround(element)?.parent;
  return row instanceof Y.XmlElement && row.nodeName === "tableRow" ? row : null;
}

/** The first cell of a row with words in it, which a row's check marks. */
function firstCellOf(row: Y.XmlElement) {
  const cells = rowCellsOf(row).map((each) => each.text);
  const first = row.toArray()[cells.findIndex((text) => text !== "")];
  return first instanceof Y.XmlElement ? { cell: first, cells } : null;
}

/** The key the row of this paragraph is left out whole by; null for one in no table. */
export function rowKeyOf(element: Y.XmlElement): string | null {
  const row = rowOf(element);
  const first = row && firstCellOf(row);
  const block = first?.cell.get(0);
  const id = block instanceof Y.XmlElement ? block.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
  return typeof id === "string" ? rowSkipKey(id, first?.cells ?? []) : null;
}

/** The keys of every row whose line has this key: a check asks about the same words once. */
export const rowKeysSaying = (
  lines: readonly { element: Y.XmlElement; key: string }[],
  key: string,
): string[] =>
  lines.flatMap((line) => {
    const row = line.key === key ? rowKeyOf(line.element) : null;
    return row === null ? [] : [row];
  });

/** Whether the paragraph's row only names the rows or columns around it, so that no check reads it. */
export function inNamingRow(element: Y.XmlElement): boolean {
  const row = rowOf(element);
  const first = row?.get(0);
  if (!row || !(first instanceof Y.XmlElement)) return false;
  const cells = rowCellsOf(row).map((each) => each.text);
  return first.nodeName === "tableHeader" || isWorkbookSectionRow(cells) || isLabelAlone(cells);
}

/**
 * Whether a paragraph with no mark of its own is in a row a result covers: one its first cell
 * holds that `stands`, or the check's finding that the row has nothing to check. Never in a file's
 * own check, whose rows its lines already read whole.
 */
export function rowCovered(
  blocks: Y.XmlFragment,
  skipped: ReadonlySet<string>,
  stands: (result: RowResult) => boolean,
): (element: Y.XmlElement) => boolean {
  if (blocks.doc && verificationOf(blocks.doc)) return () => false;
  const byRow = new Map<Y.XmlElement, RowResult>();
  if (markedSentences(blocks).some(({ check }) => check.judgedWith?.file !== undefined)) {
    for (const result of checkedSentences(blocks)) {
      const row = result.check.judgedWith?.file === undefined ? null : rowOf(result.element);
      if (row && firstCellOf(row)?.cell === cellAround(result.element)) byRow.set(row, result);
    }
  }
  const leavesRowsOut = [...skipped].some(isRowSkipKey);
  if (byRow.size === 0 && !leavesRowsOut) return () => false;
  const read = new Map<Y.XmlElement, boolean>();
  return (element) => {
    const row = rowOf(element);
    if (!row) return false;
    const known = read.get(row);
    if (known !== undefined) return known;
    const result = byRow.get(row);
    const covered = result ? stands(result) : leavesRowsOut && skipped.has(rowKeyOf(element) ?? "");
    read.set(row, covered);
    return covered;
  };
}

/** As `rowCovered`, each row's result by how it shows to `reading`. */
export const rowCoveredFor = (
  blocks: Y.XmlFragment,
  skipped: ReadonlySet<string>,
  reading: { ofMarked(row: RowResult, check: ClaimCheckAttributes): ClaimCheckShown },
) => rowCovered(blocks, skipped, (row) => rowResultStands(reading.ofMarked(row, row.check)));
