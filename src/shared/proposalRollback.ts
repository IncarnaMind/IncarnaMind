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
  WORD_CHANGE_ID,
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
 * Before a staged writing that added columns or rows to the User's table is rolled back: when the
 * User typed in any cell it added, every column it added there stays, empty but for their words,
 * so no row that stays loses a cell and the table keeps its shape however its cells are merged;
 * otherwise all it added goes. The cells that stay go in `kept`; returns what the rest of the
 * decision takes out of the table, which those columns are not.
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
  const writings = new Map<string, { columns: Y.XmlElement[]; typed: boolean }>();
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement)) continue;
    const newRow = added(row);
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      const ref = newRow ?? added(cell);
      if (!ref) continue;
      const writing = writings.get(ref.request) ?? { columns: [], typed: false };
      if (!newRow) writing.columns.push(cell);
      writing.typed ||= hasUserContent(cell, ranges);
      writings.set(ref.request, writing);
    }
  }
  const staying = new Set<string>();
  for (const [request, { columns, typed }] of writings) {
    if (!typed) continue;
    staying.add(request);
    for (const cell of columns) kept.add(cell);
  }
  return (ref) => wanted(ref) && !staying.has(ref.request);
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

const LISTS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);
const NOTHING_STAGED: StagedClockRanges = new Map();

function holdsAiWords(node: Y.XmlElement): boolean {
  return node
    .toArray()
    .some((child) =>
      child instanceof Y.XmlText
        ? collectStagedOrAiSpans(child, NOTHING_STAGED).length > 0
        : child instanceof Y.XmlElement && holdsAiWords(child),
    );
}

/**
 * Takes the items out of a rejected list the AI added, except those the User started in it, by
 * Enter or a paste: they hold something and none of the AI's words. A paragraph the User starts
 * is a Block of its own, but an item is not, so it would go with the list. Returns whether any
 * stayed, the list then the User's. A change from a Word file has no AI words and goes whole.
 */
function keepUsersItems(list: Y.XmlElement, attribute: ProposalAttribute): boolean {
  if (!LISTS.has(list.nodeName) || attribute.id.startsWith(WORD_CHANGE_ID)) return false;
  const items = list.toArray();
  const theirs = items.map(
    (item) =>
      item instanceof Y.XmlElement &&
      hasUserContent(item, NOTHING_STAGED) &&
      !holdsAiWords(item),
  );
  if (!theirs.includes(true)) return false;
  for (let index = items.length - 1; index >= 0; index--) {
    if (!theirs[index]) list.delete(index, 1);
  }
  list.removeAttribute(PROPOSAL_ATTRIBUTE);
  return true;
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
  const keptInPlace = () => {
    if (parent !== blocks) return;
    const currentId = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof currentId === "string" && opts.revisedIds(attribute.request).has(currentId)) {
      // Give the preserved User-typed block a fresh id so restoreRevised can put back the original block.
      child.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
      opts.removedAt.set(attribute.request, index);
      opts.removedFrom.set(attribute.request, opts.answerOf(child));
    }
  };
  if (opts.outcome === "reject" && attribute.kind === "insert" && staged) {
    const kept = pruneStagedElement(child, staged, opts.wanted, opts.readRef, narrowed, items);
    if (opts.kept.has(child)) {
      keepCell(child);
      return;
    }
    if (kept) return keptInPlace();
  } else if (opts.outcome === "reject" && attribute.kind === "insert") {
    if (keepUsersItems(child, attribute)) return keptInPlace();
  }
  if (parent === blocks) {
    opts.removedAt.set(attribute.request, index);
    opts.removedFrom.set(attribute.request, opts.answerOf(child));
  }
  parent.delete(index, 1);
  if (parent instanceof Y.XmlElement) narrowed.add(parent);
  if (parent instanceof Y.XmlElement && LIST_ITEMS.has(parent.nodeName)) items.add(parent);
}
