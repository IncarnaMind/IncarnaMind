import { INLINE_NODE } from "../../../shared/sentences";
import { claimWash, type ShownClaim } from "../editor/claimChecks";
import { markTexts, textNodes, unmarkMarks, withoutFootnoteNumbers } from "./domQuote";

/** Takes the check's underlines out of `root`, leaving the file's text as it was. */
export const unmarkChecksInDom = (root: Element): void =>
  unmarkMarks(root, "mark[data-file-check]");

const inCell = (node: Node): boolean => Boolean(node.parentElement?.closest("td, th"));

/**
 * Marks each claim's sentence in `root`, washed as the Note washes it; returns the first piece of
 * each, by check id. `isInCell`: a row's claim is marked by its first cell's words alone, which may
 * also stand in the text around the table, so each kind is looked for in its own place first.
 */
export function markChecksInDom(
  root: HTMLElement,
  claims: readonly ShownClaim[],
  everyResult: boolean,
  isInCell: (claim: ShownClaim) => boolean = () => false,
): Map<string, HTMLElement> {
  const first = new Map<string, HTMLElement>();
  const unique: ShownClaim[] = [];
  const seen = new Set<string>();
  for (const claim of claims) {
    if (seen.has(claim.check.id)) continue;
    seen.add(claim.check.id);
    unique.push(claim);
  }
  if (unique.length === 0) return first;
  const mark = (wanted: readonly ShownClaim[], nodes: () => readonly Text[]) => {
    const left = wanted.filter((claim) => !first.has(claim.check.id));
    if (left.length === 0) return;
    const marked = markTexts(
      nodes(),
      left.map((claim) => {
        const wash = claimWash(claim.shown, claim.check, everyResult);
        return {
          quote: claim.sentence.text.replaceAll(INLINE_NODE, ""),
          style: {
            className: wash ? `file-check-text claim-wash claim-wash--${wash}` : "file-check-text",
            data: { fileCheck: claim.check.id },
          },
        };
      }),
    );
    for (const [index, claim] of left.entries()) {
      const at = marked[index]?.[0];
      if (at) first.set(claim.check.id, at);
    }
  };
  const cells = new Set(unique.filter(isInCell));
  mark([...cells], () => textNodes(root).filter(inCell));
  mark(
    unique.filter((claim) => !cells.has(claim)),
    () => textNodes(root).filter((node) => !inCell(node)),
  );
  mark(unique, () => textNodes(root));
  // A footnote inside a sentence draws its number there, which the check's text doesn't hold.
  mark(
    unique.filter((claim) => claim.sentence.text.includes(INLINE_NODE)),
    () => withoutFootnoteNumbers(root, () => textNodes(root)),
  );
  return first;
}
