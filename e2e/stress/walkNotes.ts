/** Pure helpers for tracking stored Note changes and pre-quit checks in the seeded random walk. */

export interface OffscreenBeforeQuitMismatch {
  readonly mindId: string;
  readonly kept: string;
  readonly said: string;
}

/** A Note with at least this many non-space-trimmed characters is more than a few words. */
const SUBSTANTIAL_NOTE_CHARS = 20;

/** Whether every letter of `before` is still in `after`, in its order. */
export function onlyAdds(before: string, after: string): boolean {
  let at = 0;
  for (const letter of after) if (letter === before[at]) at += 1;
  return at === before.length;
}

/**
 * Picks every Note whose stored state digest differs from `knownDigests` or whose id is in
 * `forceIds`, comparing against what the core actually stores rather than throttled `updatedAt`.
 */
export function changedNoteIds(
  digests: readonly (readonly [string, string])[],
  knownDigests: ReadonlyMap<string, string>,
  forceIds: ReadonlySet<string> = new Set(),
): string[] {
  const changed: string[] = [];
  for (const [mindId, digest] of digests) {
    if (forceIds.has(mindId) || knownDigests.get(mindId) !== digest) changed.push(mindId);
  }
  return changed;
}

/** Off-screen Notes whose stored words differ from `words` in more than added characters. */
export function offscreenChangesNeedingSettle(
  stored: Readonly<Record<string, string>>,
  shownIds: ReadonlySet<string>,
  words: ReadonlyMap<string, string>,
): string[] {
  const changed: string[] = [];
  for (const [mindId, said] of Object.entries(stored)) {
    if (shownIds.has(mindId)) continue;
    const kept = words.get(mindId);
    if (kept !== undefined && kept !== said && !onlyAdds(kept, said)) changed.push(mindId);
  }
  return changed;
}

/**
 * Reconciles off-screen Notes right before quit so any missed or unexpected change is settled
 * there rather than misattributed to the restart, while updating `words` to pre-quit storage.
 * Even while settling after two equal reads, wiping a Note of more than a few words is reported.
 */
export function settleOffscreenBeforeQuit(args: {
  stored: Readonly<Record<string, string>>;
  shownIds: ReadonlySet<string>;
  words: Map<string, string>;
  settling: boolean;
  stoodStill: boolean;
}): OffscreenBeforeQuitMismatch[] {
  const mismatches: OffscreenBeforeQuitMismatch[] = [];
  for (const [mindId, said] of Object.entries(args.stored)) {
    if (args.shownIds.has(mindId)) continue;
    const kept = args.words.get(mindId);
    if (kept !== undefined && kept !== said && !onlyAdds(kept, said)) {
      const wiped = kept.trim().length >= SUBSTANTIAL_NOTE_CHARS && said.trim().length === 0;
      if (wiped || !(args.settling && args.stoodStill)) {
        mismatches.push({ mindId, kept, said });
      }
    }
    args.words.set(mindId, said);
  }
  return mismatches;
}
