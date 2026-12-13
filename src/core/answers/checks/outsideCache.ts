import type * as Y from "yjs";
import { noteChangeCount } from "../../../shared/memo";
import {
  type ResolvedWorkbookBasis,
  resolveBases,
  resolveBasesWithActiveSkips,
  type WorkbookBases,
} from "../../../shared/workbookTable";
import type { ClaimCheckAttributes } from "../../api";
import type { Reader } from "./standing";

const BASIS_CACHE_SIZE = 4;

/** Canonical string signature for a skip set; empty string for the common empty set. */
export function skippedSignature(skipped: ReadonlySet<string>): string {
  if (skipped.size === 0) return "";
  return JSON.stringify([...skipped].sort());
}

/**
 * Bounded per-`NoteRead` cache for `resolveBases` and `resolveBasesWithActiveSkips` (#4232).
 * Lives on the `NoteRead` object so any non-check edit invalidates it together with `noteReadOf`.
 */
export function createBasisCache(basesOf: () => WorkbookBases | undefined) {
  const bySkipped = new Map<string, ResolvedWorkbookBasis>();
  const byActive = new Map<string, ResolvedWorkbookBasis>();
  const put = (
    map: Map<string, ResolvedWorkbookBasis>,
    key: string,
    value: ResolvedWorkbookBasis,
  ) => {
    map.set(key, value);
    if (map.size > BASIS_CACHE_SIZE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  };
  return {
    resolve(skipped: ReadonlySet<string>): ResolvedWorkbookBasis | undefined {
      const bases = basesOf();
      if (!bases) return undefined;
      const key = skippedSignature(skipped);
      const hit = bySkipped.get(key);
      if (hit) return hit;
      const value = resolveBases(bases, skipped);
      put(bySkipped, key, value);
      return value;
    },
    resolveActive(activeSkippedItems: ReadonlySet<string>): ResolvedWorkbookBasis | undefined {
      const bases = basesOf();
      if (!bases) return undefined;
      const key = skippedSignature(activeSkippedItems);
      const hit = byActive.get(key);
      if (hit) return hit;
      const value = resolveBasesWithActiveSkips(bases, activeSkippedItems);
      put(byActive, key, value);
      return value;
    },
  };
}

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

type CarriedCheck = Pick<
  ClaimCheckAttributes,
  | "id"
  | "state"
  | "checkedAt"
  | "kept"
  | "reason"
  | "scope"
  | "versions"
  | "excluded"
  | "evidence"
  | "judgedWith"
  | "citedCaseFound"
  | "citedCaseUnchecked"
  | "figures"
  | "remainder"
  | "parts"
>;

const entrySignatures = new WeakMap<object, string>();

function checkEntrySignature(c: CarriedCheck): string {
  const cached = entrySignatures.get(c);
  if (cached !== undefined) return cached;
  const sig = JSON.stringify([
    c.id,
    c.state,
    c.checkedAt,
    c.kept ?? false,
    c.reason,
    c.scope,
    c.versions,
    c.excluded,
    c.evidence,
    c.judgedWith ?? null,
    c.citedCaseFound,
    c.citedCaseUnchecked,
    c.figures ?? null,
    c.remainder ?? null,
    c.parts ?? null,
  ]);
  entrySignatures.set(c, sig);
  return sig;
}

/**
 * Signature of a line's carried marks covering every field `claimCheckShown` reads (id, state,
 * checkedAt, kept, reason, scope, versions, excluded, evidence, judgedWith, cited-case flags,
 * figures, remainder, and parts).
 */
export function carriedMarkSignature(carried: readonly { check: CarriedCheck }[]): string {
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
