/**
 * What changed between two runs of words: the old text of a selection and
 * the model's new text, as tokens (see `splitWords`), compared with Myers'
 * diff and grouped into hunks a reader can review one at a time. The core
 * writes Proposals into the Mind's Yjs document, where there is no editor
 * document to compare, so it compares the words itself.
 */

/** Digits with the marks inside them, full-width ones too: "18,460", "2017.05", "12:04", "１２６．４". */
const DIGITS = String.raw`(?:\d+(?:[.,:/]\d+)*|[０-９]+(?:[．，：／][０-９]+)*)`;

/** A number with its sign and unit, "£1.2m", "41.8%", "3.1×", "8.7％". */
const NUMBER = String.raw`\p{Sc}?${DIGITS}(?:\s?(?:%|％|‰|×|[kKmMbB]n?(?![\p{L}\p{N}])))?`;

/**
 * A number, date or range read as one word ("2017.05—2018.09", "2026-09-30", "pp. 3-5"), so a
 * change never cuts one: not inside a word ("Q3", "3rd"), but beside a Chinese one ("船舶18,460艘").
 */
const UNIT = new RegExp(
  String.raw`(?<![\p{Script=Latin}\p{N}_])${NUMBER}(?:\s?[—–~～-]\s?${NUMBER})*(?![\p{Script=Latin}\p{N}_])`,
  "gu",
);

/** Words as the language has them: Chinese and Japanese by their words, not by character. */
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * Text cut into tokens: a word, a number with its unit, a run of spaces, or a
 * mark of punctuation. Joined again, they are the text.
 */
export function splitWords(text: string): string[] {
  const tokens: string[] = [];
  const words = (part: string) => {
    for (const { segment } of WORDS.segment(part)) tokens.push(segment);
  };
  let at = 0;
  for (const unit of text.matchAll(UNIT)) {
    words(text.slice(at, unit.index));
    tokens.push(unit[0]);
    at = unit.index + unit[0].length;
  }
  words(text.slice(at));
  return tokens;
}

// DESIGN.md › AI edits: "about 40% or more of a paragraph's words".
/** The share of a paragraph's words a change takes out for it to read as written anew. */
export const REWRITTEN_SHARE = 0.4;

/** Two changes this few characters apart, spaces aside, read as one. */
export const JOINED_CHARS = 3;

/** One step from the old tokens to the new: keep one, remove one, or add one. */
export type Step = "equal" | "delete" | "insert";

/**
 * Of two equal spaces, old tokens `early` and `late`, either of which a removal between them could
 * keep, whether it keeps the later. Text alone can't tell them apart, but marks can: the space
 * inside the code, bold or link the removal cuts goes with it, and the one outside stays (#2362).
 */
export type KeepsLater = (early: number, late: number) => boolean;

/**
 * The shortest way from `a` to `b` (Myers, 1986), as steps in order. Past
 * `maxCost` removals and additions it stops looking and replaces all of
 * `a` with all of `b`, which is what so different a text reads as anyway.
 */
export function diffSteps(
  a: readonly string[],
  b: readonly string[],
  maxCost = 4_000,
  keepsLater: KeepsLater = () => false,
): Step[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const middle = shortestPath(a.slice(start, endA), b.slice(start, endB), maxCost);
  return slideOffSpaces(
    [...Array<Step>(start).fill("equal"), ...middle, ...Array<Step>(a.length - endA).fill("equal")],
    a,
    b,
    keepsLater,
  );
}

const SPACE = /^\s+$/;

/**
 * A word removed or added with the space before it ("and[ really] regular")
 * reads better with the space after it ("and [really ]regular"): a run of
 * removals, or of additions, that starts with a space the token after it
 * repeats moves on by one, as far as it can. A removal moves back, or stays,
 * where `keepsLater` says.
 */
function slideOffSpaces(
  steps: Step[],
  a: readonly string[],
  b: readonly string[],
  keepsLater: KeepsLater,
): Step[] {
  let x = 0;
  let y = 0;
  for (let at = 0; at < steps.length; ) {
    const kind = steps[at] ?? "equal";
    if (kind === "equal") {
      at++;
      x++;
      y++;
      continue;
    }
    let end = at;
    while (steps[end] === kind) end++;
    const removes = kind === "delete";
    const tokens = removes ? a : b;
    let from = removes ? x : y;
    let length = end - at;
    while (
      removes &&
      steps[at - 1] === "equal" &&
      SPACE.test(a[x - 1] ?? "") &&
      a[x - 1] === a[x + length - 1] &&
      keepsLater(x - 1, x + length - 1)
    ) {
      at--;
      end--;
      from--;
      x--;
      y--;
      steps[at] = kind;
      steps[end] = "equal";
    }
    // Only a run on its own, with a kept token after it that it can move past.
    while (
      steps[end] === "equal" &&
      SPACE.test(tokens[from] ?? "") &&
      tokens[from] === tokens[from + length] &&
      !(removes && keepsLater(from, from + length))
    ) {
      steps[at] = "equal";
      steps[end] = kind;
      at++;
      end++;
      from++;
      x++;
      y++;
      length = end - at;
    }
    if (kind === "delete") x += length;
    else y += length;
    at = end;
  }
  return steps;
}

function shortestPath(a: readonly string[], b: readonly string[], maxCost: number): Step[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return Array<Step>(m).fill("insert");
  if (m === 0) return Array<Step>(n).fill("delete");
  const max = Math.min(n + m, maxCost);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  /** The furthest x on each diagonal after each cost: only diagonals -d..d, to keep it small. */
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[k - 1 + offset] ?? 0) < (v[k + 1 + offset] ?? 0));
      let x = down ? (v[k + 1 + offset] ?? 0) : (v[k - 1 + offset] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + offset] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice(offset - d, offset + d + 1));
        return backtrack(trace, n, m);
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  return [...Array<Step>(n).fill("delete"), ...Array<Step>(m).fill("insert")];
}

function backtrack(trace: readonly Int32Array[], n: number, m: number): Step[] {
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const before = trace[d - 1] as Int32Array;
    /** The furthest x on diagonal `k` after cost d - 1. */
    const at = (k: number) => before[k + d - 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previousK = down ? k + 1 : k - 1;
    const previousX = at(previousK);
    const previousY = previousX - previousK;
    while (x > previousX && y > previousY) {
      steps.push("equal");
      x--;
      y--;
    }
    steps.push(down ? "insert" : "delete");
    x = previousX;
    y = previousY;
  }
  while (x > 0 && y > 0) {
    steps.push("equal");
    x--;
    y--;
  }
  return steps.reverse();
}

/** A hunk: old tokens [oldFrom, oldTo) replaced by new tokens [newFrom, newTo); either may be empty. */
export interface Hunk {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

/**
 * The hunks of the steps, one per place that changed. A few tokens kept
 * between two changes join them into one (`joins`, given the old tokens'
 * indexes), so a sentence rewritten word by word reads as one change rather
 * than a change at every other word.
 */
export function hunksOf(steps: readonly Step[], joins: (from: number, to: number) => boolean) {
  const hunks: Hunk[] = [];
  let oldAt = 0;
  let newAt = 0;
  let current: Hunk | null = null;
  /** Where the tokens kept since the last change start. */
  let keptFrom: { old: number; new: number } | null = null;
  for (const step of steps) {
    if (step === "equal") {
      keptFrom ??= { old: oldAt, new: newAt };
      oldAt++;
      newAt++;
      continue;
    }
    if (current && keptFrom && joins(keptFrom.old, oldAt)) {
      // The tokens kept since are taken into this change: removed, and added again.
      current.oldTo = oldAt;
      current.newTo = newAt;
    } else if (!current || keptFrom) {
      current = { oldFrom: oldAt, oldTo: oldAt, newFrom: newAt, newTo: newAt };
      hunks.push(current);
    }
    keptFrom = null;
    if (step === "delete") current.oldTo = ++oldAt;
    else current.newTo = ++newAt;
  }
  return hunks;
}

const HAN = /^\p{Script=Han}+$/u;

/**
 * The words of a run, for telling how alike two runs are: no spaces or punctuation, any case.
 * Chinese runs count by pairs of characters, as any two Chinese paragraphs share many single ones.
 */
export function wordsOf(tokens: readonly { key: string; text?: string }[]): string[] {
  const words: string[] = [];
  let run: string[] = [];
  const endRun = () => {
    if (run.length === 1) words.push(run[0] ?? "");
    for (let index = 1; index < run.length; index++) words.push(`${run[index - 1]}${run[index]}`);
    run = [];
  };
  for (const token of tokens) {
    if (token.text !== undefined && HAN.test(token.text)) {
      run.push(...token.text);
      continue;
    }
    endRun();
    if (token.text === undefined) words.push(token.key.replace(/\*$/, ""));
    else if (/[\p{L}\p{N}]/u.test(token.text)) words.push(token.text.toLowerCase());
  }
  endRun();
  return words;
}

/** Plain text split into the same comparable word bag as `wordsOf`. */
export const plainWordsOf = (text: string): string[] =>
  wordsOf(splitWords(text).map((word) => ({ key: word, text: word })));
