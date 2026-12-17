/**
 * Block-level rollback of staged Proposals (#4392): removes AI text (marked with `GENERATED_MARK`
 * or created in the staging Yjs clock range) and drops empty/AI-only containers even when
 * recreated under the User's client by Enter, paste, or join, while preserving User edits.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import {
  collectStagedOrAiSpans,
  diffStateVectors,
  isStagedItem,
  pruneStagedText,
  resolveProposalText,
  type StagedClockRanges,
} from "./proposalRollbackText";

export { diffStateVectors, isStagedItem, resolveProposalText, type StagedClockRanges };

const LIST_ITEMS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

const CONTAINER_ELEMENTS: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "listItem",
  "taskItem",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "hardBreak",
]);

function hasUserContent(node: Y.XmlElement | Y.XmlText, ranges: StagedClockRanges): boolean {
  if (node instanceof Y.XmlText) {
    let removed = 0;
    for (const span of collectStagedOrAiSpans(node, ranges)) removed += span.length;
    return node.length > removed;
  }
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      if (hasUserContent(child, ranges)) return true;
    }
  }
  return !CONTAINER_ELEMENTS.has(node.nodeName) && !isStagedItem(node._item, ranges);
}

function pruneStagedRow(
  row: Y.XmlElement,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  narrowed: Set<Y.XmlElement>,
  items: Set<Y.XmlElement>,
): boolean {
  if (!hasUserContent(row, ranges)) return false;
  row.removeAttribute(PROPOSAL_ATTRIBUTE);
  for (const cell of row.toArray()) {
    if (!(cell instanceof Y.XmlElement)) continue;
    cell.removeAttribute(PROPOSAL_ATTRIBUTE);
    const cellChildren = cell.toArray();
    for (let c = cellChildren.length - 1; c >= 0; c--) {
      const part = cellChildren[c];
      if (part instanceof Y.XmlElement) {
        if (!pruneStagedElement(part, ranges, wanted, readRef, narrowed, items)) {
          cell.delete(c, 1);
        }
      } else if (part instanceof Y.XmlText) {
        const res = pruneStagedText(part, ranges, wanted, readRef);
        if (!res.kept) cell.delete(c, 1);
      }
    }
    keepCell(cell);
  }
  return true;
}

/** Keeps a cell of a row or column that stays for the User's words in another of its cells. */
function keepCell(cell: Y.XmlElement): void {
  cell.removeAttribute(PROPOSAL_ATTRIBUTE);
  // ProseMirror's cells hold at least one Block (`block+`).
  if (cell.length === 0) cell.insert(0, [new Y.XmlElement("paragraph")]);
}

/**
 * Before a staged writing that added columns to the User's table is rolled back: a column stays
 * where the User typed in any of its cells, the new rows' included, empty around their words;
 * otherwise it goes from the new rows too, which stay when the User typed in them. Every row then
 * keeps the same width. The cells that stay go in `kept`; returns what the rest of the decision
 * takes out of the table, which the columns that stay are not.
 */
export function keepTypedColumns(
  table: Y.XmlElement,
  ranges: StagedClockRanges | undefined,
  outcome: "accept" | "reject",
  wanted: (ref: ProposalRef) => boolean,
  readAttribute: (value: unknown) => ProposalAttribute | null,
  kept: Set<Y.XmlElement>,
): (ref: ProposalRef) => boolean {
  if (outcome !== "reject" || !ranges) return wanted;
  const added = (part: Y.XmlElement) => {
    const ref = readAttribute(part.getAttribute(PROPOSAL_ATTRIBUTE));
    return ref?.kind === "insert" && wanted(ref) ? ref : null;
  };
  const elements = (parent: Y.XmlElement) =>
    parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
  const rows = elements(table).map((row) => ({ row, cells: elements(row) }));
  const columns = new Map<string, { place: number; width: number }>();
  for (const { row, cells } of rows) {
    if (added(row)) continue;
    cells.forEach((cell, place) => {
      const id = added(cell)?.id;
      if (id && !columns.has(id)) columns.set(id, { place, width: cells.length });
    });
  }
  const decided = [...columns].map(([id, { place, width }]) => {
    const down = rows.flatMap(({ row, cells }) => {
      const cell = cells[place];
      const others = !cells.some((each) => added(each)?.id === id);
      return cell && cells.length === width && (added(cell)?.id === id || others)
        ? [{ row, cell, own: added(cell)?.id === id }]
        : [];
    });
    const stays = down.some(({ cell }) => hasUserContent(cell, ranges));
    return { id, place, down, stays };
  });
  for (const { down, stays } of decided.sort((a, b) => b.place - a.place)) {
    for (const { row, cell, own } of down) {
      if (stays && own) kept.add(cell);
      else if (!stays && !own && added(row)) row.delete(row.toArray().indexOf(cell), 1);
    }
  }
  const staying = new Set(decided.flatMap(({ id, stays }) => (stays ? [id] : [])));
  return (ref) => wanted(ref) && !staying.has(ref.id);
}

function pruneStagedTable(
  table: Y.XmlElement,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  narrowed: Set<Y.XmlElement>,
  items: Set<Y.XmlElement>,
): boolean {
  if (!hasUserContent(table, ranges)) return false;
  const rows = table.toArray();
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r];
    if (!(row instanceof Y.XmlElement)) continue;
    if (!pruneStagedRow(row, ranges, wanted, readRef, narrowed, items)) {
      table.delete(r, 1);
    }
  }
  if (table.length === 0) return false;
  table.removeAttribute(PROPOSAL_ATTRIBUTE);
  return true;
}

function pruneStagedElement(
  element: Y.XmlElement,
  ranges: StagedClockRanges,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
  narrowed: Set<Y.XmlElement>,
  items: Set<Y.XmlElement>,
): boolean {
  if (element.nodeName === "table") {
    return pruneStagedTable(element, ranges, wanted, readRef, narrowed, items);
  }
  if (element.nodeName === "tableRow") {
    return pruneStagedRow(element, ranges, wanted, readRef, narrowed, items);
  }
  let keptAny = false;
  const children = element.toArray();
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index];
    if (child instanceof Y.XmlText) {
      const res = pruneStagedText(child, ranges, wanted, readRef);
      if (res.deletedAny) narrowed.add(element);
      if (res.kept) keptAny = true;
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    const kept = pruneStagedElement(child, ranges, wanted, readRef, narrowed, items);
    if (!kept) {
      element.delete(index, 1);
      narrowed.add(element);
      if (LIST_ITEMS.has(element.nodeName)) items.add(element);
    } else {
      keptAny = true;
    }
  }
  if (
    keptAny ||
    (!CONTAINER_ELEMENTS.has(element.nodeName) && !isStagedItem(element._item, ranges))
  ) {
    element.removeAttribute(PROPOSAL_ATTRIBUTE);
    return true;
  }
  return false;
}

/**
 * Handles rejecting an element whose Proposal has `keep === false`. When `staged` is provided and
 * the element is a rejected `insert`, AI text and empty/AI-only containers inside it are removed so
 * User edits inside a pending block survive rollback without leaving AI text or pending Proposal
 * attributes (#4392).
 */
export function removeRejectedElement(opts: {
  parent: Y.XmlFragment | Y.XmlElement;
  index: number;
  child: Y.XmlElement;
  blocks: Y.XmlFragment;
  attribute: ProposalAttribute;
  outcome: "accept" | "reject";
  staged: StagedClockRanges | undefined;
  wanted: (ref: ProposalRef) => boolean;
  readRef: (value: unknown) => ProposalRef | null;
  revisedIds: (request: string) => ReadonlySet<string>;
  answerOf: (element: Y.XmlElement) => string | null;
  removedAt: Map<string, number>;
  removedFrom: Map<string, string | null>;
  narrowed: Set<Y.XmlElement>;
  items: Set<Y.XmlElement>;
  /** Cells of added columns that stay (`keepTypedColumns`). */
  kept: ReadonlySet<Y.XmlElement>;
}): void {
  const { parent, index, child, blocks, attribute, staged, narrowed, items } = opts;
  if (opts.outcome === "reject" && attribute.kind === "insert" && staged) {
    const kept = pruneStagedElement(child, staged, opts.wanted, opts.readRef, narrowed, items);
    if (opts.kept.has(child)) {
      keepCell(child);
      return;
    }
    if (kept) {
      if (parent === blocks) {
        const currentId = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof currentId === "string" && opts.revisedIds(attribute.request).has(currentId)) {
          // Give the preserved User-typed block a fresh id so restoreRevised can put back the original block.
          child.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
          opts.removedAt.set(attribute.request, index);
          opts.removedFrom.set(attribute.request, opts.answerOf(child));
        }
      }
      return;
    }
  }
  if (parent === blocks) {
    opts.removedAt.set(attribute.request, index);
    opts.removedFrom.set(attribute.request, opts.answerOf(child));
  }
  parent.delete(index, 1);
  if (parent instanceof Y.XmlElement) narrowed.add(parent);
  if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) items.add(parent);
}
