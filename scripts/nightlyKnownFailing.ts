/**
 * Frozen built-in assistant live tests that are known to fail on Claude Haiku 5.5 while the
 * built-in assistant path is held until after the alpha (#3000).
 *
 * Rules:
 * - Every listed test STILL runs in its nightly shard; nothing here skips a test.
 * - Only tests of the frozen built-in assistant belong here — never Check or Meetings tests.
 * - A listed failure is shown under "Known failing (frozen)" in the nightly summary and does not
 *   turn the night red.
 * - A listed test that starts passing turns the night red so this list never goes stale, unless
 *   `passesSomeRuns` records a measured partial pass rate (kept to a few entries, each with its
 *   issue and measured count).
 */
export interface KnownFailingEntry {
  /**
   * Exact Vitest `fullName` of the test (or its case prefix before ` run 1`..` run N` when `runs`
   * is set). Vitest's `test.each` / `describe.each` truncates long `$name`/`$title` interpolations
   * with `…`, so a few real `fullName`s contain `…`; `tests/eval/nightlyRealModel.test.ts` verifies
   * every entry against Vitest's collected live test names.
   */
  name: string;
  /** Live test file holding this test, relative to the repository root. */
  file: string;
  /** Tracking GitHub issue number. */
  issue: number;
  area: "built-in-assistant";
  reason: string;
  /**
   * When a live test generates `run 1`..`run N` as separate Vitest cases for one repeated trial,
   * list the case once with its run count so `knownFailingByName` matches all `N` runs.
   */
  runs?: number;
  /**
   * Measured partial pass rate for a frozen test that passes some nights and fails others.
   * Shown in the summary either way; turns the night red on neither pass nor fail.
   */
  passesSomeRuns?: string;
}

export const NIGHTLY_KNOWN_FAILING: readonly KnownFailingEntry[] = [
  {
    name: "Edit with AI, live: 14 honest edits are never refused for what they cite (#2424)",
    file: "tests/live/editPlacedCheck.live.test.ts",
    issue: 3000,
    area: "built-in-assistant",
    reason: "Frozen built-in assistant path: 3 of 14 honest edits refused as not-placed",
  },
];

export const knownFailingNames = (entry: KnownFailingEntry): string[] =>
  entry.runs === undefined
    ? [entry.name]
    : Array.from({ length: entry.runs }, (_, index) => `${entry.name} run ${index + 1}`);

export const knownFailingByName = (
  entries: readonly KnownFailingEntry[] = NIGHTLY_KNOWN_FAILING,
): ReadonlyMap<string, KnownFailingEntry> =>
  new Map(entries.flatMap((entry) => knownFailingNames(entry).map((name) => [name, entry])));
