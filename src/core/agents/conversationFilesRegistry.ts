export interface ConversationFilesOwner {
  readonly mindId: string;
  readonly pairingId: string;
}

/**
 * Every conversation with copies on disk or a layout queued or running, whether it has a row or
 * was only typed into, the Note and program it was laid out for, and the order its layouts run
 * in (#4392). Every clear goes through it: a clear cancels each layout asked for before it, so a
 * queued one never writes again into a cleared folder.
 */
export function createConversationFilesRegistry() {
  const owners = new Map<string, ConversationFilesOwner>();
  const generations = new Map<string, number>();
  const lanes = new Map<string, Promise<void>>();
  const generation = (id: string): number => generations.get(id) ?? 0;

  return {
    generation,

    own(id: string, owner: ConversationFilesOwner): void {
      owners.set(id, owner);
    },

    /** Cancels every layout asked for so far; returns the mark `drop` checks against. */
    cancel(id: string): number {
      const next = generation(id) + 1;
      generations.set(id, next);
      return next;
    },

    /** Forgets a cleared conversation, unless a layout was asked for since. */
    drop(id: string, mark: number): void {
      if (generation(id) === mark && !lanes.has(id)) owners.delete(id);
    },

    ids(): string[] {
      return [...new Set([...owners.keys(), ...generations.keys()])];
    },

    owned(): { id: string; mindId: string; pairingId: string }[] {
      return [...owners].map(([id, owner]) => ({ id, ...owner }));
    },

    /** Runs one conversation's layouts one at a time, in the order they were asked for. */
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

    queuedIds(): string[] {
      return [...lanes.keys()];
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
