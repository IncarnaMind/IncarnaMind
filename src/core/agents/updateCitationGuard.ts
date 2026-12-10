import * as Y from "yjs";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { readProposalAttribute } from "../../shared/proposals";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { invalidNoteWrite } from "./noteWriteRefusal";
import {
  type CitationInfo,
  findBlockById,
  hasOtherRequestProposal,
  type InlineRef,
  normalizeWords,
  readBlock,
  stripBracketJoiners,
} from "./updateCitationBlockRead";

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

function sameInlineList(
  before: readonly InlineRef[],
  after: readonly InlineRef[],
  measure: (ref: InlineRef, isAfter: boolean) => number,
): boolean {
  return (
    before.length === after.length &&
    before.every((a, i) => {
      const b = after[i];
      return (
        b !== undefined && measure(a, false) === measure(b, true) && a.signature === b.signature
      );
    })
  );
}

const hasAffixes = (prose: string, before: string, after: string): boolean =>
  prose.startsWith(before) && prose.endsWith(after) && prose.length >= before.length + after.length;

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

  // (b) Exact prefix and suffix byte-equality on the cited Block (ignoring core's bracket joiner).
  const expectedBefore = stripBracketJoiners(guard.before);
  const expectedAfter = stripBracketJoiners(guard.after);
  if (
    !hasAffixes(beforeState.prose, expectedBefore, expectedAfter) ||
    !hasAffixes(afterState.prose, expectedBefore, expectedAfter)
  ) {
    return false;
  }

  const start = expectedBefore.length;
  const beforeEnd = beforeState.prose.length - expectedAfter.length;
  const afterEnd = afterState.prose.length - expectedAfter.length;

  if (
    !sameInlineList(
      beforeState.inlines.filter((ref) => ref.offset <= start),
      afterState.inlines.filter((ref) => ref.offset <= start),
      (ref) => ref.offset,
    ) ||
    !sameInlineList(
      beforeState.inlines.filter((ref) => ref.offset > beforeEnd),
      afterState.inlines.filter((ref) => ref.offset > afterEnd),
      (ref, isAfter) => (isAfter ? afterState.prose.length : beforeState.prose.length) - ref.offset,
    )
  ) {
    return false;
  }

  // (a) Cited sentence words changed to non-empty prose relative to both press time and now
  // (no sentence splitting of new text).
  const normNew = normalizeWords(afterState.prose.slice(start, afterEnd));
  if (
    normNew === "" ||
    !HAS_WORD_CHAR.test(normNew) ||
    normNew === normalizeWords(guard.sentence) ||
    normNew === normalizeWords(beforeState.prose.slice(start, beforeEnd))
  ) {
    return false;
  }

  // (c) Citation on the cited sentence points to the Document's new version, and the stale
  // Citation it replaced is gone (also when the older Citation carries no id).
  const sentenceCitations = afterState.citations.filter(
    (cite) => cite.offset > start && cite.offset <= afterEnd,
  );
  if (
    !sentenceCitations.some(
      (cite) => cite.documentId === guard.documentId && cite.contentHash === guard.newContentHash,
    )
  ) {
    return false;
  }
  const isStaleTarget = (cite: CitationInfo) =>
    cite.documentId === guard.documentId && cite.contentHash !== guard.newContentHash;
  const beforeStale = beforeState.citations.filter(
    (cite) => cite.offset > start && cite.offset <= beforeEnd && isStaleTarget(cite),
  ).length;
  if (beforeStale > 0 && sentenceCitations.filter(isStaleTarget).length >= beforeStale) {
    return false;
  }
  return !(
    guard.citationId &&
    sentenceCitations.some(
      (cite) => cite.id === guard.citationId && cite.contentHash !== guard.newContentHash,
    )
  );
}

/** Refuses any write outside the pressed Note while the conversation runs an Update-the-sentence turn. */
export function assertUpdateCitationScope(
  grant: { kind: string; front?: { mindId: string; purpose?: NoteRequestPurpose } } | undefined,
  effects: readonly { action: string; scope: { kind: string; mindId?: string } }[] | string,
  t: (key: MessageKey, params?: MessageParams) => string,
): void {
  if (grant?.kind !== "conversation" || grant.front?.purpose?.kind !== "update-citation") return;
  const frontMindId = grant.front.mindId;
  const outside =
    typeof effects === "string"
      ? effects.trim() !== frontMindId
      : effects.some(
          (effect) =>
            effect.action === "write" &&
            (effect.scope.kind !== "mind" || effect.scope.mindId?.trim() !== frontMindId),
        );
  if (outside) throw invalidNoteWrite(t, "invalid", "agents.propose.updateCitationNoDelete");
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
