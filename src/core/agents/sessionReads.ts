import { isLibraryDocumentId } from "../../shared/libraryFacts";
import type { RunGrant } from "./askedChecks";

/** The Documents a check run was shown, and whether that list is whole. */
interface CheckRunReads {
  known: boolean;
  readonly ids: Set<string>;
}

const byRun = new WeakMap<object, CheckRunReads>();

/**
 * One list per check run, kept with its grant, so every connection that presents the grant adds to
 * it and a report from any of them rests on all it read (#4080).
 */
function checkRunReads(run: object): CheckRunReads {
  let reads = byRun.get(run);
  if (!reads) {
    reads = { known: true, ids: new Set() };
    byRun.set(run, reads);
  }
  return reads;
}

const outsideLibrary = (ids: readonly string[]) =>
  ids.filter((id) => id !== "" && !isLibraryDocumentId(id));

/**
 * The Documents a session was shown through our Tools. An exact list exists only where IncarnaMind
 * started the session (#4050): a check run starts empty and known, a Note's conversation tracks
 * per conversation session, and any standing connection opened by the User's own AI app is always
 * unknown.
 */
export function sessionReadsOf(grant: RunGrant | undefined) {
  const run = grant?.kind === "check" ? checkRunReads(grant) : null;
  return {
    note(ids: readonly string[]) {
      const read = outsideLibrary(ids);
      if (read.length === 0) return;
      if (run) for (const id of read) run.ids.add(id);
      else if (grant?.kind === "conversation") grant.noteDocumentsRead?.(read);
    },
    markUnknown() {
      if (run) run.known = false;
      if (grant?.kind === "conversation") grant.markReadsUnknown?.();
    },
    /** The session's reads with `also`, as a report rests on them; null when they aren't known. */
    reported(also: readonly string[]): string[] | null {
      const reads = run
        ? run.known
          ? [...run.ids]
          : null
        : grant?.kind === "conversation"
          ? (grant.sessionReads?.() ?? null)
          : null;
      return reads === null ? null : [...new Set(outsideLibrary([...reads, ...also]))];
    },
  };
}
