import { closingDollar } from "../answers/markdown";
import { latexToMathMl } from "../exports/math";

/**
 * Finds the closing `$` for an inline formula starting at `at` in a rewritten paragraph.
 * Matches an existing formula in `formulas` verbatim first; otherwise accepts any single-line
 * `$…$` span whose body is valid KaTeX inline maths (leaving money amounts like `$10` as text).
 */
export function inlineFormulaClose(
  paragraph: string,
  at: number,
  formulas: ReadonlySet<string>,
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
  const next = paragraph[at];
  if (next === undefined || /\s/.test(next)) return -1;
  const found = closingDollar(paragraph, at);
  if (found <= at || (nl !== -1 && found >= nl)) return -1;
  return latexToMathMl(paragraph.slice(at, found), false) !== null ? found : -1;
}
