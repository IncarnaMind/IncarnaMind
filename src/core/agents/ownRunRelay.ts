/**
 * Every request of a session sends all its earlier pages again (#4036), so after this many pages
 * a session leaves the rest of its check to a new one.
 */
const PAGES_A_SESSION = 4;

/** With fewer sentences than this left, the sessions running draw them before a new one could. */
const WORTH_A_SESSION = 20;

/** One session's part in the check's relay. */
export interface RelayTurn {
  /**
   * The session drew a page, and `left` sentences are still to be drawn. One that still owes
   * results of an earlier page keeps on, so left-over table rows stay where their table was read.
   */
  drew(left: number, owes: boolean): void;
  /** Whether another session goes on in its place, so it is given no more pages. */
  handedOn(): boolean;
  /**
   * Its run failed: the session it took over from, if that still runs, goes on to the check's end.
   */
  failed(): void;
}

/**
 * Hands a long check on from session to session. `another` starts one session more, or says it
 * can't now: the session then goes on, and asks again at its next page.
 */
export function createRelay(another: () => RelayTurn | null): () => RelayTurn {
  const lost = new WeakSet<RelayTurn>();
  return () => {
    let pages = 0;
    let next: RelayTurn | null = null;
    const turn: RelayTurn = {
      drew(left, owes) {
        pages += 1;
        if (pages < PAGES_A_SESSION || owes || left < WORTH_A_SESSION || next) return;
        next = another();
      },
      handedOn: () => next !== null && !lost.has(next),
      failed: () => {
        lost.add(turn);
      },
    };
    return turn;
  };
}
