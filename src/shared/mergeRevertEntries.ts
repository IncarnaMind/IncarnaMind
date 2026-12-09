import type { AppliedBlockRevertEntry, FragmentBlockSnapshot } from "./appliedBlockRevert";
import { snapshotHash } from "./xmlBlockSnapshot";

const MAX_REVERT_JSON = 524_288;

/**
 * Composes two sequential block-level revert diffs from one AI turn so persisted Undo only ever
 * touches blocks modified by the turn's own requests (#4272). Rebases deletion anchors against
 * earlier deletions in the same turn so Undo restores blocks in their original order.
 */
export function mergeRevertEntries(
  earlier: readonly AppliedBlockRevertEntry[] | undefined,
  later: readonly AppliedBlockRevertEntry[] | undefined,
  currentAfter?: ReadonlyMap<string, FragmentBlockSnapshot>,
): AppliedBlockRevertEntry[] | undefined {
  if (!earlier || !later) return undefined;
  const byId = new Map<string, AppliedBlockRevertEntry>();
  for (const entry of earlier) {
    if (entry.afterHash !== null && currentAfter) {
      const live = currentAfter.get(entry.id)?.snapshot;
      if (live) {
        byId.set(entry.id, { ...entry, afterHash: snapshotHash(live) });
        continue;
      }
    }
    byId.set(entry.id, entry);
  }
  const rebaseDeleted = (entry: AppliedBlockRevertEntry): AppliedBlockRevertEntry => {
    if (entry.afterHash !== null) return entry;
    let { prevBlockId, nextBlockId } = entry;
    for (const prior of byId.values()) {
      if (prior.id === entry.id || prior.afterHash !== null) continue;
      if (prior.nextBlockId === entry.id) prevBlockId = prior.id;
      if (prior.prevBlockId === entry.id) nextBlockId = prior.id;
    }
    return { ...entry, prevBlockId, nextBlockId };
  };
  for (const entry of later) {
    const prev = byId.get(entry.id);
    if (!prev) {
      byId.set(entry.id, rebaseDeleted(entry));
      continue;
    }
    if (
      (prev.before === null && entry.afterHash === null) ||
      (prev.before !== null &&
        entry.afterHash !== null &&
        snapshotHash(prev.before) === entry.afterHash)
    ) {
      byId.delete(entry.id);
      continue;
    }
    byId.set(
      entry.id,
      rebaseDeleted({
        id: entry.id,
        before: prev.before,
        afterHash: entry.afterHash,
        prevBlockId: prev.prevBlockId,
        nextBlockId: prev.nextBlockId,
      }),
    );
  }
  const merged = [...byId.values()];
  if (merged.length === 0) return undefined;
  if (JSON.stringify(merged).length > MAX_REVERT_JSON) return undefined;
  return merged;
}
