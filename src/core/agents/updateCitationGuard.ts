import * as Y from "yjs";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { readProposalAttribute } from "../../shared/proposals";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { invalidNoteWrite } from "./noteWriteRefusal";
import {
  type BlockRead,
  type CitationInfo,
  findBlockById,
  hasOtherRequestProposal,
  type InlineRef,
  normalizeWords,
  readBlock,
  stripBracketJoiners,
} from "./updateCitationBlockRead";

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

export type UpdateCitationRefusal =
  | "agents.propose.updateCitationOtherNote"
  | "agents.propose.updateCitationTargetGone"
  | "agents.propose.updateCitationEmpty"
  | "agents.propose.updateCitationOutside"
  | "agents.propose.updateCitationUnchanged"
  | "agents.propose.updateCitationNeedNewCite";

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

export function citationBelongsToSpan(
  cite: CitationInfo,
  start: number,
  end: number,
  leadingStart: boolean,
): boolean {
  return (leadingStart ? cite.offset >= start : cite.offset > start) && cite.offset <= end;
}

export function resolveCurrentAffixes(
  beforeState: BlockRead,
  guard: UpdateCitationTarget,
): { before: string; after: string } | null {
  const expectedBefore = stripBracketJoiners(guard.before);
  const expectedSentence = stripBracketJoiners(guard.sentence);
  const expectedAfter = stripBracketJoiners(guard.after);
  if (
    !guard.beforeClipped &&
    !guard.afterClipped &&
    hasAffixes(beforeState.prose, expectedBefore, expectedAfter)
  ) {
    return { before: expectedBefore, after: expectedAfter };
  }
  if (expectedSentence === "") return null;
  const allMatches: number[] = [];
  const anchored: number[] = [];
  let from = 0;
  while (from <= beforeState.prose.length - expectedSentence.length) {
    const idx = beforeState.prose.indexOf(expectedSentence, from);
    if (idx === -1) break;
    allMatches.push(idx);
    const beforeOk =
      !guard.beforeClipped || beforeState.prose.slice(0, idx).endsWith(expectedBefore);
    const afterOk =
      !guard.afterClipped ||
      beforeState.prose.slice(idx + expectedSentence.length).startsWith(expectedAfter);
    if (beforeOk && afterOk) anchored.push(idx);
    from = idx + 1;
  }
  // Always validate that the matched sentence still carries the original target Citation
  // (even when only one text match remains, so deleting the cited copy can't redirect to another).
  const byIdentity = (list: readonly number[]) =>
    list.filter((idx) => {
      const leading = idx === 0 || beforeState.prose[idx - 1] === "\n";
      const end = idx + expectedSentence.length;
      return beforeState.citations.some(
        (cite) =>
          citationBelongsToSpan(cite, idx, end, leading) &&
          (guard.citationId
            ? cite.id === guard.citationId
            : cite.documentId === guard.documentId && cite.contentHash !== guard.newContentHash),
      );
    });
  let matched = byIdentity(anchored);
  if (matched.length === 0 && (guard.beforeClipped || guard.afterClipped) && guard.citationId) {
    matched = byIdentity(allMatches);
  }
  if (matched.length !== 1) return null;
  const idx = matched[0];
  if (idx === undefined) return null;
  return {
    before: beforeState.prose.slice(0, idx),
    after: beforeState.prose.slice(idx + expectedSentence.length),
  };
}

function checkLegacyWithoutTarget(
  afterBlocks: Y.XmlFragment,
  request: string,
): UpdateCitationRefusal | null {
  let sawRewrite = false;
  const walk = (parent: Y.XmlFragment | Y.XmlElement): UpdateCitationRefusal | null => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (attr?.request === request && attr.kind === "delete") {
        return "agents.propose.updateCitationEmpty";
      }
      const before = readBlock(child, request, "before");
      const after = readBlock(child, request, "after");
      if (before.hasRequestProposal || after.hasRequestProposal) {
        const normAfter = normalizeWords(after.prose);
        if (normAfter === "" || !HAS_WORD_CHAR.test(normAfter)) {
          return "agents.propose.updateCitationEmpty";
        }
        if (normAfter === normalizeWords(before.prose)) {
          return "agents.propose.updateCitationUnchanged";
        }
        sawRewrite = true;
      }
      const nested = walk(child);
      if (nested) return nested;
    }
    return null;
  };
  const err = walk(afterBlocks);
  if (err) return err;
  return sawRewrite ? null : "agents.propose.updateCitationUnchanged";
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
 * Checks in code whether a `propose_changes` result under an Update-the-sentence turn may land
 * (#4285, #4292), returning the exact refusal key for the violated rule or `null` when accepted:
 *   (a) the words of the cited sentence changed to non-empty prose;
 *   (b) nothing else in the Note changed (prefix and suffix of the cited Block are byte-equal,
 *       inline nodes outside the cited sentence are unchanged, and no other Block is touched);
 *   (c) the cited sentence carries a Citation on the Document's new version.
 */
export function checkUpdateCitation(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
  citesFromCheck = false,
): UpdateCitationRefusal | null {
  const guard = resolveGuard(rawGuard);
  if (guard === null) return null;
  if (guard === true) return checkLegacyWithoutTarget(afterBlocks, request);
  const found = findBlockById(afterBlocks, guard.blockId);
  if (!found) return "agents.propose.updateCitationTargetGone";
  const { element: targetEl, parent, index } = found;

  const targetAttr = readProposalAttribute(targetEl.getAttribute(PROPOSAL_ATTRIBUTE));
  let afterEl: Y.XmlElement = targetEl;
  const allowed = new Set<Y.XmlElement>([targetEl]);

  if (targetAttr?.request === request) {
    if (targetAttr.kind !== "delete") return "agents.propose.updateCitationOutside";
    const next = parent.toArray()[index + 1];
    if (!(next instanceof Y.XmlElement)) return "agents.propose.updateCitationEmpty";
    const nextAttr = readProposalAttribute(next.getAttribute(PROPOSAL_ATTRIBUTE));
    if (nextAttr?.request !== request || nextAttr.kind !== "insert") {
      return "agents.propose.updateCitationEmpty";
    }
    if (next.nodeName !== targetEl.nodeName) return "agents.propose.updateCitationOutside";
    if (
      targetEl.nodeName === "heading" &&
      targetEl.getAttribute("level") !== next.getAttribute("level")
    ) {
      return "agents.propose.updateCitationOutside";
    }
    afterEl = next;
    allowed.add(next);
  }

  if (hasOtherRequestProposal(afterBlocks, request, allowed)) {
    return "agents.propose.updateCitationOutside";
  }

  const beforeState = readBlock(targetEl, request, "before");
  const afterState = readBlock(afterEl, request, "after");
  if (afterEl === targetEl && !beforeState.hasRequestProposal && !afterState.hasRequestProposal) {
    return "agents.propose.updateCitationUnchanged";
  }

  // (b) Exact prefix and suffix byte-equality on the cited Block against its current text.
  const affixes = resolveCurrentAffixes(beforeState, guard);
  if (!affixes) return "agents.propose.updateCitationTargetGone";
  const { before: actualBefore, after: actualAfter } = affixes;
  if (!hasAffixes(afterState.prose, actualBefore, actualAfter)) {
    const afterNorm = normalizeWords(afterState.prose);
    return afterNorm === "" || afterNorm === normalizeWords(`${actualBefore}${actualAfter}`)
      ? "agents.propose.updateCitationEmpty"
      : "agents.propose.updateCitationOutside";
  }

  const start = actualBefore.length;
  const beforeEnd = beforeState.prose.length - actualAfter.length;
  const afterEnd = afterState.prose.length - actualAfter.length;
  const isStaleTarget = (cite: CitationInfo) =>
    cite.documentId === guard.documentId && cite.contentHash !== guard.newContentHash;
  const leadingStart = start === 0 || actualBefore.endsWith("\n");

  if (
    !sameInlineList(
      beforeState.inlines.filter((ref) =>
        leadingStart ? ref.offset < start : ref.offset <= start,
      ),
      afterState.inlines.filter((ref) => (leadingStart ? ref.offset < start : ref.offset <= start)),
      (ref) => ref.offset,
    ) ||
    !sameInlineList(
      beforeState.inlines.filter((ref) => ref.offset > beforeEnd),
      afterState.inlines.filter((ref) => ref.offset > afterEnd),
      (ref, isAfter) => (isAfter ? afterState.prose.length : beforeState.prose.length) - ref.offset,
    )
  ) {
    return "agents.propose.updateCitationOutside";
  }

  // (a) Cited sentence words changed to non-empty prose relative to both press time and now.
  const normNew = normalizeWords(afterState.prose.slice(start, afterEnd));
  if (normNew === "" || !HAS_WORD_CHAR.test(normNew)) {
    return "agents.propose.updateCitationEmpty";
  }
  if (
    normNew === normalizeWords(guard.sentence) ||
    normNew === normalizeWords(beforeState.prose.slice(start, beforeEnd))
  ) {
    return "agents.propose.updateCitationUnchanged";
  }

  // Where no write can cite, the Check that follows the rewrite cites the new version (#4392).
  if (citesFromCheck) return null;
  // (c) Citation on the cited sentence points to the Document's new version, and the stale
  // Citation it replaced is gone (also when the older Citation carries no id).
  const sentenceCitations = afterState.citations.filter((cite) =>
    citationBelongsToSpan(cite, start, afterEnd, leadingStart),
  );
  if (
    !sentenceCitations.some(
      (cite) => cite.documentId === guard.documentId && cite.contentHash === guard.newContentHash,
    )
  ) {
    return "agents.propose.updateCitationNeedNewCite";
  }
  const beforeStale = beforeState.citations.filter(
    (cite) => citationBelongsToSpan(cite, start, beforeEnd, leadingStart) && isStaleTarget(cite),
  ).length;
  if (beforeStale > 0 && sentenceCitations.filter(isStaleTarget).length >= beforeStale) {
    return "agents.propose.updateCitationNeedNewCite";
  }
  if (
    guard.citationId &&
    sentenceCitations.some(
      (cite) => cite.id === guard.citationId && cite.contentHash !== guard.newContentHash,
    )
  ) {
    return "agents.propose.updateCitationNeedNewCite";
  }
  return null;
}

export function acceptsUpdateCitation(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
): boolean {
  return checkUpdateCitation(afterBlocks, request, rawGuard) === null;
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
  if (outside) throw invalidNoteWrite(t, "invalid", "agents.propose.updateCitationOtherNote");
}

/** Runs `onReject` with the violated rule's key when `writeNamed` violates Update-the-sentence rules (#4285, #4292). */
export function checkedUpdateCitation<T extends { changed: boolean } & WriteReport>(
  copy: Y.XmlFragment,
  wrote: T,
  options: { request: string; updateCitation?: UpdateCitationGuard; citesFromCheck?: boolean },
  onReject: (reason: UpdateCitationRefusal) => never,
): T {
  if (options.updateCitation && wrote.changed && !refusalOf(wrote)) {
    const refusal = checkUpdateCitation(
      copy,
      options.request,
      options.updateCitation,
      options.citesFromCheck,
    );
    if (refusal) onReject(refusal);
  }
  return wrote;
}
