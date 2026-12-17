/**
 * Block-level rollback of staged Proposals (#4392): removes AI text (marked with `GENERATED_MARK`
 * or created in the staging Yjs clock range) and drops empty/AI-only containers even when
 * recreated under the User's client by Enter, paste, or join, while preserving User edits.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import { recordRolledBackStaged, shellItemKey } from "./proposalRollbackRecord";
import {
  collectStagedOrAiSpans,
  diffStateVectors,
  isStagedItem,
  pruneStagedText,
  resolveProposalText,
  type StagedClockRanges,
} from "./proposalRollbackText";

export { diffStateVectors, isStagedItem, resolveProposalText, type StagedClockRanges };

export interface StagedRollback {
  readonly ranges: StagedClockRanges;
  recordShell(element: Y.XmlElement): void;
  finish(resolvedRequests: Iterable<string>): void;
}

/** Tracks kept AI-shell blocks during a staged rollback and records the rollback on `doc` (#4392). */
export function createStagedRollback(
  doc: Y.Doc | null,
  outcome: "accept" | "reject",
  staged: StagedClockRanges | undefined,
  picked: (proposal: ProposalRef) => boolean,
): StagedRollback | undefined {
  if (!staged || outcome !== "reject") return undefined;
  const ids = new Set<string>();
  const itemKeys = new Set<string>();
  return {
    ranges: staged,
    recordShell(element) {
      if (!CONTAINER_ELEMENTS.has(element.nodeName)) return;
      const finalId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof finalId === "string" && finalId !== "") ids.add(finalId);
      if (element._item)
        itemKeys.add(shellItemKey(element._item.id.client, element._item.id.clock));
    },
    finish(resolvedRequests) {
      if (!doc) return;
      const requests = new Set<string>(resolvedRequests);
      for (const request of doc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD).keys()) {
        if (picked({ id: "", request })) requests.add(request);
      }
      recordRolledBackStaged(doc, { requests, staged, shellIds: ids, shellItemKeys: itemKeys });
    },
  };
}

const LIST_ITEMS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

export const CONTAINER_ELEMENTS: ReadonlySet<string> = new Set([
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
    // Keep ProseMirror tableCell schema valid (`block+`) for rows preserved because another cell has User edits.
    if (cell.length === 0) cell.insert(0, [new Y.XmlElement("paragraph")]);
  }
  return true;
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
  rollback: StagedRollback | undefined;
  wanted: (ref: ProposalRef) => boolean;
  readRef: (value: unknown) => ProposalRef | null;
  revisedIds: (request: string) => ReadonlySet<string>;
  answerOf: (element: Y.XmlElement) => string | null;
  removedAt: Map<string, number>;
  removedFrom: Map<string, string | null>;
  narrowed: Set<Y.XmlElement>;
  items: Set<Y.XmlElement>;
}): void {
  const { parent, index, child, blocks, attribute, rollback, narrowed, items } = opts;
  if (opts.outcome === "reject" && attribute.kind === "insert" && rollback) {
    const kept = pruneStagedElement(
      child,
      rollback.ranges,
      opts.wanted,
      opts.readRef,
      narrowed,
      items,
    );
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
      rollback.recordShell(child);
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
