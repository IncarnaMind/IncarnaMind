import type { NoteHealth } from "./healthCounts";

/** What a check found and what is left of a Mind, for the card's one summary line (#1941). */
export interface HealthSummary {
  /** The covered claims a check found supported. */
  supported: number;
  /**
   * What needs a look: the claims, counted once each however many things are wrong with one
   * (D276), and the Citations not found on them, which the reason names separately (#1941).
   */
  look: { claims: number; contradicted: number; unsupported: number; notFound: number };
  /** The claims nothing has checked yet. */
  toCheck: number;
  /** The supported claims that cite nowhere, so they still need a Citation. */
  noCitation: number;
  /** The claims Supported, not yet cited (#3019). */
  notYetCited: number;
}

/**
 * The card's one summary, counted and decided from the same `NoteHealth` its
 * rows show, so the two can never disagree (#1941): "everything checked" only
 * when nothing is left — no sentence that needs a look, none not checked, none
 * Supported, not yet cited, and no file a narrowed check couldn't read (#1915).
 * A supported sentence with no Citation counts as done (#2831). Null while a
 * check runs or a problem shows: the card says that in its place.
 */
export function healthSummary(
  health: NoteHealth,
  { running, problem, unread }: { running: boolean; problem: boolean; unread: number },
): { kind: "all" } | { kind: "left"; summary: HealthSummary } | null {
  if (running || problem || health.checkable === 0 || health.checking.length > 0) return null;
  const summary: HealthSummary = {
    supported: health.supported,
    look: {
      claims: health.lookClaims.length,
      contradicted: health.contradicted.length,
      unsupported: health.unsupported.length,
      notFound: health.lookNotFound.length,
    },
    toCheck: health.toCheck.length,
    noCitation: health.noCitation.length,
    notYetCited: health.notYetCited.length,
  };
  const left = summary.look.claims + summary.toCheck + summary.notYetCited;
  if (left > 0) return { kind: "left", summary };
  return unread > 0 ? null : { kind: "all" };
}
