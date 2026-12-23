/** Sentences whose next result stands: a check sends one back once at most, whatever the reason. */
interface AskedAgain {
  /** Marks a sentence's `line` in `check`: true the first time. */
  first(check: object, line: string): boolean;
  has(check: object, line: string): boolean;
}

function createAskedAgain(): AskedAgain {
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

/** Kept by the check its runs share: a run that takes over from another asks none twice. */
export const askedAgain = createAskedAgain();

/** The words of a sentence's line, which follow its place (`lineId`). */
export const wordsOfLine = (line: string): string => line.split("\u0000").slice(2).join(" ");
