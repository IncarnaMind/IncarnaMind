/**
 * A verified workbook Note's table cells as the shared workbook rules read them (#3920), through
 * the reader the core's check uses (`workbookCellLines`, #4021).
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { CITATION_NODE, PROPOSAL_ATTRIBUTE, PROPOSAL_INSERT_MARK } from "../../../core/api";
import { atomPiece } from "../../../shared/inlineText";
import { readProposalAttribute } from "../../../shared/proposals";
import { INLINE_NODE } from "../../../shared/sentences";
import type { Verification, WorkbookCheck } from "../../../shared/verification";
import { changeOf } from "../../../shared/wordChanges";
import {
  type CellTree,
  workbookCellBlockId,
  workbookCellLines,
} from "../../../shared/workbookCell";
import {
  onlyLabelsItsRow,
  type WorkbookCellInput,
  type WorkbookRowCell,
  type WorkbookRowInput,
  type WorkbookTableInput,
  workbookCellRowNumber,
} from "../../../shared/workbookTable";
import type { ChangedTextBlock } from "./changedBlocks";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { saidRun } from "./saidWords";

/** Words or a node a change adds: not the Mind's until it is accepted. */
const proposed = (node: ProseMirrorNode) =>
  readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "insert" ||
  node.marks.some((mark) => mark.type.name === PROPOSAL_INSERT_MARK);

/** Words or a node that aren't the Mind's: added by a change that waits, or removed in a Word file (#4978). */
const notRead = (node: ProseMirrorNode) => {
  const change = changeOf(node);
  return change === "removed" || (change === "waiting" && proposed(node));
};

/** A cell paragraph's projected text matching core `wordsOf` (Citations omitted, calculated figures expanded). */
export function cellRawWords(
  paragraph: ProseMirrorNode,
  read = (run: ProseMirrorNode) => run.text ?? "",
): string {
  let out = "";
  paragraph.forEach((child) => {
    if (notRead(child)) return;
    if (child.isText) out += read(child);
    else if (child.type.name === CITATION_NODE) return;
    else if (child.type.name === "hardBreak") out += "\n";
    else out += atomPiece(child.type.name, child.attrs, { from: 0, to: 1 }).shown ?? INLINE_NODE;
  });
  return out;
}

export const cellWords = (paragraph: ProseMirrorNode): string => cellRawWords(paragraph).trim();

/** The editor's document as a workbook's cells are read from it (#4021). */
const cellTree: CellTree<ProseMirrorNode> = {
  children: (node) => node.content.content,
  name: (node) => node.type.name,
  attribute: (node, name) => node.attrs[name],
  words: (paragraph) => cellRawWords(paragraph),
  holed: (node) =>
    node.children.some(
      (child) =>
        !child.isText &&
        !notRead(child) &&
        atomPiece(child.type.name, child.attrs, { from: 0, to: 1 }).hole === true,
    ),
};

/** Every line of a table cell, as the check reads it (#4021). */
export const cellText = (cell: ProseMirrorNode): string => workbookCellLines(cell, cellTree).text;

const saidTree: CellTree<ProseMirrorNode> = {
  ...cellTree,
  words: (paragraph) => cellRawWords(paragraph, saidRun),
};

/** `cellText` as the page shows it, its raised digits raised (#5037). */
export const saidCell = (cell: ProseMirrorNode): string => workbookCellLines(cell, saidTree).text;

/** One cell of a row, with the Block id the workbook's record knows it by. */
export interface RowCell extends WorkbookRowCell {
  blockId: string;
}

/**
 * A table row's cells; a formula's value is left out when the workbook doesn't say which are typed.
 * `addresses` is the workbook's cells by Block id.
 */
export function workbookRowCells(
  row: ProseMirrorNode,
  typedIds: ReadonlySet<string> | null,
  formulaIds: ReadonlySet<string> | null,
  addresses?: Readonly<Record<string, string>>,
): RowCell[] {
  const cells: RowCell[] = [];
  row.forEach((cell) => {
    const blockId = workbookCellBlockId(cell, cellTree, addresses);
    const isFormula = formulaIds?.has(blockId) === true;
    const isTyped = typedIds?.has(blockId) === true;
    const lines = typedIds === null && isFormula ? null : workbookCellLines(cell, cellTree);
    cells.push({ blockId, text: lines?.text ?? "", head: lines?.head, isFormula, isTyped });
  });
  return cells;
}

const idSets = new WeakMap<readonly string[], ReadonlySet<string>>();

const idSetOf = (ids: readonly string[]): ReadonlySet<string> => {
  const known = idSets.get(ids);
  if (known) return known;
  const made = new Set(ids);
  idSets.set(ids, made);
  return made;
};

/**
 * For the paragraph at `pos`, when it may label its row of a per-cell workbook's table, whether a
 * sentence of it only labels the row (`onlyLabelsItsRow`), as the core reads it; null for any
 * other paragraph.
 */
export function rowLabelAt(
  doc: ProseMirrorNode,
  pos: number,
  workbook: WorkbookCheck | null,
): ((sentence: string) => boolean) | null {
  if (!workbook?.typedBlocks || workbook.cells === undefined) return null;
  const $pos = doc.resolve(pos);
  const depth = $pos.depth - 1;
  if (depth < 2 || $pos.node(depth).type.name !== "tableCell" || $pos.index(depth) !== 0)
    return null;
  const typedIds = idSetOf(workbook.typedBlocks);
  const formulaIds = idSetOf(workbook.formulaBlocks);
  const blockId = $pos.parent.attrs[BLOCK_ID_ATTRIBUTE];
  if (typeof blockId === "string" && (typedIds.has(blockId) || formulaIds.has(blockId)))
    return null;
  const cells = workbookRowCells($pos.node(depth - 1), typedIds, formulaIds, workbook.cells);
  const column = $pos.index(depth - 1);
  return (sentence) => onlyLabelsItsRow(cells, column, sentence.trim());
}

/**
 * `changed` with the first paragraph of every other cell in each changed cell's row, in document
 * order, for a workbook checked cell by cell: whether a cell only labels its row reads the whole row
 * (`rowLabelAt`), so an edit elsewhere in the row can make a label's old mark one again, or take it
 * away (#3506).
 */
export function withRowsOfChanged(
  doc: ProseMirrorNode,
  changed: readonly ChangedTextBlock[],
  workbook: WorkbookCheck | null,
): readonly ChangedTextBlock[] {
  if (!workbook?.typedBlocks || workbook.cells === undefined) return changed;
  const rows = new Map<number, ProseMirrorNode>();
  for (const { afterFrom } of changed) {
    const $pos = doc.resolve(afterFrom + 1);
    const depth = $pos.depth - 2;
    if (depth >= 1 && $pos.node(depth).type.name === "tableRow")
      rows.set($pos.start(depth), $pos.node(depth));
  }
  if (rows.size === 0) return changed;
  const known = new Set(changed.map((each) => each.afterFrom));
  const others: { afterFrom: number; block: ProseMirrorNode }[] = [];
  for (const [start, row] of rows)
    row.forEach((cell, offset) => {
      const block = cell.firstChild;
      const afterFrom = start + offset + 1;
      if (block?.isTextblock && !known.has(afterFrom)) others.push({ afterFrom, block });
    });
  others.sort((a, b) => a.afterFrom - b.afterFrom);
  const all: ChangedTextBlock[] = [];
  let at = 0;
  let shift = 0;
  for (const { afterFrom, block } of others) {
    for (let next = changed[at]; next && next.afterFrom < afterFrom; next = changed[++at]) {
      all.push(next);
      shift = next.afterTo - next.beforeTo;
    }
    const afterTo = afterFrom + block.nodeSize;
    all.push({
      beforeFrom: afterFrom - shift,
      beforeTo: afterTo - shift,
      afterFrom,
      afterTo,
      block,
    });
  }
  all.push(...changed.slice(at));
  return all;
}

/** Extracts every table in `doc` into `WorkbookTableInput[]` for per-cell skip resolution (#3920). */
export function workbookTablesFromDoc(
  doc: ProseMirrorNode,
  verification: Verification | null,
  workbook: WorkbookCheck,
): WorkbookTableInput[] {
  const formulaIds = new Set(workbook.formulaBlocks);
  const typedIds = workbook.typedBlocks ? new Set(workbook.typedBlocks) : null;
  const cellsMap = workbook.cells;
  const tables: WorkbookTableInput[] = [];
  let previousNonTable = "";
  doc.forEach((child) => {
    if (notRead(child)) return;
    if (child.type.name !== "table") {
      previousNonTable = child.isTextblock ? cellWords(child) : "";
      return;
    }
    const caption = previousNonTable;
    previousNonTable = "";
    const firstRow = child.firstChild;
    const headed = firstRow?.firstChild?.type.name === "tableHeader";
    const headings: string[] = [];
    if (headed && firstRow) {
      firstRow.forEach((headerCell) => {
        headings.push(cellText(headerCell));
      });
    }
    const rows: WorkbookRowInput[] = [];
    child.forEach((rowNode) => {
      if (rowNode.type.name !== "tableRow") return;
      let isHeader = false;
      let sheetPage: number | null = null;
      let excelRow: number | null = null;
      const cells: WorkbookCellInput[] = [];
      rowNode.forEach((cellNode) => {
        if (cellNode.type.name === "tableHeader") isHeader = true;
        const lines = workbookCellLines(cellNode, cellTree, cellsMap);
        const { blockId } = lines;
        if (blockId !== "") {
          if (sheetPage === null && verification) {
            const page = verification.pages[blockId];
            if (page !== undefined) sheetPage = page;
          }
          if (excelRow === null && cellsMap) {
            const ref = cellsMap[blockId];
            if (ref) excelRow = workbookCellRowNumber(ref);
          }
        }
        const isFormula = blockId !== "" && formulaIds.has(blockId);
        const isTyped = blockId !== "" && typedIds?.has(blockId) === true;
        const cellRef = blockId !== "" ? cellsMap?.[blockId] : undefined;
        cells.push({
          blockId,
          text: lines.text,
          ...(lines.head !== undefined && { head: lines.head }),
          isFormula,
          isTyped,
          ...(cellRef && { cellRef }),
          sentences: !isHeader && blockId !== "" ? lines.sentences() : [],
        });
      });
      rows.push({ excelRow, sheetPage, isHeader, cells });
    });
    tables.push({ caption, headings, rows });
  });
  return tables;
}
