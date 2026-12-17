export interface ConversationFilesOwner {
  readonly mindId: string;
  readonly pairingId: string;
}

/**
 * The layout running in a conversation (#4392): what it lays out once its inputs are gathered,
 * and the removal that stopped it, if one did.
 */
export interface RunningLayout extends ConversationFilesOwner {
  documentIds: ReadonlySet<string> | null;
  mindIds: ReadonlySet<string> | null;
  stopped: boolean;
  stoppedBy: WaitingRemoval | null;
}

/** A removal waiting for its turn in a conversation's lane (#4392). */
export interface WaitingRemoval {
  /** Whether it takes away a copy on disk or something the layout lays out. */
  readonly takesAway: (layout: RunningLayout) => boolean;
  /** Whether the layout's program may still read a Document or Note, asked when it is called. */
  readonly readable: (
    layout: RunningLayout,
  ) => (item: { readonly documentId?: string; readonly mindId?: string }) => boolean;
}

/**
 * Every conversation with copies on disk or a layout queued or running, whether it has a row or
 * was only typed into, the Note and program it was laid out for, and its lane (#4392). Every
 * operation on one conversation's folder, plan or entry runs in its lane, in the order it was
 * asked for, and decides from what it finds when its turn comes. A clear also cancels each
 * layout asked for before it, so one running ahead stops instead of making the clear wait.
 */
export function createConversationFilesRegistry() {
  const owners = new Map<string, ConversationFilesOwner>();
  const generations = new Map<string, number>();
  const lanes = new Map<string, Promise<void>>();
  const running = new Map<string, RunningLayout>();
  const removals = new Map<string, Set<WaitingRemoval>>();
  const generation = (id: string): number => generations.get(id) ?? 0;

  return {
    generation,

    own(id: string, owner: ConversationFilesOwner): void {
      owners.set(id, owner);
    },

    /** Only a clear's own job, in the conversation's lane, forgets it. */
    disown(id: string): void {
      owners.delete(id);
    },

    isOwned(id: string): boolean {
      return owners.has(id);
    },

    /** Cancels every layout asked for so far. */
    cancel(id: string): void {
      generations.set(id, generation(id) + 1);
    },

    startRun(id: string, owner: ConversationFilesOwner): RunningLayout {
      const run: RunningLayout = {
        ...owner,
        documentIds: null,
        mindIds: null,
        stopped: false,
        stoppedBy: null,
      };
      running.set(id, run);
      return run;
    },

    /** Holds a removal until its turn in the lane; returns what ends the wait. */
    removalWaits(id: string, removal: WaitingRemoval): () => void {
      const waiting = removals.get(id) ?? new Set<WaitingRemoval>();
      waiting.add(removal);
      removals.set(id, waiting);
      return () => {
        waiting.delete(removal);
        if (waiting.size === 0 && removals.get(id) === waiting) removals.delete(id);
      };
    },

    /**
     * Stops a layout that knows what it lays out when a removal waiting behind it takes from it,
     * so the removal never waits for that layout to end.
     */
    stopIfTaken(id: string, run: RunningLayout): void {
      if (run.stopped || run.documentIds === null) return;
      for (const removal of removals.get(id) ?? []) {
        if (!removal.takesAway(run)) continue;
        run.stopped = true;
        run.stoppedBy = removal;
        return;
      }
    },

    endRun(id: string, run: RunningLayout): void {
      if (running.get(id) === run) running.delete(id);
    },

    running: (id: string): RunningLayout | undefined => running.get(id),

    ids(): string[] {
      return [...new Set([...owners.keys(), ...generations.keys()])];
    },

    owned(): { id: string; mindId: string; pairingId: string }[] {
      return [...owners].map(([id, owner]) => ({ id, ...owner }));
    },

    /** Runs one conversation's jobs one at a time, in the order they were asked for. */
    queue<T>(id: string, run: () => Promise<T>): Promise<T> {
      const result = (lanes.get(id) ?? Promise.resolve()).then(run);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      lanes.set(id, tail);
      void tail.then(() => {
        if (lanes.get(id) === tail) lanes.delete(id);
      });
      return result;
    },
  };
}

/** The conversations `rows` names, and every other one the files know of that `pick` takes (#4392). */
export function withOwned(
  owned: readonly ({ readonly id: string } & ConversationFilesOwner)[] | undefined,
  rows: readonly { id: string; pairing_id?: string }[],
  pick: (each: ConversationFilesOwner) => boolean,
): { id: string; pairing_id?: string }[] {
  const seen = new Set(rows.map((row) => row.id));
  const others = (owned ?? []).filter((each) => pick(each) && !seen.has(each.id));
  return [...rows, ...others.map((each) => ({ id: each.id, pairing_id: each.pairingId }))];
}

export type ConversationFilesRegistry = ReturnType<typeof createConversationFilesRegistry>;
