/**
 * Detects User typing or edits inside inserted Proposal Blocks whose Reject cannot preserve User
 * typing (`keepsTypedWords === false`, e.g. checklist rebuilds and combined table row+column
 * changes). An untouched element built by `createElement` + `insert` has its initial subtree in a
 * gap-free run of Yjs clocks on the element's client, followed by its non-`proposal` root
 * attributes. Same-run table takeovers (`writeTableRows`) may add untouched cells or remove old
 * cells on the same client, and same-run cell rewrites (`closeOwn`) write `GENERATED_MARK` runs or
 * remove AI items on the same client; any User typing or remote edit (across restart and
 * compaction) breaks that invariant and refuses rewrite.
 */
import * as Y from "yjs";
import { keyedMarkOf } from "../../shared/markKeys";
import { addOnlyTargets, readProposalAttribute, TEXT_BLOCKS } from "../../shared/proposals";
import { holdsAiWords, keepsTypedWords } from "../../shared/typedWords";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { matchesOwnProposal, type OwnProposals } from "./reviseProposal";

const ADD_ONLY = addOnlyTargets();
const TABLE_CELLS: ReadonlySet<string> = new Set(["tableCell", "tableHeader"]);

type ClockInterval = readonly [start: number, end: number];

function generatedSpans(text: Y.XmlText): ClockInterval[] {
  const spans: ClockInterval[] = [];
  let at = 0;
  for (const run of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const len = typeof run.insert === "string" ? run.insert.length : 1;
    if (run.attributes?.[GENERATED_MARK] != null) spans.push([at, at + len]);
    at += len;
  }
  return spans;
}

function coveredBy(pos: number, len: number, spans: readonly ClockInterval[]): boolean {
  const end = pos + len;
  for (const [s, e] of spans) {
    if (s <= pos && end <= e) return true;
  }
  return false;
}

function isAiFormat(item: Y.Item): boolean {
  if (!(item.content instanceof Y.ContentFormat)) return false;
  const key = item.content.key;
  if (key === GENERATED_MARK) return true;
  const mark = keyedMarkOf(key);
  return mark === PROPOSAL_INSERT_MARK || mark === PROPOSAL_DELETE_MARK;
}

function hasUserEditInText(
  text: Y.XmlText,
  client: number,
  rootStart: number,
  contentEnd: number,
): boolean {
  const aiSpans = generatedSpans(text);
  let pos = 0;
  let cur = text._start;
  while (cur !== null) {
    if (cur.id.client !== client) return true;
    const inInitial = cur.id.clock >= rootStart && cur.id.clock + cur.length <= contentEnd;
    if (!cur.deleted) {
      if (cur.countable) {
        if (!inInitial && !coveredBy(pos, cur.length, aiSpans)) return true;
        pos += cur.length;
      } else if (!inInitial && !isAiFormat(cur)) {
        return true;
      }
    }
    cur = cur.right;
  }
  return false;
}

/** Whether `element` has User typing or edits since the AI wrote it (or provenance is unknown). */
export function hasUserEditInUnkept(element: Y.XmlElement, expectedClient?: number): boolean {
  const rootItem = element._item;
  if (!rootItem || rootItem.deleted) return true;
  const client = rootItem.id.client;
  if (expectedClient !== undefined && client !== expectedClient) return true;
  const rootStart = rootItem.id.clock;
  const content: ClockInterval[] = [[rootStart, rootStart + rootItem.length]];
  const liveNonText: ClockInterval[] = [[rootStart, rootStart + rootItem.length]];
  const rootAttrs: ClockInterval[] = [];
  const texts: Y.XmlText[] = [];
  const deferredCells: Y.XmlElement[] = [];

  const record = (item: Y.Item | null, bucket: ClockInterval[], trackLive = false): boolean => {
    if (!item || item.deleted || item.id.client !== client) return true;
    const interval: ClockInterval = [item.id.clock, item.id.clock + item.length];
    bucket.push(interval);
    if (trackLive) liveNonText.push(interval);
    return false;
  };

  /** Collects clocks of a deleted same-client subtree (including GC'd attrs) so later siblings stay contiguous. */
  const collectDeletedClocks = (item: Y.Item): boolean => {
    if (item.id.client !== client) return true;
    if (item.id.clock >= rootStart) content.push([item.id.clock, item.id.clock + item.length]);
    if (item.content instanceof Y.ContentDeleted) {
      const structs = element.doc?.store.clients.get(client);
      if (structs) {
        let at = item.id.clock + item.length;
        for (const struct of structs) {
          const end = struct.id.clock + struct.length;
          if (end <= at) continue;
          if (struct.id.clock > at || !(struct instanceof Y.GC)) break;
          content.push([struct.id.clock, end]);
          at = end;
        }
      }
      return false;
    }
    if (
      item.content instanceof Y.ContentType &&
      (item.content.type instanceof Y.XmlElement || item.content.type instanceof Y.XmlText)
    ) {
      const sub = item.content.type;
      for (const [key, attrItem] of sub._map) {
        if (key === PROPOSAL_ATTRIBUTE) continue;
        if (attrItem.id.client !== client) return true;
        if (attrItem.id.clock >= rootStart) {
          content.push([attrItem.id.clock, attrItem.id.clock + attrItem.length]);
        }
      }
      let subCur = sub._start;
      while (subCur !== null) {
        if (collectDeletedClocks(subCur)) return true;
        subCur = subCur.right;
      }
    }
    return false;
  };

  const walk = (node: Y.XmlElement | Y.XmlText, isRoot: boolean): boolean => {
    if (!isRoot && record(node._item, content, true)) return true;
    for (const [key, item] of node._map) {
      if (key === PROPOSAL_ATTRIBUTE) continue;
      if (record(item, isRoot ? rootAttrs : content, !isRoot)) return true;
    }
    if (node instanceof Y.XmlText) {
      texts.push(node);
      let cur = node._start;
      while (cur !== null) {
        if (cur.id.client !== client) return true;
        if (cur.id.clock >= rootStart) content.push([cur.id.clock, cur.id.clock + cur.length]);
        cur = cur.right;
      }
      return false;
    }
    let cur = node._start;
    while (cur !== null) {
      if (cur.deleted) {
        if (collectDeletedClocks(cur)) return true;
        cur = cur.right;
        continue;
      }
      if (
        cur.content instanceof Y.ContentType &&
        (cur.content.type instanceof Y.XmlElement || cur.content.type instanceof Y.XmlText)
      ) {
        const child = cur.content.type;
        if (
          isRoot &&
          node.nodeName === "tableRow" &&
          child instanceof Y.XmlElement &&
          TABLE_CELLS.has(child.nodeName)
        ) {
          deferredCells.push(child);
        } else if (walk(child, false)) {
          return true;
        }
      } else if (record(cur, content, true)) {
        return true;
      }
      cur = cur.right;
    }
    return false;
  };

  if (walk(element, true)) return true;

  if (deferredCells.length > 0) {
    const sortedCells = [...deferredCells].sort(
      (a, b) =>
        (a._item?.id.clock ?? Number.MAX_SAFE_INTEGER) -
        (b._item?.id.clock ?? Number.MAX_SAFE_INTEGER),
    );
    let probeEnd = rootStart + rootItem.length;
    let hadInitialCell = false;
    for (const cell of sortedCells) {
      if (!cell._item || cell._item.deleted || cell._item.id.client !== client) return true;
      if (
        cell._item.id.clock <= probeEnd ||
        (!hadInitialCell && cell._item.id.clock === rootStart + 1)
      ) {
        if (walk(cell, false)) return true;
        hadInitialCell = true;
        content.sort((a, b) => a[0] - b[0]);
        probeEnd = rootStart;
        for (const [s, e] of content) {
          if (s <= probeEnd) {
            if (e > probeEnd) probeEnd = e;
          } else {
            break;
          }
        }
        probeEnd += 1;
      } else if (hasUserEditInUnkept(cell, client)) {
        return true;
      }
    }
  }

  content.sort((a, b) => a[0] - b[0]);
  let contentEnd = rootStart;
  for (const [start, end] of content) {
    if (start <= contentEnd) {
      if (end > contentEnd) contentEnd = end;
    } else if (start === contentEnd + 1 && deferredCells.length > 0) {
      contentEnd = end;
    } else {
      break;
    }
  }

  for (const text of texts) {
    if (hasUserEditInText(text, client, rootStart, contentEnd)) return true;
  }

  for (const [start] of liveNonText) {
    if (start < rootStart || start > contentEnd) return true;
  }

  rootAttrs.sort((a, b) => a[0] - b[0]);
  let attrEnd = contentEnd;
  let skippedProposal = false;
  for (const [start, end] of rootAttrs) {
    if (start < contentEnd) return true;
    if (start === attrEnd) {
      attrEnd = end;
    } else if (start === attrEnd + 1 && !skippedProposal) {
      skippedProposal = true;
      attrEnd = end;
    } else {
      return true;
    }
  }
  return false;
}

/** Proposal ids in `own` whose unkept `insert` element has been edited by the User. */
export function blockedUnkeptOwnIds(
  blocks: Y.XmlFragment,
  own: OwnProposals | undefined,
): Set<string> {
  const blocked = new Set<string>();
  if (!own) return blocked;
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (
        proposal?.kind === "insert" &&
        matchesOwnProposal(proposal, own) &&
        !keepsTypedWords(proposal, ADD_ONLY, () => holdsAiWords(child)) &&
        hasUserEditInUnkept(child)
      ) {
        blocked.add(proposal.id);
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
  return blocked;
}
