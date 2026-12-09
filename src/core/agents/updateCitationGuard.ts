import * as Y from "yjs";
import { markValueOf } from "../../shared/markKeys";
import { readProposalAttribute, readProposalRef, targetText } from "../../shared/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";

interface InlineRef {
  offset: number;
  signature: string;
}

interface CitationInfo {
  offset: number;
  id: string | null;
  documentId: string | null;
  contentHash: string | null;
}

interface BlockRead {
  prose: string;
  inlines: InlineRef[];
  citations: CitationInfo[];
  hasRequestProposal: boolean;
}

interface DeltaRun {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

// Core's proposal echo inserts U+2060 after "[" before digits (inertBeforeNumbers, proposals.ts)
// so literal "[2019]" or "[12]" isn't parsed as a marker; strip it on both sides so prefix/suffix
// equality and offsets stay stable across echoed rewrites.
function stripWordJoiners(text: string): string {
  return text.replaceAll("\u2060", "");
}

function stringAttr(element: Y.XmlElement, key: string): string | null {
  const value: unknown = element.getAttribute(key);
  return typeof value === "string" && value !== "" ? value : null;
}

function normalizeWords(text: string): string {
  return stripWordJoiners(text)
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?。，；：！？])/gu, "$1")
    .trim();
}

function inlineSignature(element: Y.XmlElement): string {
  if (element.nodeName === CITATION_NODE) {
    return JSON.stringify([
      "citation",
      stringAttr(element, "documentId"),
      stringAttr(element, "contentHash"),
      stringAttr(element, "quote"),
      element.getAttribute("pageFrom") ?? null,
      element.getAttribute("pageTo") ?? null,
    ]);
  }
  return JSON.stringify([
    element.nodeName,
    stringAttr(element, BLOCK_ID_ATTRIBUTE) ?? stringAttr(element, "id"),
    stripWordJoiners(targetText(element)),
  ]);
}

function readBlock(element: Y.XmlElement, request: string, side: "before" | "after"): BlockRead {
  let prose = "";
  const inlines: InlineRef[] = [];
  const citations: CitationInfo[] = [];
  let hasRequestProposal = false;

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as DeltaRun[]) {
        const added = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
        const removed = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
        if (added?.request === request || removed?.request === request) {
          hasRequestProposal = true;
        }
        if (side === "before" && added?.request === request) continue;
        if (side === "after" && removed?.request === request) continue;
        if (typeof run.insert === "string") prose += stripWordJoiners(run.insert);
      }
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attr?.request === request) hasRequestProposal = true;
    if (side === "before" && attr?.request === request && attr.kind === "insert") continue;
    if (side === "after" && attr?.request === request && attr.kind === "delete") continue;
    if (child.nodeName === "hardBreak") {
      prose += "\n";
      continue;
    }
    if (child.nodeName === CITATION_NODE) {
      citations.push({
        offset: prose.length,
        id: stringAttr(child, "id"),
        documentId: stringAttr(child, "documentId"),
        contentHash: stringAttr(child, "contentHash"),
      });
    }
    inlines.push({ offset: prose.length, signature: inlineSignature(child) });
  }

  return { prose, inlines, citations, hasRequestProposal };
}

function findBlockById(
  parent: Y.XmlFragment | Y.XmlElement,
  blockId: string,
): { element: Y.XmlElement; parent: Y.XmlFragment | Y.XmlElement; index: number } | null {
  const children = parent.toArray();
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
      return { element: child, parent, index };
    }
    const nested = findBlockById(child, blockId);
    if (nested) return nested;
  }
  return null;
}

function hasOtherRequestProposal(
  parent: Y.XmlFragment | Y.XmlElement,
  request: string,
  allowed: ReadonlySet<Y.XmlElement>,
): boolean {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as DeltaRun[]) {
        const added = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
        const removed = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
        if (added?.request === request || removed?.request === request) return true;
      }
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    if (allowed.has(child)) continue;
    const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attr?.request === request) return true;
    if (hasOtherRequestProposal(child, request, allowed)) return true;
  }
  return false;
}

function sameInlineList(
  before: readonly InlineRef[],
  after: readonly InlineRef[],
  measure: (ref: InlineRef, isAfter: boolean) => number,
): boolean {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i];
    const b = after[i];
    if (!a || !b) return false;
    if (measure(a, false) !== measure(b, true) || a.signature !== b.signature) return false;
  }
  return true;
}

function acceptsLegacyWithoutTarget(afterBlocks: Y.XmlFragment, request: string): boolean {
  let sawRewrite = false;
  const walk = (parent: Y.XmlFragment | Y.XmlElement): boolean => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (attr?.request === request && attr.kind === "delete") return false;
      const before = readBlock(child, request, "before");
      const after = readBlock(child, request, "after");
      if (before.hasRequestProposal || after.hasRequestProposal) {
        const normAfter = normalizeWords(after.prose);
        if (normAfter === "" || !HAS_WORD_CHAR.test(normAfter)) return false;
        if (normAfter === normalizeWords(before.prose)) return false;
        sawRewrite = true;
      }
      if (!walk(child)) return false;
    }
    return true;
  };
  return walk(afterBlocks) && sawRewrite;
}

export type UpdateCitationGuard = NoteRequestPurpose | UpdateCitationTarget | true;

function resolveGuard(guard: UpdateCitationGuard | undefined): UpdateCitationTarget | true | null {
  if (!guard) return null;
  if (guard === true) return true;
  if ("kind" in guard) {
    return guard.kind === "update-citation" ? (guard.target ?? true) : null;
  }
  return guard;
}

/**
 * Decides in code whether a `propose_changes` result under an Update-the-sentence turn may land
 * (#4285):
 *   (a) the words of the cited sentence changed to non-empty prose;
 *   (b) nothing else in the Note changed (prefix and suffix of the cited Block are byte-equal,
 *       inline nodes outside the cited sentence are unchanged, and no other Block is touched);
 *   (c) the cited sentence carries a Citation on the Document's new version.
 */
export function acceptsUpdateCitation(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
): boolean {
  const guard = resolveGuard(rawGuard);
  if (guard === null) return true;
  if (guard === true) return acceptsLegacyWithoutTarget(afterBlocks, request);
  const found = findBlockById(afterBlocks, guard.blockId);
  if (!found) return false;
  const { element: targetEl, parent, index } = found;

  const targetAttr = readProposalAttribute(targetEl.getAttribute(PROPOSAL_ATTRIBUTE));
  let afterEl: Y.XmlElement = targetEl;
  const allowed = new Set<Y.XmlElement>([targetEl]);

  if (targetAttr?.request === request) {
    if (targetAttr.kind !== "delete") return false;
    const next = parent.toArray()[index + 1];
    if (!(next instanceof Y.XmlElement)) return false;
    const nextAttr = readProposalAttribute(next.getAttribute(PROPOSAL_ATTRIBUTE));
    if (nextAttr?.request !== request || nextAttr.kind !== "insert") return false;
    if (next.nodeName !== targetEl.nodeName) return false;
    if (
      targetEl.nodeName === "heading" &&
      targetEl.getAttribute("level") !== next.getAttribute("level")
    ) {
      return false;
    }
    afterEl = next;
    allowed.add(next);
  }

  if (hasOtherRequestProposal(afterBlocks, request, allowed)) return false;

  const beforeState = readBlock(targetEl, request, "before");
  const afterState = readBlock(afterEl, request, "after");
  if (afterEl === targetEl && !beforeState.hasRequestProposal && !afterState.hasRequestProposal) {
    return false;
  }

  // (b) Exact prefix and suffix byte-equality on the cited Block (ignoring inert U+2060 joiners).
  const expectedBefore = stripWordJoiners(guard.before);
  const expectedSentence = stripWordJoiners(guard.sentence);
  const expectedAfter = stripWordJoiners(guard.after);
  if (
    !beforeState.prose.startsWith(expectedBefore) ||
    !beforeState.prose.endsWith(expectedAfter) ||
    beforeState.prose.length < expectedBefore.length + expectedAfter.length
  ) {
    return false;
  }
  if (
    !afterState.prose.startsWith(expectedBefore) ||
    !afterState.prose.endsWith(expectedAfter) ||
    afterState.prose.length < expectedBefore.length + expectedAfter.length
  ) {
    return false;
  }

  const start = expectedBefore.length;
  const beforeEnd = beforeState.prose.length - expectedAfter.length;
  const afterEnd = afterState.prose.length - expectedAfter.length;

  const beforePrefixInlines = beforeState.inlines.filter((ref) => ref.offset <= start);
  const afterPrefixInlines = afterState.inlines.filter((ref) => ref.offset <= start);
  if (!sameInlineList(beforePrefixInlines, afterPrefixInlines, (ref) => ref.offset)) {
    return false;
  }
  const beforeSuffixInlines = beforeState.inlines.filter((ref) => ref.offset > beforeEnd);
  const afterSuffixInlines = afterState.inlines.filter((ref) => ref.offset > afterEnd);
  if (
    !sameInlineList(beforeSuffixInlines, afterSuffixInlines, (ref, isAfter) =>
      isAfter ? afterState.prose.length - ref.offset : beforeState.prose.length - ref.offset,
    )
  ) {
    return false;
  }

  // (a) Cited sentence words changed to non-empty prose relative to both press time and now
  // (no sentence splitting of new text).
  const newSentence = afterState.prose.slice(start, afterEnd);
  const normNew = normalizeWords(newSentence);
  const normOld = normalizeWords(expectedSentence);
  const normCurrent = normalizeWords(beforeState.prose.slice(start, beforeEnd));
  if (
    normNew === "" ||
    !HAS_WORD_CHAR.test(normNew) ||
    normNew === normOld ||
    normNew === normCurrent
  ) {
    return false;
  }

  // (c) Citation on the cited sentence points to the Document's new version.
  const sentenceCitations = afterState.citations.filter(
    (cite) => cite.offset > start && cite.offset <= afterEnd,
  );
  const hasNewVersionCitation = sentenceCitations.some(
    (cite) => cite.documentId === guard.documentId && cite.contentHash === guard.newContentHash,
  );
  if (!hasNewVersionCitation) return false;
  if (
    guard.citationId &&
    sentenceCitations.some(
      (cite) => cite.id === guard.citationId && cite.contentHash !== guard.newContentHash,
    )
  ) {
    return false;
  }

  return true;
}

/** Runs `onReject` when a committed `writeNamed` result violates Update-the-sentence rules (#4285). */
export function checkedUpdateCitation<T extends { changed: boolean } & WriteReport>(
  copy: Y.XmlFragment,
  wrote: T,
  options: { request: string; updateCitation?: UpdateCitationGuard },
  onReject: () => never,
): T {
  if (
    options.updateCitation &&
    wrote.changed &&
    !refusalOf(wrote) &&
    !acceptsUpdateCitation(copy, options.request, options.updateCitation)
  ) {
    onReject();
  }
  return wrote;
}
