import * as Y from "yjs";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { readProposalAttribute } from "../../shared/proposals";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import type { AgentWallContext } from "./namedReadRich";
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
} from "./updateCitationBlockRead";
import {
  citationBelongsToSpan,
  hasAffixes,
  namedWordsCandidates,
  sentenceAffixes,
} from "./updateCitationSpan";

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
  cannotCite = false,
  wallWriting?: AgentWallContext | null,
): UpdateCitationRefusal | null {
  return judgeUpdateCitation(afterBlocks, request, rawGuard, cannotCite, wallWriting).refusal;
}

type Affixes = { before: string; after: string };

interface UpdateCitationJudgement {
  refusal: UpdateCitationRefusal | null;
  /** The cited Block's prose kept around the rewrite it accepted. */
  affixes: Affixes | null;
  /** Accepted only within the words the program named, which reach past the app's own sentence. */
  byNamedWords: boolean;
}

const refused = (refusal: UpdateCitationRefusal | null): UpdateCitationJudgement => ({
  refusal,
  affixes: null,
  byNamedWords: false,
});

/**
 * A rewrite within the app's own sentence is accepted; one that fits only the words the program
 * named (a sentence the app split at an abbreviation, #4637) is accepted too, but
 * `updateCitationWaits` then holds it for the User, as those words may reach other sentences.
 */
function judgeUpdateCitation(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
  cannotCite: boolean,
  wallWriting?: AgentWallContext | null,
): UpdateCitationJudgement {
  const guard = resolveGuard(rawGuard);
  if (guard === null) return refused(null);
  if (guard === true) return refused(checkLegacyWithoutTarget(afterBlocks, request));
  const found = findBlockById(afterBlocks, guard.blockId);
  if (!found) return refused("agents.propose.updateCitationTargetGone");
  const { element: targetEl, parent, index } = found;

  const targetAttr = readProposalAttribute(targetEl.getAttribute(PROPOSAL_ATTRIBUTE));
  let afterEl: Y.XmlElement = targetEl;
  const allowed = new Set<Y.XmlElement>([targetEl]);

  if (targetAttr?.request === request) {
    if (targetAttr.kind !== "delete") return refused("agents.propose.updateCitationOutside");
    const next = parent.toArray()[index + 1];
    if (!(next instanceof Y.XmlElement)) return refused("agents.propose.updateCitationEmpty");
    const nextAttr = readProposalAttribute(next.getAttribute(PROPOSAL_ATTRIBUTE));
    if (nextAttr?.request !== request || nextAttr.kind !== "insert") {
      return refused("agents.propose.updateCitationEmpty");
    }
    if (next.nodeName !== targetEl.nodeName) return refused("agents.propose.updateCitationOutside");
    if (
      targetEl.nodeName === "heading" &&
      targetEl.getAttribute("level") !== next.getAttribute("level")
    ) {
      return refused("agents.propose.updateCitationOutside");
    }
    afterEl = next;
    allowed.add(next);
  }

  if (hasOtherRequestProposal(afterBlocks, request, allowed)) {
    return refused("agents.propose.updateCitationOutside");
  }

  const beforeState = readBlock(targetEl, request, "before", wallWriting);
  const afterState = readBlock(afterEl, request, "after", wallWriting);
  if (afterEl === targetEl && !beforeState.hasRequestProposal && !afterState.hasRequestProposal) {
    return refused("agents.propose.updateCitationUnchanged");
  }

  const own = sentenceAffixes(beforeState, guard);
  const judge = (affixes: Affixes) =>
    checkSpan(beforeState, afterState, guard, affixes, cannotCite);
  const ownRefusal = own ? judge(own) : "agents.propose.updateCitationTargetGone";
  if (own && ownRefusal === null) return { refusal: null, affixes: own, byNamedWords: false };
  let firstNamedRefusal: UpdateCitationRefusal | null = null;
  for (const named of namedWordsCandidates(beforeState, guard)) {
    const namedRefusal = judge(named);
    if (namedRefusal === null) return { refusal: null, affixes: named, byNamedWords: true };
    firstNamedRefusal ??= namedRefusal;
  }
  if (firstNamedRefusal && ownRefusal === "agents.propose.updateCitationOutside") {
    return refused(firstNamedRefusal);
  }
  return refused(ownRefusal);
}

/** Checks the rewrite against the cited Block's prose kept around it, `affixes`. */
function checkSpan(
  beforeState: BlockRead,
  afterState: BlockRead,
  guard: UpdateCitationTarget,
  affixes: Affixes,
  cannotCite: boolean,
): UpdateCitationRefusal | null {
  // (b) Exact prefix and suffix byte-equality on the cited Block against its current text.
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

  // Where no write can cite, the rewrite stands uncited for the User to check (#4392).
  if (cannotCite) return null;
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

/** Whether an accepted Update rewrote only within the program's named words, so it waits for the User. */
export function updateCitationWaits(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
  cannotCite = false,
  wallWriting?: AgentWallContext | null,
): boolean {
  const judged = judgeUpdateCitation(afterBlocks, request, rawGuard, cannotCite, wallWriting);
  return judged.refusal === null && judged.byNamedWords;
}

/** The cited Block's prose kept around an accepted Update, or null when there is none. */
export function updateCitationAffixes(
  afterBlocks: Y.XmlFragment,
  request: string,
  rawGuard: UpdateCitationGuard,
  cannotCite = false,
  wallWriting?: AgentWallContext | null,
): Affixes | null {
  return judgeUpdateCitation(afterBlocks, request, rawGuard, cannotCite, wallWriting).affixes;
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
  options: {
    request: string;
    updateCitation?: UpdateCitationGuard;
    cannotCite?: boolean;
    wallWriting?: AgentWallContext | null;
  },
  onReject: (reason: UpdateCitationRefusal) => never,
): T {
  if (options.updateCitation && !refusalOf(wrote)) {
    const refusal = checkUpdateCitation(
      copy,
      options.request,
      options.updateCitation,
      options.cannotCite,
      options.wallWriting,
    );
    if (refusal) onReject(refusal);
  }
  return wrote;
}
