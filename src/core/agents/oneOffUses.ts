/**
 * The programs a press chose for one check alone (#4995): while it runs, their calls leave the
 * User's default, the program used last, as it was.
 */
export function createOneOffUses() {
  const byTarget = new Map<string, string>();
  return {
    holds: (pairingId: string): boolean => [...byTarget.values()].includes(pairingId),
    /** Presses a check of `targetId` on `pairingId`; its hold goes at once when nothing started. */
    async press<T extends { kind: string } | null>(
      targetId: string,
      pairingId: string | undefined,
      start: () => Promise<T>,
    ): Promise<T> {
      if (pairingId === undefined || byTarget.has(targetId)) return start();
      byTarget.set(targetId, pairingId);
      let started = false;
      try {
        const answer = await start();
        started = answer?.kind === "started";
        return answer;
      } finally {
        if (!started) byTarget.delete(targetId);
      }
    },
    ended: (targetId: string): void => {
      byTarget.delete(targetId);
    },
  };
}
