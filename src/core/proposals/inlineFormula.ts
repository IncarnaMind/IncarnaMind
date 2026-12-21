import { closingDollar } from "../answers/markdown";
import { latexToMathMl } from "../exports/math";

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
  const nl = paragraph.indexOf("\n", at);
  const exactClose = formulas.size > 0 ? paragraph.indexOf("$", at) : -1;
  if (
    exactClose > at &&
    (nl === -1 || exactClose < nl) &&
    formulas.has(paragraph.slice(at, exactClose))
  ) {
    return exactClose;
  }
  if (ownDollars) return -1;
  const next = paragraph[at];
  if (next === undefined || /\s/.test(next)) return -1;
  const found = closingDollar(paragraph, at);
  if (found <= at || (nl !== -1 && found >= nl)) return -1;
  if (/\[(?:\^|=)?\d+\]/.test(paragraph.slice(at, found))) return -1;
  return latexToMathMl(paragraph.slice(at, found), false) !== null ? found : -1;
}
