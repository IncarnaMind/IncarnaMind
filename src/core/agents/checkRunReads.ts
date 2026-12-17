/** The Documents a check run was shown, and whether that list is whole. */
export interface CheckRunReads {
  known: boolean;
  readonly ids: Set<string>;
}

const byRun = new WeakMap<object, CheckRunReads>();

/**
 * One list per check run, kept with its grant, so every connection that presents the grant adds to
 * it and a report from any of them rests on all it read (#4080).
 */
export function checkRunReads(run: object): CheckRunReads {
  let reads = byRun.get(run);
  if (!reads) {
    reads = { known: true, ids: new Set() };
    byRun.set(run, reads);
  }
  return reads;
}
