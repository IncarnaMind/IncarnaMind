import * as Y from "yjs";
import { keyedMarkOf } from "../../shared/markKeys";
import { hasProposalWordMark } from "../../shared/proposalRollbackText";
import {
  NODE_CHARACTER,
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  readProposalAttribute,
  readProposalRef,
  TEXT_BLOCKS,
} from "../../shared/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
  WORD_CHANGE_ID,
} from "../api";
import { isLeftOut } from "../leftOut";
import type { SelectedInBlock } from "./askedChecks";
import {
  type NamedChange,
  type NamedNote,
  type NamedOptions,
  type NamedWords,
  namedNote,
} from "./proposals";
import type { ScopedOwnProposals } from "./reviseProposal";
import { blockedUnkeptOwnIds } from "./unkeptTyped";

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

const isWaitingAiProposal = (doc: Y.Doc | null, ref: ProposalRef): boolean =>
  !ref.id.startsWith(WORD_CHANGE_ID) &&
  (doc === null || proposalRequestOf(doc, ref.request)?.source !== "word-change");

function isLeftOutAnywhere(element: Y.XmlElement): boolean {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (isLeftOut(at)) return true;
  }
  return false;
}

export function indexByBlockId(blocks: Y.XmlFragment): Map<string, Y.XmlElement> {
  const byId = new Map<string, Y.XmlElement>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string" && id !== "" && !byId.has(id)) byId.set(id, child);
      visit(child);
    }
  };
  visit(blocks);
  return byId;
}

function ancestorProposals(element: Y.XmlElement): ProposalRef[] {
  const refs: ProposalRef[] = [];
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const prop = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (prop) refs.push({ id: prop.id, request: prop.request });
  }
  return refs;
}

export const elementAndAncestorProposals = (element: Y.XmlElement): ProposalRef[] => [
  ...ancestorProposals(element),
  ...pendingProposals(element),
];

function markRefsOf(
  attributes: Record<string, unknown> | undefined,
  markName: typeof PROPOSAL_INSERT_MARK | typeof PROPOSAL_DELETE_MARK,
): ProposalRef[] {
  if (!attributes) return [];
  const refs: ProposalRef[] = [];
  for (const [key, value] of Object.entries(attributes)) {
    if (keyedMarkOf(key) !== markName) continue;
    const ref = readProposalRef(value);
    if (ref) refs.push(ref);
  }
  return refs;
}

function hasVisibleNonDeletedContent(element: Y.XmlElement): boolean {
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as Run[]) {
        const hasDel = markRefsOf(run.attributes, PROPOSAL_DELETE_MARK).length > 0;
        const hasIns = markRefsOf(run.attributes, PROPOSAL_INSERT_MARK).length > 0;
        if (!hasDel || hasIns) return true;
      }
    } else if (child instanceof Y.XmlElement) {
      if (readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))?.kind !== "delete") {
        return true;
      }
    }
  }
  return false;
}

function collectTouchedInlineProposals(
  element: Y.XmlElement,
  before: string,
  after: string,
  doc: Y.Doc | null,
  touched: Map<string, string>,
): void {
  if (!TEXT_BLOCKS.has(element.nodeName) && element.nodeName !== "codeBlock") return;
  const fallback = !hasVisibleNonDeletedContent(element);
  const spans: { id: string; request: string; start: number; end: number }[] = [];
  const delSpots: { id: string; request: string; at: number }[] = [];
  let visPos = 0;
  let visText = "";
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as Run[]) {
        const ins = markRefsOf(run.attributes, PROPOSAL_INSERT_MARK);
        const del = markRefsOf(run.attributes, PROPOSAL_DELETE_MARK);
        if (!fallback && del.length > 0 && ins.length === 0) {
          for (const ref of del) {
            if (isWaitingAiProposal(doc, ref)) {
              delSpots.push({ id: ref.id, request: ref.request, at: visPos });
            }
          }
          continue;
        }
        const piece = typeof run.insert === "string" ? run.insert : NODE_CHARACTER;
        const start = visPos;
        visPos += piece.length;
        visText += piece;
        for (const ref of ins.length > 0 ? ins : fallback ? del : []) {
          if (isWaitingAiProposal(doc, ref)) {
            spans.push({ id: ref.id, request: ref.request, start, end: visPos });
          }
        }
      }
    } else if (child instanceof Y.XmlElement) {
      const prop = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (!fallback && prop?.kind === "delete") {
        if (isWaitingAiProposal(doc, prop)) {
          delSpots.push({ id: prop.id, request: prop.request, at: visPos });
        }
        continue;
      }
      const start = visPos;
      visPos += 1;
      visText += child.nodeName === "hardBreak" ? " " : NODE_CHARACTER;
      if (prop && isWaitingAiProposal(doc, prop)) {
        spans.push({ id: prop.id, request: prop.request, start, end: visPos });
      }
    }
  }
  if (spans.length === 0 && delSpots.length === 0) return;
  const normVis = visText.replace(/\s+/gu, " ");
  const normBefore = before.replace(/\s+/gu, " ").trimStart();
  const normAfter = after.replace(/\s+/gu, " ").trimEnd();
  const whole = before === "" && after === "";
  const beforeFits = normBefore === "" || normVis.startsWith(normBefore);
  const afterFits = normAfter === "" || normVis.endsWith(normAfter);
  const selStart = whole || !beforeFits ? 0 : Math.min(before.length, visPos);
  const selEnd = whole || !afterFits ? visPos : Math.max(selStart, visPos - after.length);
  const requestsInElement = new Set<string>();
  for (const span of spans) {
    if (span.start < selEnd && span.end > selStart) {
      touched.set(span.id, span.request);
      requestsInElement.add(span.request);
    }
  }
  for (const spot of delSpots) {
    if (
      (!beforeFits && spot.at <= selEnd) ||
      (!afterFits && spot.at >= selStart) ||
      (spot.at > selStart && spot.at < selEnd)
    ) {
      touched.set(spot.id, spot.request);
      requestsInElement.add(spot.request);
    }
  }
  if (requestsInElement.size > 0) {
    for (const ref of pendingProposals(element)) {
      if (requestsInElement.has(ref.request) && isWaitingAiProposal(doc, ref)) {
        touched.set(ref.id, ref.request);
      }
    }
  }
}

/** Inline `PROPOSAL_INSERT_MARK` proposals in `candidateIds` where the User typed inside the mark. */
function inlineTypedProposalIds(
  blocks: Y.XmlFragment,
  candidateIds: ReadonlySet<string>,
): Set<string> {
  const typed = new Set<string>();
  if (candidateIds.size === 0) return typed;
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        const runs = child.toDelta() as Run[];
        const seen = new Set<string>();
        const broken = new Set<string>();
        for (const run of runs) {
          const ins = markRefsOf(run.attributes, PROPOSAL_INSERT_MARK).filter((ref) =>
            candidateIds.has(ref.id),
          );
          const insIds = new Set(ins.map((ref) => ref.id));
          if (!hasProposalWordMark(run.attributes)) {
            for (const ref of ins) typed.add(ref.id);
          }
          const isPlain =
            ins.length === 0 && markRefsOf(run.attributes, PROPOSAL_DELETE_MARK).length === 0;
          if (isPlain) {
            for (const id of seen) broken.add(id);
          } else {
            for (const id of insIds) {
              if (broken.has(id)) typed.add(id);
              seen.add(id);
            }
          }
        }
      } else if (child instanceof Y.XmlElement) visit(child);
    }
  };
  visit(blocks);
  return typed;
}

/** Waiting AI proposals touched by `selection`, excluding left-out blocks and User-typed suggestions. */
export function touchedProposalsBySelection(
  blocks: Y.XmlFragment,
  selection: readonly SelectedInBlock[] | null | undefined,
): Map<string, string> {
  const touched = new Map<string, string>();
  if (!selection || selection.length === 0) return touched;
  const byId = indexByBlockId(blocks);
  for (const each of selection) {
    const element = byId.get(each.blockId);
    if (!element || isLeftOutAnywhere(element)) continue;
    for (const ref of ancestorProposals(element)) {
      if (isWaitingAiProposal(blocks.doc, ref)) touched.set(ref.id, ref.request);
    }
    collectTouchedInlineProposals(element, each.before, each.after, blocks.doc, touched);
  }
  if (touched.size === 0) return touched;
  const candidateOwn: ScopedOwnProposals = { requests: new Set(), reviseEntries: touched };
  const blocked = blockedUnkeptOwnIds(blocks, candidateOwn);
  const typed = inlineTypedProposalIds(blocks, new Set(touched.keys()));
  const stale = outOfDateProposals(blocks);
  for (const id of [...blocked, ...typed, ...stale]) touched.delete(id);
  return touched;
}

export function targetedSelectionEntries(
  blocks: Y.XmlFragment,
  selection: readonly SelectedInBlock[] | null | undefined,
  baseNote: NamedNote,
  placed: readonly NamedChange[],
): Map<string, string> {
  const touched = touchedProposalsBySelection(blocks, selection);
  if (touched.size === 0) return touched;
  const byId = indexByBlockId(blocks);
  const targeted = new Map<string, string>();
  for (const change of placed) {
    if (change.kind === "add") continue;
    const paragraph = baseNote.paragraphs[change.at];
    if (paragraph?.held !== "waiting") continue;
    const element = byId.get(paragraph.blockId);
    if (!element) continue;
    for (const ref of elementAndAncestorProposals(element)) {
      if (touched.get(ref.id) === ref.request) targeted.set(ref.id, ref.request);
    }
  }
  return targeted;
}

export function planSelectionRevise(
  blocks: Y.XmlFragment,
  selection: readonly SelectedInBlock[] | null | undefined,
  baseNote: NamedNote,
  placed: readonly NamedChange[],
  words: NamedWords,
  naming: NamedOptions,
): { own: ScopedOwnProposals; note: NamedNote; placed: readonly NamedChange[] } | null {
  const targeted = targetedSelectionEntries(blocks, selection, baseNote, placed);
  if (targeted.size === 0) return null;
  const own: ScopedOwnProposals = { requests: new Set(), reviseEntries: targeted };
  const note = namedNote(blocks, words, { ...naming, ownPending: own });
  const byBlock = new Map<string, number>();
  for (let i = 0; i < note.paragraphs.length; i += 1) {
    const p = note.paragraphs[i];
    if (!p) continue;
    byBlock.set(p.blockId, i);
    if (p.takes) byBlock.set(p.takes, i);
  }
  const remapped = placed.map((change): NamedChange => {
    if (change.kind === "add") {
      if (change.after === null) return change;
      const baseP = baseNote.paragraphs[change.after];
      const nextAfter = baseP ? byBlock.get(baseP.blockId) : undefined;
      return nextAfter === undefined ? change : { ...change, after: nextAfter };
    }
    const baseP = baseNote.paragraphs[change.at];
    const nextAt = baseP ? byBlock.get(baseP.blockId) : undefined;
    return nextAt === undefined ? change : { ...change, at: nextAt };
  });
  return { own, note, placed: remapped };
}
