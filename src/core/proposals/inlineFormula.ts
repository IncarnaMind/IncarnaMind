import { plainSpaces } from "../../shared/plainSpaces";
import { closingDollar } from "../answers/markdown";
import { latexToMathMl } from "../exports/math";
import { diffSteps } from "./diff";

const MATH_NODE = "inlineMath";

/** Existing formulas and whether the selection holds plain "$" text of the User's own. */
export function selectionFormulas(
  segments: readonly {
    tokens: readonly {
      text?: string;
      node?: { name: string; attributes: Record<string, unknown> };
    }[];
  }[],
): { formulas: Set<string>; ownDollars: boolean } {
  const formulas = new Set<string>();
  let ownDollars = false;
  for (const segment of segments) {
    for (const token of segment.tokens) {
      if (token.node?.name === MATH_NODE && typeof token.node.attributes.latex === "string") {
        formulas.add(token.node.attributes.latex);
      }
      if (token.text?.includes("$")) ownDollars = true;
    }
  }
  return { formulas, ownDollars };
}

const MATH_OPERATOR = /[\\^_=<>±×÷≤≥≠≈{}]/;

/**
 * Finds the closing `$` for an inline formula starting at `at`, without validating KaTeX or
 * rejecting citation markers inside it (used by `markersRead` so wrapping a marker in `$…$` is
 * caught and refused).
 */
export function formulaSpanClose(
  text: string,
  at: number,
  formulas: ReadonlySet<string>,
  ownDollars = false,
): number {
  const nl = text.indexOf("\n", at);
  const exactClose = formulas.size > 0 ? text.indexOf("$", at) : -1;
  if (
    exactClose > at &&
    (nl === -1 || exactClose < nl) &&
    formulas.has(text.slice(at, exactClose))
  ) {
    return exactClose;
  }
  const next = text[at];
  if (next === undefined || /\s/.test(next)) return -1;
  if (ownDollars && /[\p{L}\p{N}]/u.test(text[at - 2] ?? "")) return -1;
  const found = closingDollar(text, at);
  if (found <= at || (nl !== -1 && found >= nl)) return -1;
  const body = text.slice(at, found);
  if (
    ownDollars &&
    (!MATH_OPERATOR.test(body) ||
      /[A-Za-z0-9_{]/.test(text[found + 1] ?? "") ||
      /^\{[A-Za-z_]\w*\}/.test(body) ||
      body.endsWith("/"))
  ) {
    return -1;
  }
  return found;
}

/**
 * Finds the closing `$` for an inline formula starting at `at` in a rewritten paragraph.
 * Matches an existing formula in `formulas` verbatim first; otherwise accepts any single-line
 * `$…$` span whose body is valid KaTeX inline maths (leaving money amounts like `$10` as text).
 */
export function inlineFormulaClose(
  paragraph: string,
  at: number,
  formulas: ReadonlySet<string>,
  ownDollars = false,
): number {
  const found = formulaSpanClose(paragraph, at, formulas, ownDollars);
  if (found <= at) return -1;
  const body = paragraph.slice(at, found);
  if (formulas.has(body)) return found;
  if (/\[(?:\^|=)?\d+\]/.test(body)) return -1;
  return latexToMathMl(body, false) !== null ? found : -1;
}

export interface PlainLook {
  bold?: true;
  italic?: true;
  strike?: true;
}

const samePlainLook = (a: PlainLook | undefined, b: PlainLook | undefined) =>
  a?.bold === b?.bold && a?.italic === b?.italic && a?.strike === b?.strike;

/**
 * Buffers plain slices of a paragraph across non-node markers and flushes them to `wordsIn`,
 * splitting at emphasis boundaries when `looks` is present so uniform amounts stay whole while
 * partial emphasis (e.g. plain "$" before bold digits) matches the Note's runs.
 */
export function createPlainBuffer<L extends PlainLook>(
  paragraph: string,
  looks: readonly L[] | null,
  wordsIn: (text: string) => readonly string[],
  push: (word: string, look?: L) => void,
): { append(from: number, to: number): void; flush(): void } {
  let plain = "";
  const offsets: number[] = [];
  const emit = (text: string, look?: L) => {
    for (const word of wordsIn(text)) push(word, look);
  };
  return {
    append(from: number, to: number) {
      if (to <= from) return;
      plain += paragraph.slice(from, to);
      if (looks) for (let i = from; i < to; i++) offsets.push(i);
    },
    flush() {
      if (plain === "") return;
      if (!looks) emit(plain);
      else {
        let start = 0;
        let runLook = looks[offsets[0] ?? 0] ?? ({} as L);
        for (let i = 1; i <= plain.length; i++) {
          const nextLook = i < plain.length ? (looks[offsets[i] ?? i] ?? ({} as L)) : undefined;
          if (i === plain.length || !samePlainLook(runLook, nextLook)) {
            emit(plain.slice(start, i), runLook);
            start = i;
            if (nextLook) runLook = nextLook;
          }
        }
      }
      plain = "";
      offsets.length = 0;
    },
  };
}

/**
 * Splits a single new word token along stored formatting-run boundaries when `oldTokens` broke
 * that same word across runs (e.g. half-bold `re**view**`, `**预**算`, or plain "$" before
 * highlighted "48.2"), keeping uniformly formatted words whole.
 */
export function alignRunBoundaries<
  O extends { key: string; text?: string; node?: unknown },
  N extends { key: string; text?: string },
>(
  oldTokens: readonly O[],
  written: readonly N[],
  tokenize: (text: string) => readonly string[],
): N[] {
  const groups: { key: string; pieces: readonly O[] }[] = [];
  let hasSplit = false;
  for (let i = 0; i < oldTokens.length; ) {
    const token = oldTokens[i];
    if (!token || token.text === undefined || token.node !== undefined) {
      if (token) groups.push({ key: token.key, pieces: [token] });
      i++;
      continue;
    }
    let end = i;
    let plain = "";
    const starts = new Map<number, number>();
    const ends = new Map<number, number>();
    while (end < oldTokens.length) {
      const each = oldTokens[end];
      if (!each || each.text === undefined || each.node !== undefined) break;
      starts.set(plain.length, end);
      plain += each.text;
      ends.set(plain.length, end + 1);
      end++;
    }
    let emitted = i;
    let pos = 0;
    for (const word of tokenize(plain)) {
      const wordEnd = pos + word.length;
      const oldFrom = starts.get(pos);
      const oldTo = ends.get(wordEnd);
      if (
        oldFrom !== undefined &&
        oldTo !== undefined &&
        oldFrom >= emitted &&
        oldTo - oldFrom > 1
      ) {
        for (let k = emitted; k < oldFrom; k++) {
          const single = oldTokens[k];
          if (single) groups.push({ key: single.key, pieces: [single] });
        }
        groups.push({ key: plainSpaces(word), pieces: oldTokens.slice(oldFrom, oldTo) });
        hasSplit = true;
        emitted = oldTo;
      }
      pos = wordEnd;
    }
    for (let k = emitted; k < end; k++) {
      const single = oldTokens[k];
      if (single) groups.push({ key: single.key, pieces: [single] });
    }
    i = end;
  }
  if (!hasSplit) return [...written];

  const steps = diffSteps(
    groups.map((group) => group.key),
    written.map((token) => token.key),
  );
  const out: N[] = [];
  let oldIdx = 0;
  let newIdx = 0;
  for (const step of steps) {
    if (step === "insert") {
      const token = written[newIdx];
      if (token) out.push(token);
      newIdx++;
      continue;
    }
    if (step === "delete") {
      oldIdx++;
      continue;
    }
    const group = groups[oldIdx];
    const token = written[newIdx];
    if (group && token && group.pieces.length > 1 && token.text !== undefined) {
      let at = 0;
      for (const piece of group.pieces) {
        const len = piece.text?.length ?? 0;
        const text = token.text.slice(at, at + len);
        at += len;
        out.push({ ...token, key: piece.key, text });
      }
    } else if (token) {
      out.push(token);
    }
    oldIdx++;
    newIdx++;
  }
  return out;
}
