/**
 * What a Note made from a checked file counts as the file's check did (#4956), as the core reads it
 * (`answers/checks/rowResults`): a table row by the one result on its first cell, and a heading the
 * check judged.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE } from "../../../core/api";
import { rowResultStands, rowSkipKey } from "../../../shared/rowResults";
import type { ShownClaim } from "./claimChecks";
import { claimOverlapping, claimsWithin } from "./claimLookup";
import type { KeptPlace } from "./keptMarks";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { cellText } from "./workbookCells";

/** A result a file's check gave, that still stands. */
export const isStandingRowClaim = (claim: ShownClaim): boolean =>
  claim.check.judgedWith?.file !== undefined && rowResultStands(claim.shown);

export const holdsStandingResult = (
  node: ProseMirrorNode,
  pos: number,
  claims: readonly ShownClaim[],
  disjoint: boolean,
): boolean => claimsWithin(claims, disjoint, pos, pos + node.nodeSize).some(isStandingRowClaim);

const firstCellOf = (row: ProseMirrorNode): ProseMirrorNode | undefined =>
  row.children.find((cell) => cellText(cell) !== "");

/** A table of one column, which a file's check reads as ordinary paragraphs, as the core does (`inTextBox`, #4967). */
export const isTextBox = (table: ProseMirrorNode): boolean =>
  table.children.every((row) => row.childCount === 1);

function rowNodeAt(
  doc: ProseMirrorNode,
  at: number,
): { row: ProseMirrorNode; cell: ProseMirrorNode } | null {
  const place = doc.resolve(Math.min(at, doc.content.size));
  if (place.parent.type.name === FOOTNOTE_NODE) return null;
  for (let depth = place.depth - 1; depth > 0; depth--) {
    if (place.node(depth).type.name === "tableRow") {
      if (isTextBox(place.node(depth - 1))) return null;
      return { row: place.node(depth), cell: place.node(depth + 1) };
    }
  }
  return null;
}

/** Without the empty cells it ends with, as many as its table is wide. */
const wordsOf = (row: ProseMirrorNode): string => {
  const cells = row.children.map(cellText);
  return cells.slice(0, cells.findLastIndex((words) => words !== "") + 1).join(" | ");
};

/**
 * The filled cells of the table row a file's result at `at` stands for, which is on the row's first
 * one; null in any other cell and outside a table.
 */
export function checkedRowCells(doc: ProseMirrorNode, at: number): string[] | null {
  const found = rowNodeAt(doc, at);
  if (!found || firstCellOf(found.row) !== found.cell) return null;
  return found.row.children.map(cellText).filter((words) => words !== "");
}

/**
 * The table row the text at `at` is in, its cells as the agent is told them: "Fuel | 4,215 | 3,900";
 * null outside a table and in a box.
 */
export function rowAt(editor: Pick<Editor, "state">, at: number): string | null {
  const found = rowNodeAt(editor.state.doc, at);
  return found && wordsOf(found.row);
}

/** The whole row a file's check gave this result to, which stands on its first cell; null for any other. */
export function checkedRowWords(editor: Pick<Editor, "state">, claim: ShownClaim): string | null {
  if (claim.check.judgedWith?.file === undefined) return null;
  const found = rowNodeAt(editor.state.doc, claim.sentence.from);
  return found && firstCellOf(found.row) === found.cell ? wordsOf(found.row) : null;
}

/** Whether the last check read the row and found nothing to check in it, as it reads now. */
export function rowLeftOut(row: ProseMirrorNode, skipped: ReadonlySet<string>): boolean {
  const id: unknown = firstCellOf(row)?.firstChild?.attrs[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && skipped.has(rowSkipKey(id, row.children.map(cellText)));
}

/** The places of a row's cells that its result covers: each with no mark of its own. */
export function cellsOfCheckedRow(
  row: ProseMirrorNode,
  pos: number,
  { claims, kept = [] }: { claims: readonly ShownClaim[]; kept?: readonly KeptPlace[] },
  disjoint: boolean,
  skipped: ReadonlySet<string>,
): number[] {
  const first = firstCellOf(row);
  const cells: { cell: ProseMirrorNode; at: number; claim: ShownClaim | null }[] = [];
  row.forEach((cell, offset) => {
    const at = pos + 1 + offset;
    cells.push({ cell, at, claim: claimOverlapping(claims, disjoint, at, at + cell.nodeSize) });
  });
  const keptIn = (place: (typeof cells)[number] | undefined) =>
    place
      ? kept.filter((mark) => mark.from < place.at + place.cell.nodeSize && mark.to > place.at)
      : [];
  const head = cells.find((each) => each.cell === first);
  const covered =
    head?.claim?.check.judgedWith?.file !== undefined
      ? rowResultStands(head.claim.shown)
      : keptIn(head).some((mark) => mark.standsForRow) || rowLeftOut(row, skipped);
  return covered
    ? cells
        .filter((each) => each.claim === null && keptIn(each).length === 0)
        .map((each) => each.at)
    : [];
}
