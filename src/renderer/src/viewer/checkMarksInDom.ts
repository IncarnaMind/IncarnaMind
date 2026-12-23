import { INLINE_NODE } from "../../../shared/sentences";
import { claimWash, type ShownClaim } from "../editor/claimChecks";
import { markTexts, textNodes, unmarkMarks, withoutFootnoteNumbers } from "./domQuote";

/** Takes the check's underlines out of `root`, leaving the file's text as it was. */
export const unmarkChecksInDom = (root: Element): void =>
  unmarkMarks(root, "mark[data-file-check]");

/** Where a sentence stands in its file; a Word file's notes are drawn in a list under each page's text. */
export type SentenceStand = "text" | "cell" | "note";

const standOf = ({ parentElement }: Node): SentenceStand => {
  if (parentElement?.closest("section.docx > ol")) return "note";
  return parentElement?.closest("td, th") ? "cell" : "text";
};

/** Where the check read a claim's sentence. */
export interface ClaimPlace {
  stand: SentenceStand;
  /** The words of the whole row its result stands for. */
  row: string | null;
  /** The file's page its line is on. */
  page: number | null;
  /** How much of the sentence is on that page, when it goes on on the next one. */
  onPage: number | null;
}

const pageTexts = (root: Element, page: number): Text[] =>
  [...root.querySelectorAll(`[data-page-number="${page}"]`)].flatMap((each) => textNodes(each));

/**
 * Marks each claim's sentence in `root`, washed as the Note washes it; returns the first piece of
 * each, by check id. A row's claim is marked by its first cell's words alone, which may also stand in
 * the text around the table, as a note's words may in the page's, so each is looked for where it
 * stands first. A PDF draws only the pages near the one in view, and its tables as loose text: a
 * claim is looked for on its own page, by its whole row first, and has no mark until that page is
 * drawn. One that runs over the page's end has its mark on the first page, and is washed on both.
 */
export function markChecksInDom(
  root: HTMLElement,
  claims: readonly ShownClaim[],
  everyResult: boolean,
  placeOf: (claim: ShownClaim) => ClaimPlace,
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
  const sentenceOf = (claim: ShownClaim) => claim.sentence.text.replaceAll(INLINE_NODE, "");
  const mark = (
    wanted: readonly ShownClaim[],
    nodes: () => readonly Text[],
    quoteOf: (claim: ShownClaim) => string = sentenceOf,
    pick?: "last" | "only",
  ) => {
    const left = wanted.filter((claim) => pick === "only" || !first.has(claim.check.id));
    if (left.length === 0) return;
    const marked = markTexts(
      nodes(),
      left.map((claim) => {
        const wash = claimWash(claim.shown, claim.check, everyResult);
        return {
          quote: quoteOf(claim),
          style: {
            className: wash ? `file-check-text claim-wash claim-wash--${wash}` : "file-check-text",
            data: { fileCheck: claim.check.id },
          },
          ...(pick && { pick }),
        };
      }),
    );
    for (const [index, claim] of left.entries()) {
      const at = marked[index]?.[0];
      if (at && !first.has(claim.check.id)) first.set(claim.check.id, at);
    }
  };
  const places = new Map(unique.map((claim) => [claim, placeOf(claim)]));
  const paged = root.querySelector("[data-page-number]") !== null;
  const byPage = new Map<number, ShownClaim[]>();
  const anywhere: ShownClaim[] = [];
  for (const claim of unique) {
    const page = places.get(claim)?.page ?? null;
    if (!paged || page === null) anywhere.push(claim);
    else byPage.set(page, [...(byPage.get(page) ?? []), claim]);
  }
  for (const [page, wanted] of byPage) {
    const nodes = () => pageTexts(root, page);
    mark(
      wanted.filter((claim) => places.get(claim)?.row),
      nodes,
      (claim) => places.get(claim)?.row ?? "",
    );
    const over = wanted.filter((claim) => places.get(claim)?.onPage);
    const cut = (claim: ShownClaim) => places.get(claim)?.onPage ?? 0;
    mark(over, nodes, (claim) => claim.sentence.text.slice(0, cut(claim)), "last");
    mark(
      over.filter((claim) => first.has(claim.check.id)),
      () => pageTexts(root, page + 1),
      (claim) => claim.sentence.text.slice(cut(claim)),
      "only",
    );
    mark(wanted, nodes);
  }
  for (const stand of ["cell", "note", "text"] as const)
    mark(
      anywhere.filter((claim) => places.get(claim)?.stand === stand),
      () => textNodes(root).filter((node) => standOf(node) === stand),
    );
  mark(anywhere, () => textNodes(root));
  // A footnote inside a sentence draws its number there, which the check's text doesn't hold.
  mark(
    anywhere.filter((claim) => claim.sentence.text.includes(INLINE_NODE)),
    () => withoutFootnoteNumbers(root, () => textNodes(root)),
  );
  return first;
}
