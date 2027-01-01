/**
 * Block-level rollback of staged Proposals, and Reject of Blocks the AI adds (#4392): removes AI
 * text (marked with `GENERATED_MARK` or, in a rollback, created in the staging Yjs clock range) and
 * drops empty/AI-only containers even when recreated under the User's client by Enter, paste, or
 * join, while preserving User edits.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  FOOTNOTE_NODE,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import { LIST_ITEMS } from "./emptiedLists";
import { hasUserCellContent, typedAddedRowColumns } from "./omittedColumns";
import {
  collectStagedOrAiSpans,
  diffStateVectors,
  isStagedItem,
  pruneStagedText,
  resolveProposalText,
  type StagedClockRanges,
} from "./proposalRollbackText";
import { byColumns, dropRows } from "./tableRows";
import { holdsAiWords, keepsTypedWords } from "./typedWords";

export { diffStateVectors, isStagedItem, resolveProposalText, type StagedClockRanges };

/**
 * Starts recording a staged write to `doc`: what it returns, called after the write, gives the
 * clock ranges the write made, which its rollback removes (`resolveProposals`).
 */
export function recordStaging(doc: Y.Doc | null): () => StagedClockRanges | undefined {
  if (!doc) return () => undefined;
  const vectorOf = () => Y.decodeStateVector(Y.encodeStateVector(doc));
  const before = vectorOf();
  return () => diffStateVectors(before, vectorOf());
}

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

/**
 * A Reject's, which has no staging clock: only the AI's mark tells its words, and every other node
 * in the Block it adds is its own.
 */
const REJECTED: StagedClockRanges = new Map();

const isTheAis = (item: Y.Item | null, ranges: StagedClockRanges) =>
  ranges === REJECTED || isStagedItem(item, ranges);

/** Whether a Reject of `part`, which `ref` adds, can keep the words the User typed in it. */
const keepsTyped = (
  ref: ProposalRef,
  addOnly: ReadonlySet<string>,
  parts: readonly Y.XmlElement[],
): boolean => keepsTypedWords(ref, addOnly, () => parts.some(holdsAiWords));

export function hasUserContent(
  node: Y.XmlElement | Y.XmlText,
  ranges: StagedClockRanges = REJECTED,
): boolean {
  if (node instanceof Y.XmlText) {
    let removed = 0;
    for (const span of collectStagedOrAiSpans(node, ranges)) removed += span.length;
    return node.length > removed;
  }
  if (node.nodeName === FOOTNOTE_NODE && ranges === REJECTED) return false;
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      if (hasUserContent(child, ranges)) return true;
    }
  }
  return !CONTAINER_ELEMENTS.has(node.nodeName) && !isTheAis(node._item, ranges);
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
 * Before a writing that added columns or rows to the User's table is rejected or rolled back: when
 * the User typed in a cell it added that can keep their words (`keepsTyped`, decided for each column
 * or row as a whole), each such column stays, every cell of it, empty but for their words, so no row
 * that stays loses a cell and the table keeps its shape however its cells are merged; otherwise all
 * it added goes. The cells that stay go in `kept`; returns what the rest of the decision takes out
 * of the table, which those columns are not.
 */
export function keepTypedColumns(
  table: Y.XmlElement,
  ranges: StagedClockRanges | undefined,
  outcome: "accept" | "reject",
  wanted: (ref: ProposalRef) => boolean,
  readAttribute: (value: unknown) => ProposalAttribute | null,
  kept: Set<Y.XmlElement>,
  addOnly: ReadonlySet<string>,
): (ref: ProposalRef) => boolean {
  if (outcome !== "reject") return wanted;
  const added = (part: Y.XmlElement) => {
    const ref = readAttribute(part.getAttribute(PROPOSAL_ATTRIBUTE));
    return ref?.kind === "insert" && wanted(ref) ? ref : null;
  };
  interface Part {
    refs: ProposalRef[];
    parts: Y.XmlElement[];
    cells: Y.XmlElement[];
  }
  const writings = new Map<string, { rows: Part[]; columns: Y.XmlElement[] }>();
  const refOf = new Map<Y.XmlElement, ProposalRef>();
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement)) continue;
    const newRow = added(row);
    const cells = row
      .toArray()
      .filter((cell): cell is Y.XmlElement => cell instanceof Y.XmlElement);
    for (const cell of newRow ? [] : cells) {
      const ref = added(cell);
      if (!ref) continue;
      const writing = writings.get(ref.request) ?? { rows: [], columns: [] };
      writing.columns.push(cell);
      refOf.set(cell, ref);
      writings.set(ref.request, writing);
    }
    if (!newRow) continue;
    const writing = writings.get(newRow.request) ?? { rows: [], columns: [] };
    writing.rows.push({ refs: [newRow], parts: [row], cells });
    writings.set(newRow.request, writing);
  }
  const typedUnmarked = typedAddedRowColumns(
    table,
    wanted,
    ranges ? (cell) => hasUserContent(cell, ranges) : hasUserCellContent,
  );
  const keptIds = new Set<string>();
  for (const writing of writings.values()) {
    const rowTyped = writing.rows.some(
      (part) =>
        (ranges || part.refs.every((ref) => keepsTyped(ref, addOnly, part.parts))) &&
        part.cells.some((cell) => hasUserContent(cell, ranges ?? REJECTED)),
    );
    // Each column it added keeps the User's words or goes as a whole; a kept row keeps its columns.
    for (const cells of byColumns(table, writing.columns)) {
      const refs = cells.flatMap((cell) => refOf.get(cell) ?? []);
      if (!(ranges || refs.every((ref) => keepsTyped(ref, addOnly, cells)))) continue;
      const colTyped =
        rowTyped ||
        cells.some((cell) => hasUserContent(cell, ranges ?? REJECTED)) ||
        refs.some((ref) => typedUnmarked.has(ref.id));
      if (!colTyped) continue;
      for (const ref of refs) keptIds.add(ref.id);
      for (const cell of cells) kept.add(cell);
    }
  }
  return (ref) => wanted(ref) && !keptIds.has(ref.id);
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
  const rows = table.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
  const dropped = new Set<number>();
  for (const [at, row] of rows.entries()) {
    if (!pruneStagedRow(row, ranges, wanted, readRef, narrowed, items)) dropped.add(at);
  }
  if (dropped.size === rows.length) return false;
  dropRows(table, dropped);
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
  if (element.nodeName === FOOTNOTE_NODE && ranges === REJECTED) return false;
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
  if (keptAny || (!CONTAINER_ELEMENTS.has(element.nodeName) && !isTheAis(element._item, ranges))) {
    element.removeAttribute(PROPOSAL_ATTRIBUTE);
    return true;
  }
  return false;
}

/** Removes AI-marked text and empty containers from an inserted Block, keeping User typing (#4392). */
export function pruneInsertedAi(
  element: Y.XmlElement,
  wanted: (ref: ProposalRef) => boolean,
  readRef: (value: unknown) => ProposalRef | null,
): boolean {
  return pruneStagedElement(element, REJECTED, wanted, readRef, new Set(), new Set());
}

/**
 * Handles rejecting an element whose Proposal has `keep === false`. When it is a rejected `insert`,
 * AI text and empty/AI-only containers inside it are removed so User edits inside a pending block
 * survive a Reject or the rollback without leaving AI text or pending Proposal attributes (#4392).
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
  /** The targets of a Proposal that only adds (`keepsTyped`). */
  addOnly: ReadonlySet<string>;
}): void {
  const { parent, index, child, blocks, attribute, staged, narrowed, items } = opts;
  let kept = false;
  if (opts.outcome === "reject" && attribute.kind === "insert") {
    // A cell added to the User's table keeps their words only with its column (`keepTypedColumns`).
    const inRow = parent instanceof Y.XmlElement && parent.nodeName === "tableRow";
    const keeps =
      (inRow ? opts.kept.has(child) : keepsTyped(attribute, opts.addOnly, [child])) &&
      opts.revisedIds(attribute.request).size === 0;
    const ranges = staged ?? (keeps ? REJECTED : undefined);
    if (ranges)
      kept = pruneStagedElement(child, ranges, opts.wanted, opts.readRef, narrowed, items);
    if (opts.kept.has(child)) {
      keepCell(child);
      return;
    }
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
  if (parent === blocks) {
    opts.removedAt.set(attribute.request, index);
    opts.removedFrom.set(attribute.request, opts.answerOf(child));
  }
  if (parent instanceof Y.XmlElement && parent.nodeName === "table") {
    dropRows(parent, new Set([index]));
    return;
  }
  parent.delete(index, 1);
  if (parent instanceof Y.XmlElement) narrowed.add(parent);
  if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) items.add(parent);
}

/** List items, the most deeply nested first: each lifts out of its parent before that one does. */
export function deepestFirst(items: Iterable<Y.XmlElement>): Y.XmlElement[] {
  const depth = (element: Y.XmlElement) => {
    let count = 0;
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) count++;
    return count;
  };
  return [...items].sort((a, b) => depth(b) - depth(a));
}
