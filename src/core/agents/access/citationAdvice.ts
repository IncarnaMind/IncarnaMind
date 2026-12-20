import type { LiveDocument } from "../../../shared/citations";
import type { CitationRecheck } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import {
  extractNearMalformedInner,
  formatNearCitationAdvice,
  formatOutOfRangeSentenceAdvice,
} from "../citationAdvice";
import type { AgentCitation } from "../citations";
import { type SentenceRef, sentenceRefTag } from "../inlineCitations";
import type { PassageHandleInfo } from "../passageCites";
import type { AccessStage3 } from "./base";
import type { createCitationCore } from "./citationCore";
import type { AdmittedPairing } from "./noteTypes";
import type { createAccessScope } from "./scope";

export type CitationAdvice = { text: string; documentId?: string };

export function createCitationAdvice(
  base: AccessStage3,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
) {
  const { conversationFiles, deps, passageCites, t } = base;
  const { findPassageInScope, passageReading, textBefore } = scopeMod;
  const { closestGiven, passageSnapshot, recheckKept, uniqueNearCitation } = citationCoreMod;
  const unknownTokenAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    token: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): CitationAdvice => {
    if (conversationFiles) return { text: t("agents.propose.citationUnknownFilesPath") };
    const near = uniqueNearCitation(pairing, inScope, live, token, recheck);
    return near
      ? { text: formatNearCitationAdvice(near, t), documentId: near.documentId }
      : { text: t("agents.propose.citationUnknownToken") };
  };
  const inspectedStandsAtPlace = (
    inspected: PassageHandleInfo | null,
    passage: WindowedPassage | null,
  ): boolean =>
    inspected !== null &&
    passage !== null &&
    (passage.contentHash === inspected.contentHash ||
      (inspected.place?.before !== undefined &&
        textBefore(passage.documentId, passage.contentHash)?.[passage.position] ===
          inspected.place.before));
  /**
   * The given handles one edit from an unknown one; else, for a sentence past its Passage's end,
   * how many it has; else the given handles two edits from it (#4131).
   */
  const nearOrOutOfRange = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
    inspected: PassageHandleInfo | null,
    passage: WindowedPassage | null,
  ): CitationAdvice => {
    const typed = sentenceRefTag(ref);
    const oneEdit = closestGiven(pairing, inScope, typed, 1);
    if (oneEdit) return oneEdit;
    if (inspected && passage && ref.index > inspected.sentenceCount) {
      return {
        text: formatOutOfRangeSentenceAdvice(
          ref.index,
          inspected.sentenceCount,
          passage.documentName,
          passageReading(passage).location,
          t,
        ),
        documentId: passage.documentId,
      };
    }
    return (
      closestGiven(pairing, inScope, typed) ?? { text: t("agents.propose.citationUnknownHandle") }
    );
  };
  const unknownHandleAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    ref: SentenceRef,
  ): CitationAdvice => {
    if (conversationFiles) return { text: t("agents.propose.citationUnknownFilesPath") };
    if (ref.passageNumber !== undefined && ref.check !== undefined) {
      const inspected = passageCites.inspectNumber(pairing.id, ref.passageNumber, (id, place) =>
        passageSnapshot(pairing, inScope, id, place),
      );
      const passage = inspected ? findPassageInScope(pairing, inScope, inspected.passageId) : null;
      if (inspected && (!passage || deps.notCited(passage.passageId))) {
        return { text: t("agents.propose.citationUnknownHandle") };
      }
      const inScopeInspected =
        inspected &&
        passage &&
        inspected.sentenceCount > 0 &&
        inspectedStandsAtPlace(inspected, passage)
          ? inspected
          : null;
      // Suppress advice for exact handles of out-of-scope, revoked, not-cited, or changed Passages,
      // but never suppress out-of-range advice for an unissued sentence index on a live in-scope Passage.
      if (
        (!inScopeInspected || ref.index <= inScopeInspected.sentenceCount) &&
        passageCites.ownsExactShortHandle(pairing.id, ref.passageNumber, ref.index, ref.check)
      ) {
        return { text: t("agents.propose.citationUnknownHandle") };
      }
      return nearOrOutOfRange(pairing, inScope, ref, inScopeInspected, passage);
    }
    const inspected = passageCites.inspectHandle(pairing.id, ref.handle, (id, place) =>
      passageSnapshot(pairing, inScope, id, place),
    );
    const passage = inspected ? findPassageInScope(pairing, inScope, inspected.passageId) : null;
    if (inspected && (!passage || deps.notCited(passage.passageId))) {
      return { text: t("agents.propose.citationUnknownHandle") };
    }
    const inScopeInspected =
      inspected &&
      passage &&
      inspected.sentenceCount > 0 &&
      inspectedStandsAtPlace(inspected, passage)
        ? inspected
        : null;
    return nearOrOutOfRange(pairing, inScope, ref, inScopeInspected, passage);
  };
  const malformedTagAdvice = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    live: readonly LiveDocument[],
    raw: string,
    recheck: (kept: AgentCitation) => CitationRecheck = recheckKept,
  ): CitationAdvice => {
    if (conversationFiles) return { text: t("agents.propose.citationUnknownFilesPath") };
    const given = closestGiven(pairing, inScope, raw);
    if (given) return given;
    const inner = extractNearMalformedInner(raw);
    if (inner !== null && !inner.startsWith(":") && !inner.includes(".")) {
      const near = uniqueNearCitation(pairing, inScope, live, inner, recheck);
      if (near) return { text: formatNearCitationAdvice(near, t), documentId: near.documentId };
    }
    return { text: t("agents.propose.citationMalformed") };
  };
  return {
    unknownTokenAdvice,
    inspectedStandsAtPlace,
    nearOrOutOfRange,
    unknownHandleAdvice,
    malformedTagAdvice,
  };
}
