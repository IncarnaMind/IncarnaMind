/**
 * What a Note made from a checked file counts as the file's check did (#4956), as the core reads it
 * (`answers/checks/rowResults`): a table row by the one result on its first cell, and a heading the
 * check judged.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { rowResultStands, rowSkipKey } from "../../../shared/rowResults";
import type { ShownClaim } from "./claimChecks";
import { claimOverlapping, claimsWithin } from "./claimLookup";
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

/** Whether the last check read the row and found nothing to check in it, as it reads now. */
export function rowLeftOut(row: ProseMirrorNode, skipped: ReadonlySet<string>): boolean {
  const id: unknown = firstCellOf(row)?.firstChild?.attrs[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && skipped.has(rowSkipKey(id, row.children.map(cellText)));
}

/** The places of a row's cells that its result covers: each with no mark of its own. */
export function cellsOfCheckedRow(
  row: ProseMirrorNode,
  pos: number,
  claims: readonly ShownClaim[],
  disjoint: boolean,
  skipped: ReadonlySet<string>,
): number[] {
  const first = firstCellOf(row);
  const cells: { cell: ProseMirrorNode; at: number; claim: ShownClaim | null }[] = [];
  row.forEach((cell, offset) => {
    const at = pos + 1 + offset;
    cells.push({ cell, at, claim: claimOverlapping(claims, disjoint, at, at + cell.nodeSize) });
  });
  const result = cells.find((each) => each.cell === first)?.claim;
  const covered =
    result?.check.judgedWith?.file !== undefined
      ? rowResultStands(result.shown)
      : rowLeftOut(row, skipped);
  return covered ? cells.filter((each) => each.claim === null).map((each) => each.at) : [];
}
