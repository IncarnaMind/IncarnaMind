import { type InlineScanOptions, type SentenceRef, sentenceRefKey } from "./inlineCitations";
import type {
  PassageCiteResolve,
  PassageHandleInfo,
  PassagePlace,
  PassageTextSnapshot,
} from "./passageCites";

export interface CodeSpanOwnershipDeps {
  pairingId: string;
  inScope: ReadonlySet<string>;
  resolveHandle: (ref: SentenceRef) => PassageCiteResolve;
  handledPassage: (
    looked: Extract<PassageCiteResolve, { status: "ok" }>,
  ) => { passageId: string } | "changed" | null;
  passageCites: {
    inspectNumber: (
      pairingId: string,
      passageNumber: number,
      passageOf: (id: string, place?: PassagePlace) => PassageTextSnapshot | null,
    ) => PassageHandleInfo | null;
    inspectHandle: (
      pairingId: string,
      handle: string,
      passageOf: (id: string, place?: PassagePlace) => PassageTextSnapshot | null,
    ) => PassageHandleInfo | null;
    ownsExactShortHandle: (
      pairingId: string,
      passageNumber: number,
      index: number,
      check: string,
    ) => boolean;
  };
  snapshot: (id: string, place?: PassagePlace) => PassageTextSnapshot | null;
  findPassageInScope: (passageId: string) => { passageId: string } | null;
  isNotCitedPlace: (passageId: string, place?: PassagePlace) => boolean;
  notCited: (passageId: string) => boolean;
}

/**
 * Shared ownership predicate for inline code spans (#4380, #4383): allows live given handles,
 * handles whose in-scope Passage changed, out-of-range/wrong-check refs on a live in-scope Passage
 * given to this pairing, and live in-scope Passage quote refs.
 */
export function buildCodeSpanScanOptions(deps: CodeSpanOwnershipDeps): InlineScanOptions {
  const local = new Map<string, boolean>();
  const changedInScope = (passageId: string, place?: PassagePlace): boolean => {
    if (!place || !deps.inScope.has(place.documentId)) return false;
    return !deps.isNotCitedPlace(passageId, place);
  };
  const checkHandle = (ref: SentenceRef): boolean => {
    const looked = deps.resolveHandle(ref);
    if (looked.status === "ok") {
      const found = deps.handledPassage(looked);
      if (found === "changed") return changedInScope(looked.passageId, looked.place);
      if (found === null) return false;
      return !deps.isNotCitedPlace(found.passageId, looked.place);
    }
    if (looked.status === "changed") return changedInScope(looked.passageId, looked.place);
    // A short handle counts as given only when its exact check letters were issued to this pairing
    // (#4383): wrong-letter examples on a held passage number stay literal code.
    if (ref.passageNumber !== undefined) {
      if (
        !ref.check ||
        !deps.passageCites.ownsExactShortHandle(
          deps.pairingId,
          ref.passageNumber,
          ref.index,
          ref.check,
        )
      ) {
        return false;
      }
      const inspected = deps.passageCites.inspectNumber(
        deps.pairingId,
        ref.passageNumber,
        deps.snapshot,
      );
      if (!inspected) return false;
      const passage = deps.findPassageInScope(inspected.passageId);
      if (!passage) return false;
      return !deps.isNotCitedPlace(passage.passageId, inspected.place);
    }
    const inspected = deps.passageCites.inspectHandle(deps.pairingId, ref.handle, deps.snapshot);
    if (!inspected) return false;
    const passage = deps.findPassageInScope(inspected.passageId);
    if (!passage) return false;
    return !deps.isNotCitedPlace(passage.passageId, inspected.place);
  };
  return {
    isGivenCodeSpanHandle: (ref) => {
      const key = `sent:${sentenceRefKey(ref)}`;
      const hit = local.get(key);
      if (hit !== undefined) return hit;
      const allow = checkHandle(ref);
      local.set(key, allow);
      return allow;
    },
    isGivenCodeSpanPassage: (ref) => {
      const key = `passage-ref:${ref}`;
      const hit = local.get(key);
      if (hit !== undefined) return hit;
      const passage = deps.findPassageInScope(ref);
      const ok = passage !== null && !deps.notCited(passage.passageId);
      local.set(key, ok);
      return ok;
    },
  };
}
