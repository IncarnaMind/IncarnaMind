/**
 * What a Note made from a checked file counts as the file's check did (#4956), as the core reads it
 * (`answers/checks/rowResults`): a table row by the one result on its first cell, and a heading the
 * check judged.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type ClaimChange, FOOTNOTE_NODE } from "../../../core/api";
import { type ChangeView, changeView } from "../../../shared/checkChange";
import { cellChange } from "../../../shared/rowChange";
import { isRowSkipKey, rowResultStands, rowSkipKey } from "../../../shared/rowResults";
import type { ShownClaim } from "./claimChecks";
import { claimOverlapping, claimsWithin } from "./claimLookup";
import type { KeptPlace } from "./keptMarks";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { saidOf } from "./saidWords";
import { cellText, saidCell } from "./workbookCells";

/** A result a file's check gave, that still stands. */
export const isStandingRowClaim = (claim: ShownClaim): boolean =>
  claim.check.judgedWith?.file !== undefined && rowResultStands(claim.shown);

export const holdsStandingResult = (
  node: ProseMirrorNode,
  pos: number,
  claims: readonly ShownClaim[],
  disjoint: boolean,
): boolean =>
  claimsWithin(claims, disjoint, pos, pos + node.nodeSize).some(
    (claim) =>
      isStandingRowClaim(claim) ||
      (claim.check.judgedWith?.file === undefined &&
        (rowResultStands(claim.shown) || claim.shown.state === "needs-recheck")),
  );

const firstCellOf = (row: ProseMirrorNode): ProseMirrorNode | undefined =>
  row.children.find((cell) => cellText(cell) !== "");

/** A table of one column, which a file's check reads as ordinary paragraphs, as the core does (`inTextBox`, #4967). */
export const isTextBox = (table: ProseMirrorNode): boolean =>
  table.children.every((row) => row.childCount === 1);

function rowNodeAt(
  doc: ProseMirrorNode,
  at: number,
): { row: ProseMirrorNode; cell: ProseMirrorNode; start: number } | null {
  const place = doc.resolve(Math.min(at, doc.content.size));
  if (place.parent.type.name === FOOTNOTE_NODE) return null;
  for (let depth = place.depth - 1; depth > 0; depth--) {
    if (place.node(depth).type.name === "tableRow") {
      if (isTextBox(place.node(depth - 1))) return null;
      return { row: place.node(depth), cell: place.node(depth + 1), start: place.start(depth) };
    }
  }
  return null;
}

/** The tables in a node's cells, each of which has rows of its own (#4978), and where each is. */
export function tablesIn(node: ProseMirrorNode, pos: number): [ProseMirrorNode, number][] {
  const found: [ProseMirrorNode, number][] = [];
  node.descendants((child, offset) => {
    if (child.type.name === "table") found.push([child, pos + 1 + offset]);
    return child.type.name !== "table" && !child.isTextblock;
  });
  return found;
}

/** The stretches of a cell that hold its own words, not those of a table in it. */
function ownStretches(cell: ProseMirrorNode, at: number): { from: number; to: number }[] {
  const stretches: { from: number; to: number }[] = [];
  let from = at;
  for (const [table, start] of tablesIn(cell, at)) {
    stretches.push({ from, to: start });
    from = start + table.nodeSize;
  }
  return [...stretches, { from, to: at + cell.nodeSize }];
}

export function claimInCell(
  cell: ProseMirrorNode,
  at: number,
  claims: readonly ShownClaim[],
  disjoint: boolean,
): ShownClaim | null {
  for (const { from, to } of ownStretches(cell, at)) {
    const claim = claimOverlapping(claims, disjoint, from, to);
    if (claim) return claim;
  }
  return null;
}

/** Without the empty cells it ends with, as many as its table is wide. */
const wordsOf = (row: ProseMirrorNode): string => {
  const cells = row.children.map(saidCell);
  return cells.slice(0, cells.findLastIndex((words) => words !== "") + 1).join(" | ");
};

/**
 * The filled cells of the table row a file's result at `at` stands for, which is on the row's first
 * one; null in any other cell and outside a table.
 */
export function checkedRowCells(
  doc: ProseMirrorNode,
  at: number,
  read = cellText,
): string[] | null {
  const found = rowNodeAt(doc, at);
  if (!found || firstCellOf(found.row) !== found.cell) return null;
  return found.row.children.map(read).filter((words) => words !== "");
}

/**
 * The table row the text at `at` is in, its filled cells as a card shows them: "Fuel | 4,215 | 3,900";
 * null outside a table and in a box.
 */
export function rowAt(editor: Pick<Editor, "state">, at: number): string | null {
  const found = rowNodeAt(editor.state.doc, at);
  const words = found?.row.children.map(saidCell).filter((each) => each !== "");
  return words?.join(" | ") ?? null;
}

/**
 * The whole row a file's check gave this result to, which stands on its first cell, its cells as an
 * agent is told them; null for any other.
 */
export function checkedRowWords(editor: Pick<Editor, "state">, claim: ShownClaim): string | null {
  if (claim.check.judgedWith?.file === undefined) return null;
  const found = rowNodeAt(editor.state.doc, claim.sentence.from);
  return found && firstCellOf(found.row) === found.cell ? wordsOf(found.row) : null;
}

export interface PlacedCell {
  pos: number;
  node: ProseMirrorNode;
  cell: string;
  change: ClaimChange;
}

/**
 * Where the change of a row's check is made, for a result that stands for a file's whole row: the
 * cell's place, its words and the change of them. Null for a result on its own sentence or cell,
 * "nowhere" where the words aren't one cell's.
 */
export function changeInRow(
  doc: ProseMirrorNode,
  { check, sentence }: Pick<ShownClaim, "check" | "sentence">,
  change: ClaimChange,
): PlacedCell | "nowhere" | null {
  if (check.judgedWith?.table === undefined) return null;
  const found = rowNodeAt(doc, sentence.from);
  if (!found || firstCellOf(found.row) !== found.cell) return null;
  const placed = cellChange(found.row.children.map(saidCell), change);
  const node = placed && found.row.child(placed.at);
  if (!placed || !node) return "nowhere";
  const before = found.row.children.slice(0, placed.at);
  const pos = found.start + before.reduce((size, each) => size + each.nodeSize, 0);
  return { pos, node, cell: placed.cell, change: placed.change };
}

/** How the card shows a change, in the cell it is made in where the result is a row's. */
export function changeOnCard(
  doc: ProseMirrorNode,
  claim: ShownClaim,
  change: ClaimChange,
): ChangeView | null {
  const inRow = changeInRow(doc, claim, change);
  if (inRow === "nowhere") return null;
  return inRow ? changeView(inRow.cell, inRow.change) : changeView(saidOf(claim), change);
}

/** Whether the last check read the row and found nothing to check in it, as it reads now. */
export function rowLeftOut(row: ProseMirrorNode, skipped: ReadonlySet<string>): boolean {
  const id: unknown = firstCellOf(row)?.firstChild?.attrs[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && skipped.has(rowSkipKey(id, row.children.map(cellText)));
}

/**
 * Where the rows stand that a file's own check left out. It asks once about rows that say the same,
 * their marked headings included, and until #5040 it kept its finding by the first of them. A table
 * whose cells span rows is taken row by row: such a cell moves the headings of those below it.
 */
export function rowsLeftOutIn(doc: ProseMirrorNode, skipped: ReadonlySet<string>): Set<number> {
  const leftOut = new Set<number>();
  if (![...skipped].some(isRowSkipKey)) return leftOut;
  const saying = new Map<string, { at: number[]; leftOut: boolean }>();
  for (const [table, start] of tablesIn(doc, -1)) {
    const cellsOf = (row: ProseMirrorNode) =>
      row.children.map((cell) => [cellText(cell), cell.attrs.colspan]);
    const isHead = (row: ProseMirrorNode) =>
      row.children.every((cell) => cell.type.name === "tableHeader");
    const spansRows = table.children.some((row) =>
      row.children.some((cell) => cell.attrs.rowspan > 1),
    );
    const heads = table.children.findIndex((row) => !isHead(row));
    const under = JSON.stringify(table.children.slice(0, Math.max(0, heads)).map(cellsOf));
    table.forEach((row, offset) => {
      const at = start + 1 + offset;
      const isLeftOut = rowLeftOut(row, skipped);
      if (isLeftOut) leftOut.add(at);
      if (spansRows) return;
      const asked = `${under}${JSON.stringify(cellsOf(row))}`;
      const same = saying.get(asked) ?? { at: [], leftOut: false };
      same.at.push(at);
      same.leftOut ||= isLeftOut;
      saying.set(asked, same);
    });
  }
  for (const same of saying.values()) if (same.leftOut) for (const at of same.at) leftOut.add(at);
  return leftOut;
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
    cells.push({ cell, at, claim: claimInCell(cell, at, claims, disjoint) });
  });
  const keptIn = (place: (typeof cells)[number] | undefined) =>
    place && kept.length > 0
      ? ownStretches(place.cell, place.at).flatMap(({ from, to }) =>
          kept.filter((mark) => mark.from < to && mark.to > from),
        )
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
