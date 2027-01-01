/** Pure helpers for tracking stored Note changes and pre-quit checks in the seeded random walk. */

export interface StoredMindState {
  readonly mindId: string;
  readonly state: Uint8Array;
}

export interface ChangedNoteState {
  readonly mindId: string;
  readonly digest: string;
  readonly state: Uint8Array;
}

export interface OffscreenBeforeQuitMismatch {
  readonly mindId: string;
  readonly kept: string;
  readonly said: string;
}

/** Whether every letter of `before` is still in `after`, in its order. */
export function onlyAdds(before: string, after: string): boolean {
  let at = 0;
  for (const letter of after) if (letter === before[at]) at += 1;
  return at === before.length;
}

/** SHA-256 hex digest of a Note's stored Yjs document state bytes. */
export async function digestStoredState(state: Uint8Array): Promise<string> {
  const raw = await crypto.subtle.digest("SHA-256", state.slice());
  return Array.from(new Uint8Array(raw), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Selects every Note whose stored state bytes differ from `knownDigests` or whose id is in
 * `forceIds`, comparing against what the core actually stores rather than throttled `updatedAt`.
 */
export async function findChangedNoteStates(
  contents: readonly StoredMindState[],
  knownDigests: ReadonlyMap<string, string>,
  forceIds: ReadonlySet<string> = new Set(),
): Promise<ChangedNoteState[]> {
  const changed: ChangedNoteState[] = [];
  for (const { mindId, state } of contents) {
    const digest = await digestStoredState(state);
    if (forceIds.has(mindId) || knownDigests.get(mindId) !== digest) {
      changed.push({ mindId, digest, state });
    }
  }
  return changed;
}

/**
 * Reconciles off-screen Notes right before quit so any missed or unexpected change is settled
 * there rather than misattributed to the restart, while updating `words` to pre-quit storage.
 */
export function settleOffscreenBeforeQuit(args: {
  stored: Readonly<Record<string, string>>;
  shownIds: ReadonlySet<string>;
  words: Map<string, string>;
  settling: boolean;
}): OffscreenBeforeQuitMismatch[] {
  const mismatches: OffscreenBeforeQuitMismatch[] = [];
  for (const [mindId, said] of Object.entries(args.stored)) {
    if (args.shownIds.has(mindId)) continue;
    const kept = args.words.get(mindId);
    if (kept !== undefined && kept !== said && !onlyAdds(kept, said) && !args.settling) {
      mismatches.push({ mindId, kept, said });
    }
    args.words.set(mindId, said);
  }
  return mismatches;
}
