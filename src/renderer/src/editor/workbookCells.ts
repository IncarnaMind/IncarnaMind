/**
 * A verified workbook Note's table cells as the shared workbook rules read them (#3920): each
 * cell's first paragraph, as the core's check reads it.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { readCalculatedFigureEvidence } from "../../../shared/calculatedFigures";
import { readProposalAttribute } from "../../../shared/proposals";
import { INLINE_NODE } from "../../../shared/sentences";
import type { WorkbookCheck } from "../../../shared/verification";
import { onlyLabelsItsRow, type WorkbookRowCell } from "../../../shared/workbookTable";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";

/** Words or a node a change adds: not the Mind's until it is accepted. */
export const proposed = (node: ProseMirrorNode) =>
  readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "insert" ||
  node.marks.some((mark) => mark.type.name === PROPOSAL_INSERT_MARK);

/** A cell paragraph's projected text matching core `wordsOf` (Citations omitted, calculated figures expanded). */
export function cellRawWords(paragraph: ProseMirrorNode): string {
  let out = "";
  paragraph.forEach((child) => {
    if (proposed(child)) return;
    if (child.isText) out += child.text ?? "";
    else if (child.type.name === CITATION_NODE) return;
    else if (child.type.name === "hardBreak") out += "\n";
    else if (child.type.name === CALCULATED_FIGURE_NODE) {
      out += readCalculatedFigureEvidence(child.attrs)?.figure.shown ?? INLINE_NODE;
    } else {
      out += INLINE_NODE;
    }
  });
  return out;
}

export const cellWords = (paragraph: ProseMirrorNode): string => cellRawWords(paragraph).trim();

/** One cell of a row, with its first paragraph's Block id. */
export interface RowCell extends WorkbookRowCell {
  blockId: unknown;
}

/** A table row's cells; a formula's value is left out when the workbook doesn't say which are typed. */
export function workbookRowCells(
  row: ProseMirrorNode,
  typedIds: ReadonlySet<string> | null,
  formulaIds: ReadonlySet<string> | null,
): RowCell[] {
  const cells: RowCell[] = [];
  row.forEach((cell) => {
    const para = cell.firstChild;
    const blockId = para?.attrs[BLOCK_ID_ATTRIBUTE];
    const isFormula = typeof blockId === "string" && formulaIds?.has(blockId) === true;
    const isTyped = typeof blockId === "string" && typedIds?.has(blockId) === true;
    const left = typedIds === null && isFormula;
    cells.push({ blockId, text: para && !left ? cellWords(para) : "", isFormula, isTyped });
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
  const cells = workbookRowCells($pos.node(depth - 1), typedIds, formulaIds);
  const column = $pos.index(depth - 1);
  return (sentence) => onlyLabelsItsRow(cells, column, sentence.trim());
}
