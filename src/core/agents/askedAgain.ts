/** Sentences whose first result a check held back, to be reported once more. */
export interface AskedAgain {
  /** True the first time it is asked of a sentence's `line` in `check`; its next result stands. */
  first(check: object, line: string): boolean;
  has(check: object, line: string): boolean;
}

/** Kept by the check its runs share: a run that takes over from another asks none twice. */
export function createAskedAgain(): AskedAgain {
  const byCheck = new WeakMap<object, Set<string>>();
  const has = (check: object, line: string) => byCheck.get(check)?.has(line) === true;
  return {
    has,
    first(check, line) {
      if (has(check, line)) return false;
      byCheck.set(check, (byCheck.get(check) ?? new Set()).add(line));
      return true;
    },
  };
}

/** The words of a sentence's line, which follow its place (`lineId`). */
export const wordsOfLine = (line: string): string => line.split("\u0000").slice(2).join(" ");
