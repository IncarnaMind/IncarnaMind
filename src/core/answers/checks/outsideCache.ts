import type * as Y from "yjs";
import { noteChangeCount } from "../../../shared/memo";
import type { ClaimCheckAttributes } from "../../api";
import type { Reader } from "./standing";
import { createBasisCache, skippedSignature } from "./standingCache";

export { createBasisCache, skippedSignature };

/**
 * Deterministic key capturing every input `readingOf` / `claimCheckShown` depends on (#4232).
 * Returns `null` if non-empty `footing` is supplied so callers fall back to uncached evaluation.
 */
export function readerSignature(reader: Reader | null): string | null {
  if (reader === null) return "null";
  if (reader.footing && (reader.footing === "not-yet-known" || reader.footing.size > 0))
    return null;
  const reach = reader.reach === null ? "*" : [...reader.reach].sort().join(",");
  const versions =
    reader.versions === null
      ? "null"
      : [...reader.versions.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, hash]) => `${id}=${hash}`)
          .join(",");
  return [reader.folderId ?? "", reader.title, JSON.stringify(reader.scope), reach, versions].join(
    "\u0002",
  );
}

export interface VerifiedStanding {
  readonly sig: string;
  readonly settled: boolean;
}

const entrySignatures = new WeakMap<object, string>();

/**
 * Serialized signature of one carried mark, cached by object identity in `entrySignatures`.
 * Callers must never mutate a mark object after it is read, because the cache is keyed on the
 * object itself and would return the pre-mutation signature.
 */
function checkEntrySignature(c: ClaimCheckAttributes): string {
  const cached = entrySignatures.get(c);
  if (cached !== undefined) return cached;
  const sig = JSON.stringify(c);
  entrySignatures.set(c, sig);
  return sig;
}

/** Signature of a line's carried marks: serializes each mark whole so any field change invalidates it. */
export function carriedMarkSignature(carried: readonly { check: ClaimCheckAttributes }[]): string {
  if (carried.length === 0) return "";
  if (carried.length === 1) {
    const c = carried[0]?.check;
    return c ? checkEntrySignature(c) : "";
  }
  return carried.map(({ check }) => checkEntrySignature(check)).join("\u0001");
}

interface Slot {
  doc: Y.Doc;
  key: string;
  verified: Map<string, VerifiedStanding>;
}

/**
 * Per-`CheckShare` cache of landed line IDs already verified to stand under `(noteChanges, skipped,
 * reader)` (#4232). Keeps separate slots for `reader === null` (`progress`) and non-null `reader`
 * (`land` / `task`) so progress reads do not evict the scoped reader's verified set.
 */
export function createShareStandingCache() {
  const byShare = new WeakMap<object, { nullSlot?: Slot; readerSlot?: Slot }>();
  return {
    verifiedFor(
      share: object | undefined,
      blocks: Y.XmlFragment,
      skipped: ReadonlySet<string>,
      reader: Reader | null,
    ): Map<string, VerifiedStanding> | null {
      if (!share) return null;
      const doc = blocks.doc;
      if (!doc) return null;
      const changes = noteChangeCount(blocks);
      if (changes < 0) return null;
      const rSig = readerSignature(reader);
      if (rSig === null) return null;
      const key = `${changes}\u0001${skippedSignature(skipped)}\u0001${rSig}`;
      let slots = byShare.get(share);
      if (!slots) {
        slots = {};
        byShare.set(share, slots);
      }
      const slotName = reader === null ? "nullSlot" : "readerSlot";
      const existing = slots[slotName];
      if (existing?.doc === doc && existing.key === key) return existing.verified;
      const fresh: Slot = { doc, key, verified: new Map() };
      slots[slotName] = fresh;
      return fresh.verified;
    },
  };
}
